use airgap_wasm::base45;
use airgap_wasm::fountain::{FountainReceiver, FountainTransmitter};
use airgap_wasm::framing::{
    pack_file, sha256_hex, unpack_file, unpack_file_allow_mismatch, FileMetadata, CONTAINER_MAGIC,
    FLAG_LZ4_COMPRESSED, MAX_UNCOMPRESSED_SIZE,
};
use airgap_wasm::qr::{encode_qr_matrix, parse_ec_level, render_matrix_to_luma, QrFrameDecoder};

fn pseudo_random_bytes(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed;
    let mut out = Vec::with_capacity(len);
    for _ in 0..len {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        out.push((state >> 56) as u8);
    }
    out
}

#[test]
fn base45_round_trip_and_validation() {
    for len in [0usize, 1, 2, 3, 15, 64, 513, 900] {
        let data = pseudo_random_bytes(len, 42 + len as u64);
        let encoded = base45::encode(&data);
        // Every emitted char must be valid QR Alphanumeric ASCII
        assert!(encoded.is_ascii());
        let decoded = base45::decode(&encoded).expect("valid base45");
        assert_eq!(decoded, data, "round-trip failed for len={len}");
    }

    assert!(base45::decode("A").is_err(), "length % 3 == 1 must fail");
    assert!(base45::decode("abc").is_err(), "lowercase chars must fail");
    assert!(base45::decode(":::").is_err(), "overflow triple must fail");
}

#[test]
fn framing_round_trip_compressible_and_incompressible() {
    // 1. Highly compressible text -> should enable LZ4
    let text = "AirGap Protocol offline fountain transfer test line!\n".repeat(400);
    let packed = pack_file(text.as_bytes(), "report.txt", "text/plain").expect("pack text");
    assert!(packed.compressed, "repetitive text should compress with LZ4");
    assert!(packed.payload_size < text.len());
    assert_eq!(packed.metadata.sha256, sha256_hex(text.as_bytes()));

    let unpacked = unpack_file(&packed.container).expect("unpack text");
    assert!(unpacked.verified);
    assert!(unpacked.compressed);
    assert_eq!(unpacked.metadata.filename, "report.txt");
    assert_eq!(unpacked.metadata.mime_type, "text/plain");
    assert_eq!(unpacked.metadata.original_size, text.len() as u64);
    assert_eq!(unpacked.data, text.as_bytes());

    // 2. High-entropy incompressible binary -> should bypass LZ4 automatically
    let random = pseudo_random_bytes(4096, 0xDEADBEEF);
    let packed_bin = pack_file(&random, "keys.bin", "application/octet-stream").expect("pack bin");
    assert!(!packed_bin.compressed, "random data should skip LZ4 expansion");
    let unpacked_bin = unpack_file(&packed_bin.container).expect("unpack bin");
    assert!(unpacked_bin.verified);
    assert_eq!(unpacked_bin.data, random);

    // 3. Empty 0-byte file edge case
    let packed_empty = pack_file(&[], "empty.dat", "").expect("pack empty");
    let unpacked_empty = unpack_file(&packed_empty.container).expect("unpack empty");
    assert!(unpacked_empty.verified);
    assert_eq!(unpacked_empty.metadata.mime_type, "application/octet-stream");
    assert!(unpacked_empty.data.is_empty());
}

#[test]
fn framing_detects_sha256_corruption() {
    let data = pseudo_random_bytes(2048, 777);
    let mut packed = pack_file(&data, "secret.bin", "application/octet-stream").expect("pack");
    // Flip a bit in the payload at the end of the container
    let last = packed.container.len() - 1;
    packed.container[last] ^= 0x01;

    let err = unpack_file(&packed.container).expect_err("corrupted payload must fail SHA-256");
    assert!(err.contains("SHA-256"), "unexpected error: {err}");
}

fn build_raw_container(flags: u8, metadata: &FileMetadata, payload: &[u8]) -> Vec<u8> {
    let meta_json = serde_json::to_vec(metadata).expect("serialize metadata");
    let mut container = Vec::with_capacity(4 + 1 + 4 + meta_json.len() + 4 + payload.len());
    container.extend_from_slice(CONTAINER_MAGIC);
    container.push(flags);
    container.extend_from_slice(&(meta_json.len() as u32).to_le_bytes());
    container.extend_from_slice(&meta_json);
    container.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    container.extend_from_slice(payload);
    container
}

