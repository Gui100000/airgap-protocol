use airgap_wasm::base45;
use airgap_wasm::fountain::{FountainReceiver, FountainTransmitter};
use airgap_wasm::framing::{pack_file, sha256_hex, unpack_file};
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
        if sent % 5 == 0 || sent % 5 == 2 {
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
