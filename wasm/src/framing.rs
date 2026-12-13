//! File container framing, smart LZ4 compression, and SHA-256 integrity verification.
//!
//! Container binary layout:
//! ```text
//! [0..4]     Magic: b"AGP1"
//! [4]        Flags: bit 0 = LZ4 compressed
//! [5..9]     Metadata JSON length (u32 LE)
//! [9..9+M]   Metadata JSON UTF-8 bytes
//! [9+M..13+M] Payload length (u32 LE)
//! [13+M..]   Payload bytes (LZ4-compressed or raw)
//! ```

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const CONTAINER_MAGIC: &[u8; 4] = b"AGP1";
pub const FLAG_LZ4_COMPRESSED: u8 = 0x01;
pub const MAX_FILE_SIZE_BYTES: usize = 33 * 1024 * 1024; // 33 MiB optical transfer limit
pub const MAX_UNCOMPRESSED_SIZE: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileMetadata {
    pub filename: String,
    pub mime_type: String,
    pub original_size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct PackagedFile {
    pub container: Vec<u8>,
    pub metadata: FileMetadata,
    pub compressed: bool,
    pub payload_size: usize,
    pub session_id: u32,
}

#[derive(Debug, Clone)]
pub struct UnpackedFile {
    pub metadata: FileMetadata,
    pub data: Vec<u8>,
    pub compressed: bool,
    pub verified: bool,
    pub computed_sha256: String,
}

/// Computes lowercase hex-encoded SHA-256 digest of `data`.
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

/// Packages a raw file with metadata, SHA-256 digest, and smart LZ4 compression.
/// Compression is applied automatically when it reduces payload size.
pub fn pack_file(data: &[u8], filename: &str, mime_type: &str) -> Result<PackagedFile, String> {
    if data.len() > MAX_FILE_SIZE_BYTES {
        return Err(format!(
            "File size ({} bytes) exceeds the 33 MB optical transfer limit ({} bytes)",
            data.len(),
            MAX_FILE_SIZE_BYTES
        ));
    }

    let sha256 = sha256_hex(data);
    let metadata = FileMetadata {
        filename: if filename.is_empty() {
            "airgap-file.bin".to_string()
        } else {
            filename.to_string()
        },
        mime_type: if mime_type.is_empty() {
            "application/octet-stream".to_string()
        } else {
            mime_type.to_string()
        },
        original_size: data.len() as u64,
        sha256,
    };

    let meta_json =
        serde_json::to_vec(&metadata).map_err(|e| format!("Metadata serialization failed: {e}"))?;

    // Smart LZ4 compression: only compress when it actually saves bytes.
    let lz4_candidate = lz4_flex::compress_prepend_size(data);
    let (compressed, payload): (bool, &[u8]) = if lz4_candidate.len() < data.len() {
        (true, &lz4_candidate)
    } else {
        (false, data)
    };

    let flags = if compressed { FLAG_LZ4_COMPRESSED } else { 0 };
    let total_len = 4 + 1 + 4 + meta_json.len() + 4 + payload.len();
    let mut container = Vec::with_capacity(total_len);
    container.extend_from_slice(CONTAINER_MAGIC);
    container.push(flags);
    container.extend_from_slice(&(meta_json.len() as u32).to_le_bytes());
    container.extend_from_slice(&meta_json);
    container.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    container.extend_from_slice(payload);

    // Deterministic non-zero 32-bit session ID derived from the container digest.
    let container_hash = Sha256::digest(&container);
    let raw_id = u32::from_le_bytes([
        container_hash[0],
        container_hash[1],
        container_hash[2],
        container_hash[3],
    ]);
    let session_id = if raw_id == 0 { 1 } else { raw_id };

    Ok(PackagedFile {
        payload_size: payload.len(),
        container,
        metadata,
        compressed,
        session_id,
    })
}

/// Unpacks a reconstructed container, decompresses if needed, and computes SHA-256.
/// Returns `Ok(UnpackedFile)` with `verified = false` if the hash does not match so the UI
/// can display expected vs actual digests and let the user decide how to proceed.
pub fn unpack_file_allow_mismatch(container: &[u8]) -> Result<UnpackedFile, String> {
    if container.len() < 13 {
        return Err("Container truncated (header shorter than 13 bytes)".to_string());
    }
    if &container[0..4] != CONTAINER_MAGIC {
        return Err("Invalid container magic header".to_string());
    }

    let flags = container[4];
    let compressed = (flags & FLAG_LZ4_COMPRESSED) != 0;

    let meta_len = u32::from_le_bytes([container[5], container[6], container[7], container[8]])
        as usize;
    let meta_end = 9usize
        .checked_add(meta_len)
        .ok_or_else(|| "Metadata length overflow".to_string())?;
    let payload_start = meta_end
        .checked_add(4)
        .ok_or_else(|| "Metadata length overflow".to_string())?;
    if container.len() < payload_start {
        return Err("Container truncated in metadata section".to_string());
    }

    let metadata: FileMetadata = serde_json::from_slice(&container[9..meta_end])
        .map_err(|e| format!("Invalid metadata JSON: {e}"))?;

    if metadata.original_size > MAX_UNCOMPRESSED_SIZE as u64 {
        return Err(format!(
            "Uncompressed size {} exceeds maximum allowed size of {} bytes",
            metadata.original_size, MAX_UNCOMPRESSED_SIZE
        ));
    }

    let payload_len = u32::from_le_bytes([
        container[meta_end],
        container[meta_end + 1],
        container[meta_end + 2],
        container[meta_end + 3],
    ]) as usize;

    let payload_end = payload_start
        .checked_add(payload_len)
        .ok_or_else(|| "Payload length overflow".to_string())?;
    if container.len() < payload_end {
        return Err("Container truncated in payload section".to_string());
    }

    let payload = &container[payload_start..payload_end];
    let data = if compressed {
        if payload.len() < 4 {
            return Err("LZ4 payload truncated (shorter than 4-byte size prefix)".to_string());
        }
        let declared_size =
            u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]) as usize;
        if declared_size as u64 != metadata.original_size {
            return Err(format!(
                "LZ4 size prefix mismatch: declared {} bytes, metadata expects {} bytes",
                declared_size, metadata.original_size
            ));
        }
        if declared_size > MAX_UNCOMPRESSED_SIZE {
            return Err(format!(
                "LZ4 declared size {} exceeds maximum allowed size of {} bytes",
                declared_size, MAX_UNCOMPRESSED_SIZE
            ));
        }
        if declared_size == 0 {
            if payload.len() > 4 {
                let mut empty = [];
                let decompressed_len = lz4_flex::decompress_into(&payload[4..], &mut empty)
                    .map_err(|e| format!("LZ4 decompression failed: {e}"))?;
                if decompressed_len != 0 {
                    return Err(format!(
                        "LZ4 decompressed size mismatch: expected 0 bytes, got {} bytes",
                        decompressed_len
                    ));
                }
            }
            Vec::new()
        } else {
            let mut output = vec![0u8; declared_size];
            let decompressed_len = lz4_flex::decompress_into(&payload[4..], &mut output)
                .map_err(|e| format!("LZ4 decompression failed: {e}"))?;
            if decompressed_len != declared_size {
                return Err(format!(
                    "LZ4 decompressed size mismatch: expected {} bytes, got {} bytes",
                    declared_size, decompressed_len
                ));
            }
            output
        }
    } else {
        if payload.len() as u64 != metadata.original_size {
            return Err(format!(
                "Size mismatch: expected {} bytes, got {} bytes",
                metadata.original_size,
                payload.len()
            ));
        }
        payload.to_vec()
    };

    if data.len() as u64 != metadata.original_size {
        return Err(format!(
            "Size mismatch: expected {} bytes, got {} bytes",
            metadata.original_size,
            data.len()
        ));
    }

    let computed_sha256 = sha256_hex(&data);
    let verified = computed_sha256 == metadata.sha256;

    Ok(UnpackedFile {
        metadata,
        data,
        compressed,
        verified,
        computed_sha256,
    })
}

/// Unpacks a reconstructed container, decompresses if needed, and verifies SHA-256 bit-for-bit.
pub fn unpack_file(container: &[u8]) -> Result<UnpackedFile, String> {
    let unpacked = unpack_file_allow_mismatch(container)?;
    if !unpacked.verified {
        return Err(format!(
            "SHA-256 verification failed: expected {}, got {}",
            unpacked.metadata.sha256, unpacked.computed_sha256
        ));
    }
    Ok(unpacked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_file_rejects_payload_exceeding_33_mb_limit() {
        let oversized = vec![0u8; MAX_FILE_SIZE_BYTES + 1];
        let err = pack_file(&oversized, "oversized.bin", "application/octet-stream")
            .expect_err("pack_file must reject inputs larger than 33 MB");
        assert!(
            err.contains("33 MB") && err.contains("exceeds"),
            "unexpected error message: {err}"
        );
    }

    #[test]
    fn pack_file_accepts_payload_within_limit() {
        let data = b"airgap preflight framing check";
        let packed = pack_file(data, "ok.txt", "text/plain")
            .expect("pack_file should accept inputs within the 33 MB limit");
        assert_eq!(packed.metadata.original_size, data.len() as u64);
    }
}