#[test]
fn framing_rejects_oversized_lz4_size_prefix_mismatch() {
    let metadata = FileMetadata {
        filename: "bomb.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: 16,
        sha256: sha256_hex(&[0u8; 16]),
    };
    let mut payload = Vec::with_capacity(5);
    payload.extend_from_slice(&(256u32 * 1024 * 1024).to_le_bytes());
    payload.push(0x00);

    let container = build_raw_container(FLAG_LZ4_COMPRESSED, &metadata, &payload);
    let err = unpack_file(&container).expect_err("mismatched 256 MiB LZ4 prefix must fail");
    assert!(
        err.contains("size prefix mismatch"),
        "unexpected error: {err}"
    );
}

#[test]
fn framing_rejects_metadata_original_size_exceeding_max() {
    let oversized = (MAX_UNCOMPRESSED_SIZE as u64) + 1;
    let metadata = FileMetadata {
        filename: "huge.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: oversized,
        sha256: "0".repeat(64),
    };
    let mut payload = Vec::with_capacity(5);
    payload.extend_from_slice(&(oversized as u32).to_le_bytes());
    payload.push(0x00);

    let container = build_raw_container(FLAG_LZ4_COMPRESSED, &metadata, &payload);
    let err = unpack_file(&container).expect_err("original_size above MAX_UNCOMPRESSED_SIZE must fail");
    assert!(
        err.contains("exceeds maximum allowed size"),
        "unexpected error: {err}"
    );
}

#[test]
fn framing_rejects_truncated_compressed_payload() {
    let metadata = FileMetadata {
        filename: "short.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: 4,
        sha256: sha256_hex(&[0u8; 4]),
    };
    for payload in [&[][..], &[0x04][..], &[0x04, 0x00, 0x00][..]] {
        let container = build_raw_container(FLAG_LZ4_COMPRESSED, &metadata, payload);
        let err = unpack_file(&container).expect_err("payload < 4 bytes must fail");
        assert!(err.contains("truncated"), "unexpected error: {err}");
    }
}

#[test]
fn framing_rejects_lz4_stream_overflowing_or_underflowing_declared_size() {
    // 1. LZ4 stream trying to emit 32 bytes when declared_size & original_size are 16
    let actual_32 = vec![b'A'; 32];
    let compressed_32 = lz4_flex::compress(&actual_32);
    let mut overflow_payload = Vec::with_capacity(4 + compressed_32.len());
    overflow_payload.extend_from_slice(&16u32.to_le_bytes());
    overflow_payload.extend_from_slice(&compressed_32);

    let metadata_16 = FileMetadata {
        filename: "overflow.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: 16,
        sha256: sha256_hex(&actual_32[..16]),
    };
    let container = build_raw_container(FLAG_LZ4_COMPRESSED, &metadata_16, &overflow_payload);
    let err = unpack_file(&container).expect_err("LZ4 stream exceeding declared_size must fail");
    assert!(
        err.contains("LZ4 decompression failed"),
        "unexpected error: {err}"
    );

    // 2. LZ4 stream emitting only 8 bytes when declared_size & original_size are 16
    let actual_8 = vec![b'B'; 8];
    let compressed_8 = lz4_flex::compress(&actual_8);
    let mut underflow_payload = Vec::with_capacity(4 + compressed_8.len());
    underflow_payload.extend_from_slice(&16u32.to_le_bytes());
    underflow_payload.extend_from_slice(&compressed_8);

    let container_short = build_raw_container(FLAG_LZ4_COMPRESSED, &metadata_16, &underflow_payload);
    let err_short =
        unpack_file(&container_short).expect_err("LZ4 stream shorter than declared_size must fail");
    assert!(
        err_short.contains("decompressed size mismatch"),
        "unexpected error: {err_short}"
    );
}

#[test]
fn framing_handles_empty_compressed_and_uncompressed_size_mismatch() {
    // 1. Empty compressed container (original_size == 0, declared_size == 0)
    let metadata_empty = FileMetadata {
        filename: "empty.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: 0,
        sha256: sha256_hex(&[]),
    };
    let empty_lz4_payload = 0u32.to_le_bytes();
    let container_empty =
        build_raw_container(FLAG_LZ4_COMPRESSED, &metadata_empty, &empty_lz4_payload);
    let unpacked = unpack_file(&container_empty).expect("empty compressed container should unpack");
    assert!(unpacked.verified);
    assert!(unpacked.compressed);
    assert!(unpacked.data.is_empty());

    // 2. Uncompressed container whose payload length does not match original_size
    let metadata_mismatch = FileMetadata {
        filename: "raw.bin".to_string(),
        mime_type: "application/octet-stream".to_string(),
        original_size: 16,
        sha256: sha256_hex(&[1u8; 4]),
    };
    let container_raw = build_raw_container(0, &metadata_mismatch, &[1u8; 4]);
    let err = unpack_file(&container_raw).expect_err("uncompressed size mismatch must fail");
    assert!(err.contains("Size mismatch"), "unexpected error: {err}");
}

