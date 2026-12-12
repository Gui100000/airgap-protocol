//! WebAssembly FFI entrypoints for AirGap Protocol.

pub mod base45;
pub mod fountain;
pub mod framing;
pub mod qr;

use qrcode::EcLevel;
use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::fountain::{FountainReceiver, FountainTransmitter, GeneratedPacket};
use crate::framing::{pack_file, unpack_file_allow_mismatch};
use crate::qr::{encode_qr_matrix, parse_ec_level, QrFrameDecoder};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TxMetadataJs {
    filename: String,
    mime_type: String,
    original_size: u64,
    compressed_size: usize,
    container_size: usize,
    compressed: bool,
    sha256: String,
    session_id: u32,
    total_source_packets: u32,
    symbol_size: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QrFrameJs {
    packet_index: u32,
    session_id: u32,
    source_block: u8,
    esi: u32,
    is_repair: bool,
    wire_bytes: usize,
    width: u32,
    modules: Vec<u8>,
    qr_text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IngestStatusJs {
    accepted: bool,
    duplicate: bool,
    session_changed: bool,
    session_id: u32,
    unique_packets: u32,
    duplicate_packets: u32,
    estimated_total: u32,
    progress: f64,
    complete: bool,
    is_repair: bool,
    block_states: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReconstructedFileJs {
    filename: String,
    mime_type: String,
    original_size: u64,
    sha256: String,
    computed_sha256: String,
    compressed: bool,
    verified: bool,
    data: Vec<u8>,
}

/// WebAssembly Transmitter: packages a file, encodes RaptorQ fountain packets,
/// and renders QR matrices.
#[wasm_bindgen]
pub struct WasmTransmitter {
    fountain: FountainTransmitter,
    ec_level: EcLevel,
    filename: String,
    mime_type: String,
    original_size: u64,
    compressed_size: usize,
    container_size: usize,
    compressed: bool,
    sha256: String,
}

#[wasm_bindgen]
impl WasmTransmitter {
    #[wasm_bindgen(constructor)]
    pub fn new(
        file_bytes: &[u8],
        filename: &str,
        mime_type: &str,
        chunk_size: u16,
        ecc_level: &str,
    ) -> Result<WasmTransmitter, JsValue> {
        let packaged = pack_file(file_bytes, filename, mime_type)
            .map_err(|e| JsValue::from_str(&e))?;
        let container_size = packaged.container.len();
        let fountain =
            FountainTransmitter::new(&packaged.container, packaged.session_id, chunk_size);
        let ec_level = parse_ec_level(ecc_level);

        Ok(Self {
            fountain,
            ec_level,
            filename: packaged.metadata.filename,
            mime_type: packaged.metadata.mime_type,
            original_size: packaged.metadata.original_size,
            compressed_size: packaged.payload_size,
            container_size,
            compressed: packaged.compressed,
            sha256: packaged.metadata.sha256,
        })
    }

    pub fn metadata(&self) -> Result<JsValue, JsValue> {
        let meta = TxMetadataJs {
            filename: self.filename.clone(),
            mime_type: self.mime_type.clone(),
            original_size: self.original_size,
            compressed_size: self.compressed_size,
            container_size: self.container_size,
            compressed: self.compressed,
            sha256: self.sha256.clone(),
            session_id: self.fountain.session_id(),
            total_source_packets: self.fountain.total_source_packets(),
            symbol_size: self.fountain.symbol_size(),
        };
        serde_wasm_bindgen::to_value(&meta).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn next_frame(&mut self) -> Result<JsValue, JsValue> {
        let pkt = self.fountain.next_packet();
        self.encode_packet_to_js(pkt)
    }

    pub fn frame_at(&self, index: u32) -> Result<JsValue, JsValue> {
        let pkt = self.fountain.packet_at(index);
        self.encode_packet_to_js(pkt)
    }

    fn encode_packet_to_js(&self, pkt: GeneratedPacket) -> Result<JsValue, JsValue> {
        let matrix = encode_qr_matrix(&pkt.qr_text, self.ec_level)
            .map_err(|e| JsValue::from_str(&e))?;
        let js_frame = QrFrameJs {
            packet_index: pkt.index,
            session_id: pkt.session_id,
            source_block: pkt.source_block,
            esi: pkt.esi,
            is_repair: pkt.is_repair,
            wire_bytes: pkt.wire_len,
            width: matrix.width,
            modules: matrix.modules,
            qr_text: pkt.qr_text,
        };
        serde_wasm_bindgen::to_value(&js_frame).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

/// WebAssembly Receiver: ingests decoded QR payloads, reconstructs the file via
/// RaptorQ fountain decoding, decompresses LZ4, and verifies SHA-256 bit-for-bit.
#[wasm_bindgen]
pub struct WasmReceiver {
    fountain: FountainReceiver,
}

#[wasm_bindgen]
impl WasmReceiver {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            fountain: FountainReceiver::new(),
        }
    }

    pub fn reset(&mut self) {
        self.fountain.reset();
    }

    pub fn ingest_qr_text(&mut self, text: &str) -> Result<JsValue, JsValue> {
        let status = self
            .fountain
            .ingest_qr_text(text)
            .map_err(|e| JsValue::from_str(&e))?;
        let js_status = IngestStatusJs {
            accepted: status.accepted,
            duplicate: status.duplicate,
            session_changed: status.session_changed,
            session_id: status.session_id,
            unique_packets: status.unique_packets,
            duplicate_packets: status.duplicate_packets,
            estimated_total: status.estimated_total,
            progress: status.progress,
            complete: status.complete,
            is_repair: status.is_repair,
            block_states: status.block_states,
        };
        serde_wasm_bindgen::to_value(&js_status).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn take_reconstructed_file(&mut self) -> Result<JsValue, JsValue> {
        let container = self
            .fountain
            .take_reconstructed()
            .ok_or_else(|| JsValue::from_str("File reconstruction is not complete yet"))?;
        let unpacked =
            unpack_file_allow_mismatch(&container).map_err(|e| JsValue::from_str(&e))?;
        let js_file = ReconstructedFileJs {
            filename: unpacked.metadata.filename,
            mime_type: unpacked.metadata.mime_type,
            original_size: unpacked.metadata.original_size,
            sha256: unpacked.metadata.sha256,
            computed_sha256: unpacked.computed_sha256,
            compressed: unpacked.compressed,
            verified: unpacked.verified,
            data: unpacked.data,
        };
        serde_wasm_bindgen::to_value(&js_file).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

impl Default for WasmReceiver {
    fn default() -> Self {
        Self::new()
    }
}

/// Reusable pure-Rust QR image decoder for use inside the dedicated Web Worker.
#[wasm_bindgen]
pub struct WasmQrDecoder {
    inner: QrFrameDecoder,
}

#[wasm_bindgen]
impl WasmQrDecoder {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: QrFrameDecoder::new(),
        }
    }

    /// Decodes a QR code from an RGBA buffer (`width * height * 4` bytes).
    /// Returns `Some(String)` on detection or `None` if no QR code was found.
    pub fn decode_rgba(&mut self, rgba: &[u8], width: u32, height: u32) -> Option<String> {
        self.inner.decode_rgba(rgba, width, height)
    }

    /// Decodes a QR code from a grayscale buffer (`width * height` bytes).
    pub fn decode_luma(&self, luma: &[u8], width: u32, height: u32) -> Option<String> {
        self.inner.decode_luma(luma, width, height)
    }
}

impl Default for WasmQrDecoder {
    fn default() -> Self {
        Self::new()
    }
}
