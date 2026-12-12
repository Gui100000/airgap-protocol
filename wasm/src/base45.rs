//! RFC 9285 Base45 encoder and decoder.
//!
//! Uses the exact 45-character QR Alphanumeric alphabet (`0-9A-Z $%*+-./:`),
//! allowing arbitrary binary RaptorQ packets to be encoded in QR Alphanumeric mode
//! with ~3.1% overhead and 100% UTF-8 safety across native `BarcodeDetector` and `rqrr`.

const ALPHABET: &[u8; 45] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

#[inline]
fn decode_char(b: u8) -> Option<u32> {
    match b {
        b'0'..=b'9' => Some((b - b'0') as u32),
        b'A'..=b'Z' => Some((b - b'A' + 10) as u32),
        b' ' => Some(36),
        b'$' => Some(37),
        b'%' => Some(38),
        b'*' => Some(39),
        b'+' => Some(40),
        b'-' => Some(41),
        b'.' => Some(42),
        b'/' => Some(43),
        b':' => Some(44),
        _ => None,
    }
}

/// Encodes arbitrary bytes into an RFC 9285 Base45 ASCII string.
pub fn encode(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() * 3) / 2 + 2);
    let mut chunks = input.chunks_exact(2);

    for pair in &mut chunks {
        let val = ((pair[0] as u32) << 8) | (pair[1] as u32);
        let e = val / (45 * 45);
        let rem = val % (45 * 45);
        let d = rem / 45;
        let c = rem % 45;
        out.push(ALPHABET[c as usize] as char);
        out.push(ALPHABET[d as usize] as char);
        out.push(ALPHABET[e as usize] as char);
    }

    if let Some(&last) = chunks.remainder().first() {
        let val = last as u32;
        let d = val / 45;
        let c = val % 45;
        out.push(ALPHABET[c as usize] as char);
        out.push(ALPHABET[d as usize] as char);
    }

    out
}

/// Decodes an RFC 9285 Base45 ASCII string into raw bytes.
pub fn decode(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    if bytes.len() % 3 == 1 {
        return Err("Invalid Base45 length".to_string());
    }

    let mut out = Vec::with_capacity((bytes.len() * 2) / 3 + 1);
    let mut chunks = bytes.chunks_exact(3);

    for triple in &mut chunks {
        let c = decode_char(triple[0]).ok_or_else(|| "Invalid Base45 character".to_string())?;
        let d = decode_char(triple[1]).ok_or_else(|| "Invalid Base45 character".to_string())?;
        let e = decode_char(triple[2]).ok_or_else(|| "Invalid Base45 character".to_string())?;
        let val = c + d * 45 + e * 45 * 45;
        if val > 0xFFFF {
            return Err("Base45 triple overflow".to_string());
        }
        out.push((val >> 8) as u8);
        out.push((val & 0xFF) as u8);
    }

    let rem = chunks.remainder();
    if rem.len() == 2 {
        let c = decode_char(rem[0]).ok_or_else(|| "Invalid Base45 character".to_string())?;
        let d = decode_char(rem[1]).ok_or_else(|| "Invalid Base45 character".to_string())?;
        let val = c + d * 45;
        if val > 0xFF {
            return Err("Base45 pair overflow".to_string());
        }
        out.push(val as u8);
    }

    Ok(out)
}