#[test]
fn framing_rejects_overflowing_meta_len() {
    // Cover meta_len from u32::MAX - 13 (0xFFFFFFF2, just below 32-bit meta_end + 4 overflow)
    // through u32::MAX - 12..=u32::MAX - 9 (0xFFFFFFF3..=0xFFFFFFF6, where 9 + meta_len fits
    // in 32-bit usize but meta_end + 4 wraps) and u32::MAX - 8..=u32::MAX (where 9 + meta_len
    // overflows 32-bit usize).
    for meta_len in (u32::MAX - 13)..=u32::MAX {
        let mut container = Vec::with_capacity(13);
        container.extend_from_slice(b"AGP1");
        container.push(0x00); // flags = uncompressed
        container.extend_from_slice(&meta_len.to_le_bytes());
        container.extend_from_slice(&0u32.to_le_bytes()); // 4 trailing bytes (total length 13)

        let err = unpack_file(&container)
            .expect_err(&format!("meta_len=0x{meta_len:08X} must return Err"));
        if usize::BITS == 32 && meta_len >= u32::MAX - 12 {
            assert!(
                err.contains("Metadata length overflow"),
                "expected overflow error for meta_len=0x{meta_len:08X}, got: {err}"
            );
        } else {
            assert!(
                err.contains("Container truncated in metadata section"),
                "expected truncation error for meta_len=0x{meta_len:08X}, got: {err}"
            );
        }
    }
}

#[test]
fn fountain_round_trip_with_40_percent_packet_loss_and_duplicates() {
    let original = pseudo_random_bytes(16 * 1024, 1337);
    let packaged = pack_file(&original, "firmware.bin", "application/octet-stream").expect("pack");

    let mut tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 650);
    let mut rx = FountainReceiver::new();
    let k = tx.total_source_packets();
    assert!(k >= 20);

    let mut sent = 0u32;
    let mut dropped = 0u32;

    while !rx.is_complete() && sent < k * 4 {
        let pkt = tx.next_packet();
        sent += 1;

        // Simulate 40% packet drop
        if sent.is_multiple_of(5) || sent % 5 == 2 {
            dropped += 1;
            continue;
        }

        let st = rx.ingest_qr_text(&pkt.qr_text).expect("ingest");
        assert!(st.accepted);
        assert!(!st.duplicate);

        // Feed a duplicate of the same frame to verify deduplication
        if !st.complete {
            let dup = rx.ingest_qr_text(&pkt.qr_text).expect("dup ingest");
            assert!(dup.duplicate);
            assert!(!dup.accepted);
        }
    }

    assert!(dropped > 0);
    assert!(rx.is_complete(), "receiver should complete despite 40% loss");

    let reconstructed_container = rx.take_reconstructed().expect("container");
    let unpacked = unpack_file(&reconstructed_container).expect("unpack");
    assert!(unpacked.verified);
    assert_eq!(unpacked.data, original);
    assert_eq!(unpacked.metadata.filename, "firmware.bin");
}

#[test]
fn fountain_late_join_pure_repair_packets_no_restart_needed() {
    let original = pseudo_random_bytes(8192, 9999);
    let packaged = pack_file(&original, "late_join.bin", "application/octet-stream").expect("pack");

    let tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 500);
    let k = tx.total_source_packets();
    assert!(k >= 15, "expected multiple source packets, got {k}");
    let mut rx = FountainReceiver::new();

    // Receiver joins AFTER all systematic packets (0..k) were already missed!
    let mut idx = k + 5;
    while !rx.is_complete() && idx < k * 4 + 20 {
        let pkt = tx.packet_at(idx);
        assert!(pkt.is_repair);
        let _ = rx.ingest_qr_text(&pkt.qr_text).expect("ingest repair");
        idx += 1;
    }

    assert!(
        rx.is_complete(),
        "receiver must reconstruct purely from repair packets without restarting"
    );
    let unpacked = unpack_file(&rx.take_reconstructed().unwrap()).expect("unpack");
    assert!(unpacked.verified);
    assert_eq!(unpacked.data, original);
}

#[test]
fn fountain_session_switch_resets_receiver_cleanly() {
    let file_a = pseudo_random_bytes(3000, 1);
    let file_b = pseudo_random_bytes(3500, 2);

    let pack_a = pack_file(&file_a, "a.bin", "application/octet-stream").unwrap();
    let pack_b = pack_file(&file_b, "b.bin", "application/octet-stream").unwrap();

    let mut tx_a = FountainTransmitter::new(&pack_a.container, pack_a.session_id, 600);
    let mut tx_b = FountainTransmitter::new(&pack_b.container, pack_b.session_id, 600);
    let mut rx = FountainReceiver::new();

    // Feed a couple of packets from session A
    for _ in 0..2 {
        let p = tx_a.next_packet();
        rx.ingest_qr_text(&p.qr_text).unwrap();
    }

    // Now switch to session B mid-stream
    let first_b = tx_b.next_packet();
    let st = rx.ingest_qr_text(&first_b.qr_text).unwrap();
    assert!(st.session_changed, "switching to new session must trigger reset");

    while !rx.is_complete() {
        let p = tx_b.next_packet();
        rx.ingest_qr_text(&p.qr_text).unwrap();
    }

    let unpacked = unpack_file(&rx.take_reconstructed().unwrap()).unwrap();
    assert_eq!(unpacked.metadata.filename, "b.bin");
    assert_eq!(unpacked.data, file_b);
}

#[test]
fn full_end_to_end_qr_encode_render_rqrr_decode_reconstruct() {
    let original = b"Full optical pipeline test: Rust qrcode -> quiet-zone luma -> rqrr -> RaptorQ -> LZ4 -> SHA-256!"
        .repeat(40);
    let packaged = pack_file(&original, "optical_test.txt", "text/plain").expect("pack");

    let mut tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 650);
    let mut rx = FountainReceiver::new();
    let qr_decoder = QrFrameDecoder::new();

    let mut frames_rendered = 0u32;
    while !rx.is_complete() && frames_rendered < 20 {
        let pkt = tx.next_packet();
        frames_rendered += 1;

        // Encode QR matrix in Rust
        let matrix = encode_qr_matrix(&pkt.qr_text, parse_ec_level("L")).expect("qr encode");
        // Render to grayscale image with 4-module quiet zone at 4px/module
        let (dim, luma) = render_matrix_to_luma(&matrix, 4, 4);

        // Decode image with rqrr in Rust
        let decoded_text = qr_decoder
            .decode_luma(&luma, dim, dim)
            .expect("rqrr must decode rendered QR frame");
        assert_eq!(decoded_text, pkt.qr_text);

        rx.ingest_qr_text(&decoded_text).expect("ingest decoded QR");
    }

    assert!(rx.is_complete(), "end-to-end optical transfer must complete");
    let unpacked = unpack_file(&rx.take_reconstructed().unwrap()).expect("unpack");
    assert!(unpacked.verified);
    assert_eq!(unpacked.metadata.filename, "optical_test.txt");
    assert_eq!(unpacked.metadata.mime_type, "text/plain");
    assert_eq!(unpacked.data, original);
}

fn build_raw_qr_frame(
    session_id: u32,
    transfer_length: u64,
    symbol_size: u16,
    source_blocks: u8,
    sub_blocks: u16,
    symbol_alignment: u8,
    sbn: u8,
    esi: u32,
    payload: &[u8],
) -> String {
    let mut wire = Vec::with_capacity(4 + 12 + 4 + payload.len());
    wire.extend_from_slice(&session_id.to_le_bytes());
    wire.push(((transfer_length >> 32) & 0xFF) as u8);
    wire.push(((transfer_length >> 24) & 0xFF) as u8);
    wire.push(((transfer_length >> 16) & 0xFF) as u8);
    wire.push(((transfer_length >> 8) & 0xFF) as u8);
    wire.push((transfer_length & 0xFF) as u8);
    wire.push(0); // reserved
    wire.extend_from_slice(&symbol_size.to_be_bytes());
    wire.push(source_blocks);
    wire.extend_from_slice(&sub_blocks.to_be_bytes());
    wire.push(symbol_alignment);
    wire.push(sbn);
    wire.push(((esi >> 16) & 0xFF) as u8);
    wire.push(((esi >> 8) & 0xFF) as u8);
    wire.push((esi & 0xFF) as u8);
    wire.extend_from_slice(payload);

    format!("AG1:{}", base45::encode(&wire))
}

#[test]
fn fountain_rejects_malformed_oti_and_packet_bounds_without_panicking() {
    let mut rx = FountainReceiver::new();
    let payload_64 = vec![0xAAu8; 64];

    let malformed_cases = [
        (
            "zero_source_blocks",
            build_raw_qr_frame(1, 100, 64, 0, 1, 8, 0, 0, &payload_64),
        ),
        (
            "zero_sub_blocks",
            build_raw_qr_frame(2, 100, 64, 1, 0, 8, 0, 0, &payload_64),
        ),
        (
            "zero_symbol_alignment",
            build_raw_qr_frame(3, 100, 64, 1, 1, 0, 0, 0, &payload_64),
        ),
        (
            "misaligned_symbol_size",
            build_raw_qr_frame(4, 100, 65, 1, 1, 8, 0, 0, &[0xAAu8; 65]),
        ),
        (
            "oob_sbn",
            build_raw_qr_frame(5, 100, 64, 1, 1, 8, 1, 0, &payload_64),
        ),
        (
            "oob_sbn_255",
            build_raw_qr_frame(6, 100, 64, 1, 1, 8, 255, 0, &[0x01u8]),
        ),
        (
            "oversized_transfer_length",
            build_raw_qr_frame(7, 1_000_000_000, 64, 1, 1, 8, 0, 0, &payload_64),
        ),
        (
            "oversized_symbol_size",
            build_raw_qr_frame(8, 100, 4097, 1, 1, 1, 0, 0, &payload_64),
        ),
        (
            "too_many_symbols_per_block",
            // 56404 bytes with symbol_size=1 and source_blocks=1 exceeds RFC 6330 K'_max (56403)
            build_raw_qr_frame(9, 56_404, 1, 1, 1, 1, 0, 0, &[0xAAu8]),
        ),
        (
            "truncated_packet_payload",
            build_raw_qr_frame(10, 100, 64, 1, 1, 8, 0, 0, &[0xAAu8; 1]),
        ),
        (
            "oversized_packet_payload",
            build_raw_qr_frame(11, 100, 64, 1, 1, 8, 0, 0, &[0xAAu8; 65]),
        ),
    ];

    for (name, qr_text) in malformed_cases {
        let res = rx.ingest_qr_text(&qr_text);
        assert!(res.is_err(), "expected Err for malformed case '{name}', got {res:?}");
    }

    // Receiver must still work normally for a valid transfer afterwards
    let original = pseudo_random_bytes(1024, 555);
    let packaged = pack_file(&original, "valid_after_malformed.bin", "application/octet-stream")
        .expect("pack");
    let mut tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 256);
    while !rx.is_complete() {
        let pkt = tx.next_packet();
        rx.ingest_qr_text(&pkt.qr_text).expect("valid packet after malformed");
    }
    let unpacked = unpack_file(&rx.take_reconstructed().unwrap()).expect("unpack");
    assert!(unpacked.verified);
    assert_eq!(unpacked.data, original);
}

#[test]
fn fountain_malformed_or_mismatched_oti_does_not_corrupt_active_session() {
    let original = pseudo_random_bytes(4096, 8888);
    let packaged = pack_file(&original, "active.bin", "application/octet-stream").expect("pack");
    let mut tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 512);
    let mut rx = FountainReceiver::new();

    // Start a valid session by ingesting the first packet
    let first = tx.next_packet();
    let st1 = rx.ingest_qr_text(&first.qr_text).expect("first valid packet");
    assert_eq!(st1.unique_packets, 1);

    // 1. Feed malformed frames with a DIFFERENT session_id — must NOT reset active session
    let bad_new_session = build_raw_qr_frame(
        packaged.session_id.wrapping_add(1),
        100,
        64,
        0,
        1,
        8,
        0,
        0,
        &[0xBBu8; 64],
    );
    assert!(rx.ingest_qr_text(&bad_new_session).is_err());

    let bad_sbn_new_session = build_raw_qr_frame(
        packaged.session_id.wrapping_add(2),
        100,
        64,
        1,
        1,
        8,
        2,
        0,
        &[0xBBu8; 64],
    );
    assert!(rx.ingest_qr_text(&bad_sbn_new_session).is_err());

    // 2. Feed a frame with the SAME session_id but a DIFFERENT (valid) OTI — must be rejected
    let mismatched_oti_same_session = build_raw_qr_frame(
        packaged.session_id,
        128,
        64,
        1,
        1,
        8,
        0,
        0,
        &[0xCCu8; 64],
    );
    let err = rx
        .ingest_qr_text(&mismatched_oti_same_session)
        .expect_err("mismatched OTI on active session must fail");
    assert!(
        err.contains("OTI"),
        "expected OTI mismatch error message, got: {err}"
    );

    // 3. Continue feeding the remaining valid packets from the original session — must complete without session_changed!
    while !rx.is_complete() {
        let pkt = tx.next_packet();
        let st = rx.ingest_qr_text(&pkt.qr_text).expect("continue valid session");
        assert!(
            !st.session_changed,
            "active session must not have been reset by malformed frames"
        );
    }

    let unpacked = unpack_file(&rx.take_reconstructed().unwrap()).expect("unpack");
    assert!(unpacked.verified);
    assert_eq!(unpacked.data, original);
}

fn luma_to_rgba(luma: &[u8]) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(luma.len() * 4);
    for &px in luma {
        rgba.extend_from_slice(&[px, px, px, 255]);
    }
    rgba
}

#[test]
fn decode_rgba_gates_inverted_qr_pass() {
    let payload = "AG1:TEST-INVERTED-GATING-PAYLOAD";
    let matrix = encode_qr_matrix(payload, parse_ec_level("L")).expect("qr encode");
    let (dim, normal_luma) = render_matrix_to_luma(&matrix, 4, 4);
    let normal_rgba = luma_to_rgba(&normal_luma);
    let inverted_luma: Vec<u8> = normal_luma.iter().map(|&px| 255 - px).collect();
    let inverted_rgba = luma_to_rgba(&inverted_luma);

    let mut decoder = QrFrameDecoder::new();

    // 1. Normal dark-on-light QR decodes with try_inverted = false
    let decoded_normal = decoder.decode_rgba(&normal_rgba, dim, dim, false);
    assert_eq!(
        decoded_normal.as_deref(),
        Some(payload),
        "normal QR frame should decode with try_inverted = false"
    );

    // 2. Inverted light-on-dark QR is skipped when try_inverted = false
    let skipped_inverted = decoder.decode_rgba(&inverted_rgba, dim, dim, false);
    assert_eq!(
        skipped_inverted, None,
        "inverted QR frame should be skipped when try_inverted = false"
    );

    // 3. Inverted light-on-dark QR decodes when try_inverted = true
    let decoded_inverted = decoder.decode_rgba(&inverted_rgba, dim, dim, true);
    assert_eq!(
        decoded_inverted.as_deref(),
        Some(payload),
        "inverted QR frame should decode when try_inverted = true"
    );
}

#[test]
fn fountain_block_states_tracks_systematic_and_repaired_provenance() {
    let original = pseudo_random_bytes(8192, 2026);
    let packaged = pack_file(&original, "provenance.bin", "application/octet-stream").expect("pack");

    let tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 512);
    let k = tx.total_source_packets();
    assert!(k >= 10);
    let mut rx = FountainReceiver::new();

    // Feed only even systematic packets (0, 2, 4, ...)
    for idx in (0..k).step_by(2) {
        let pkt = tx.packet_at(idx);
        let st = rx.ingest_qr_text(&pkt.qr_text).expect("ingest systematic");
        assert_eq!(st.block_states[idx as usize], 1, "systematic block must be state 1");
    }

    // Odd indices should still be pending (0) before repair packets arrive
    for idx in (1..k).step_by(2) {
        assert_eq!(rx.block_states()[idx as usize], 0, "missing block must be pending 0");
    }

    // Feed repair packets until complete
    let mut repair_idx = k;
    while !rx.is_complete() && repair_idx < k * 4 {
        let pkt = tx.packet_at(repair_idx);
        assert!(pkt.is_repair);
        let _ = rx.ingest_qr_text(&pkt.qr_text).expect("ingest repair");
        repair_idx += 1;
    }

    assert!(rx.is_complete());
    let final_states = rx.block_states();
    assert_eq!(final_states.len(), k as usize);
    for idx in 0..k {
        if idx % 2 == 0 {
            assert_eq!(final_states[idx as usize], 1, "even block was received systematically");
        } else {
            assert_eq!(final_states[idx as usize], 2, "odd block was fountain-repaired");
        }
    }

    // Reset must clear block_states
    rx.reset();
    assert!(rx.block_states().is_empty());
}

#[test]
fn framing_allow_mismatch_reports_unverified_and_computed_hash() {
    let data = pseudo_random_bytes(1024, 555);
    let mut packed = pack_file(&data, "corrupted.bin", "application/octet-stream").expect("pack");
    let last = packed.container.len() - 1;
    packed.container[last] ^= 0xFF;

    let unpacked = unpack_file_allow_mismatch(&packed.container).expect("should unpack with mismatch");
    assert!(!unpacked.verified);
    assert_ne!(unpacked.metadata.sha256, unpacked.computed_sha256);
    assert_eq!(unpacked.computed_sha256.len(), 64);
}

#[test]
fn fountain_block_states_track_exact_systematic_and_repaired_indices() {
    let original = pseudo_random_bytes(8192, 2026);
    let packaged = pack_file(&original, "constellation.bin", "application/octet-stream").expect("pack");

    let tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 500);
    let k = tx.total_source_packets();
    assert!(k >= 10, "expected at least 10 blocks, got {k}");
    let mut rx = FountainReceiver::new();

    // Deliver out-of-order systematic packets while dropping indices 0, 2, 5
    let dropped_indices = [0u32, 2u32, 5u32];
    let mut last_status = None;
    for idx in (0..k).rev() {
        if dropped_indices.contains(&idx) {
            continue;
        }
        let pkt = tx.packet_at(idx);
        let st = rx.ingest_qr_text(&pkt.qr_text).expect("ingest systematic");
        assert_eq!(st.block_states.len(), k as usize);
        assert_eq!(st.block_states[idx as usize], 1, "block {idx} must be systematic (1)");
        for &d in &dropped_indices {
            assert_eq!(st.block_states[d as usize], 0, "dropped block {d} must stay pending (0)");
        }
        last_status = Some(st);
    }
    assert!(!last_status.unwrap().complete);

    // Feed fountain repair packets until completion
    let mut repair_idx = k;
    let mut final_status = None;
    while !rx.is_complete() && repair_idx < k * 3 {
        let pkt = tx.packet_at(repair_idx);
        let st = rx.ingest_qr_text(&pkt.qr_text).expect("ingest repair");
        final_status = Some(st);
        repair_idx += 1;
    }

    let done = final_status.expect("final status");
    assert!(done.complete);
    for idx in 0..k {
        if dropped_indices.contains(&idx) {
            assert_eq!(done.block_states[idx as usize], 2, "repaired block {idx} must be state 2");
        } else {
            assert_eq!(done.block_states[idx as usize], 1, "systematic block {idx} must stay state 1");
        }
    }
}

#[test]
fn fountain_completion_persists_after_take_reconstructed_until_new_session() {
    let file_a = pseudo_random_bytes(3200, 101);
    let file_b = pseudo_random_bytes(3600, 202);

    let pack_a = pack_file(&file_a, "first.bin", "application/octet-stream").expect("pack a");
    let pack_b = pack_file(&file_b, "second.bin", "application/octet-stream").expect("pack b");

    let mut tx_a = FountainTransmitter::new(&pack_a.container, pack_a.session_id, 600);
    let mut tx_b = FountainTransmitter::new(&pack_b.container, pack_b.session_id, 600);
    let mut rx = FountainReceiver::new();

    let mut last_packet_a = None;
    while !rx.is_complete() {
        let pkt = tx_a.next_packet();
        rx.ingest_qr_text(&pkt.qr_text).expect("ingest a");
        last_packet_a = Some(pkt);
    }

    // Consume reconstructed bytes (just like WasmReceiver::take_reconstructed_file does).
    let reconstructed_a = rx
        .take_reconstructed()
        .expect("reconstructed bytes available once");
    let unpacked_a = unpack_file(&reconstructed_a).expect("unpack a");
    assert!(unpacked_a.verified);
    assert_eq!(unpacked_a.data, file_a);
    assert!(
        rx.is_complete(),
        "session must remain marked complete after take_reconstructed"
    );

    // Feeding a duplicate packet from the same session must keep progress at 1.0 and complete == true.
    let dup_status = rx
        .ingest_qr_text(&last_packet_a.unwrap().qr_text)
        .expect("ingest duplicate after take");
    assert_eq!(dup_status.progress, 1.0);
    assert!(dup_status.complete);
    assert!(!dup_status.accepted);
    assert!(dup_status.duplicate);
    assert!(!dup_status.session_changed);

    // Feeding an unseen repair packet from the same session must also keep progress at 1.0 and complete == true.
    let extra_repair_a = tx_a.packet_at(tx_a.total_source_packets() + 10);
    let extra_status = rx
        .ingest_qr_text(&extra_repair_a.qr_text)
        .expect("ingest extra repair after take");
    assert_eq!(extra_status.progress, 1.0);
    assert!(extra_status.complete);
    assert!(!extra_status.accepted);
    assert!(extra_status.duplicate);
    assert!(!extra_status.session_changed);

    // Feeding a packet from a new session_id must reset completion and start a fresh transfer.
    let first_b = tx_b.next_packet();
    let switch_status = rx
        .ingest_qr_text(&first_b.qr_text)
        .expect("ingest new session");
    assert!(switch_status.session_changed);
    assert_eq!(switch_status.session_id, pack_b.session_id);
    assert!(switch_status.accepted);
    assert!(!switch_status.complete);
    assert!(switch_status.progress < 1.0);
    assert!(!rx.is_complete());

    while !rx.is_complete() {
        let pkt = tx_b.next_packet();
        rx.ingest_qr_text(&pkt.qr_text).expect("ingest b");
    }

    let unpacked_b = unpack_file(&rx.take_reconstructed().expect("reconstructed b")).expect("unpack b");
    assert!(unpacked_b.verified);
    assert_eq!(unpacked_b.metadata.filename, "second.bin");
    assert_eq!(unpacked_b.data, file_b);
}

#[test]
fn ingest_status_serializes_with_expected_camelcase_keys() {
    let original = pseudo_random_bytes(4096, 2026);
    let packaged = pack_file(&original, "contract.bin", "application/octet-stream").expect("pack");
    let mut tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 500);
    let mut rx = FountainReceiver::new();

    let first_pkt = tx.next_packet();
    let status = rx.ingest_qr_text(&first_pkt.qr_text).expect("ingest first");

    let json = serde_json::to_value(&status).expect("serialize IngestStatus to JSON");
    let obj = json.as_object().expect("IngestStatus must serialize to JSON object");

    let expected_keys = [
        "accepted",
        "duplicate",
        "sessionChanged",
        "sessionId",
        "uniquePackets",
        "duplicatePackets",
        "estimatedTotal",
        "progress",
        "complete",
        "isRepair",
        "blockStates",
    ];
    assert_eq!(obj.len(), expected_keys.len(), "unexpected key count: {obj:?}");
    for key in expected_keys {
        assert!(obj.contains_key(key), "missing expected camelCase key `{key}` in {obj:?}");
    }

    assert_eq!(obj["accepted"], serde_json::json!(true));
    assert_eq!(obj["duplicate"], serde_json::json!(false));
    assert_eq!(obj["sessionChanged"], serde_json::json!(true));
    assert_eq!(obj["sessionId"], serde_json::json!(packaged.session_id));
    assert_eq!(obj["uniquePackets"], serde_json::json!(1));
    assert_eq!(obj["duplicatePackets"], serde_json::json!(0));
    assert_eq!(obj["estimatedTotal"], serde_json::json!(status.estimated_total));
    assert_eq!(obj["progress"], serde_json::json!(status.progress));
    assert_eq!(obj["complete"], serde_json::json!(false));
    assert_eq!(obj["isRepair"], serde_json::json!(false));
    assert_eq!(obj["blockStates"], serde_json::json!(status.block_states));
}

#[test]
fn ingest_status_tracks_accepted_duplicate_and_post_completion_states() {
    let original = pseudo_random_bytes(4096, 4242);
    let packaged = pack_file(&original, "status.bin", "application/octet-stream").expect("pack");
    let tx = FountainTransmitter::new(&packaged.container, packaged.session_id, 500);
    let k = tx.total_source_packets();
    assert!(k >= 5, "expected multiple packets, got {k}");

    let mut rx = FountainReceiver::new();

    // 1. First accepted packet
    let pkt0 = tx.packet_at(0);
    let st_accepted = rx.ingest_qr_text(&pkt0.qr_text).expect("ingest pkt0");
    assert!(st_accepted.accepted);
    assert!(!st_accepted.duplicate);
    assert!(st_accepted.session_changed);
    assert_eq!(st_accepted.session_id, packaged.session_id);
    assert_eq!(st_accepted.unique_packets, 1);
    assert_eq!(st_accepted.duplicate_packets, 0);
    assert!(!st_accepted.complete);
    assert!(!st_accepted.is_repair);
    assert!(st_accepted.progress > 0.0 && st_accepted.progress <= 0.99);

    // 2. Pre-completion duplicate increments duplicate_packets and stays incomplete
    let st_dup = rx.ingest_qr_text(&pkt0.qr_text).expect("ingest dup pkt0");
    assert!(!st_dup.accepted);
    assert!(st_dup.duplicate);
    assert!(!st_dup.session_changed);
    assert_eq!(st_dup.unique_packets, 1);
    assert_eq!(st_dup.duplicate_packets, 1);
    assert!(!st_dup.complete);
    assert_eq!(st_dup.progress, st_accepted.progress);

    // 3. Feed packets until reconstruction completes
    let mut idx = 1u32;
    let mut last_status = st_dup;
    while !last_status.complete && idx < k * 3 {
        let pkt = tx.packet_at(idx);
        last_status = rx.ingest_qr_text(&pkt.qr_text).expect("ingest packet");
        if !last_status.complete {
            assert!(last_status.accepted);
            assert!(!last_status.duplicate);
            assert!(last_status.progress <= 0.99);
        }
        idx += 1;
    }

    assert!(last_status.complete, "receiver should complete");
    assert!(last_status.accepted);
    assert!(!last_status.duplicate);
    assert_eq!(last_status.progress, 1.0);
    let final_unique = last_status.unique_packets;
    let final_dups = last_status.duplicate_packets;
    assert_eq!(final_dups, 1);

    // 4. Post-completion packet returns complete=true, progress=1.0, and does NOT increment duplicate_packets
    let repair_pkt = tx.packet_at(k + 2);
    let st_post = rx
        .ingest_qr_text(&repair_pkt.qr_text)
        .expect("ingest post-completion repair packet");
    assert!(!st_post.accepted);
    assert!(st_post.duplicate);
    assert!(!st_post.session_changed);
    assert!(st_post.complete);
    assert_eq!(st_post.progress, 1.0);
    assert_eq!(st_post.unique_packets, final_unique);
    assert_eq!(
        st_post.duplicate_packets, final_dups,
        "post-completion packets must not increment duplicate_packets"
    );
    assert!(st_post.is_repair);
}
