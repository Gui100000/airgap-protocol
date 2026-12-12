//! WebAssembly FFI entrypoints for AirGap Protocol.

pub mod base45;
pub mod fountain;
pub mod framing;
pub mod qr;

use qrcode::EcLevel;
use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::fountain::{FountainReceiver, FountainTransmitter, GeneratedPacket};
use crate::framing::{pack_file, unpack_file};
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
    #[serde(with = "serde_bytes")]
    modules: Vec<u8>,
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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReconstructedFileJs {
    filename: String,
    mime_type: String,
    original_size: u64,
    sha256: String,
    compressed: bool,
    verified: bool,
    #[serde(with = "serde_bytes")]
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
        };
        serde_wasm_bindgen::to_value(&js_status).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn take_reconstructed_file(&mut self) -> Result<JsValue, JsValue> {
        let container = self
            .fountain
            .take_reconstructed()
            .ok_or_else(|| JsValue::from_str("File reconstruction is not complete yet"))?;
        let unpacked = unpack_file(&container).map_err(|e| JsValue::from_str(&e))?;
        let js_file = ReconstructedFileJs {
            filename: unpacked.metadata.filename,
            mime_type: unpacked.metadata.mime_type,
            original_size: unpacked.metadata.original_size,
            sha256: unpacked.metadata.sha256,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde::ser::{self, Impossible, SerializeSeq, SerializeStruct, Serializer};
    use std::collections::HashMap;
    use std::fmt;

    #[derive(Debug)]
    struct InspectError(String);

    impl fmt::Display for InspectError {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(&self.0)
        }
    }

    impl std::error::Error for InspectError {}

    impl ser::Error for InspectError {
        fn custom<T: fmt::Display>(msg: T) -> Self {
            Self(msg.to_string())
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum FieldKind {
        Bytes,
        Seq,
        Other,
    }

    struct FieldKindSerializer;

    impl Serializer for FieldKindSerializer {
        type Ok = FieldKind;
        type Error = InspectError;
        type SerializeSeq = SeqCollector;
        type SerializeTuple = Impossible<FieldKind, InspectError>;
        type SerializeTupleStruct = Impossible<FieldKind, InspectError>;
        type SerializeTupleVariant = Impossible<FieldKind, InspectError>;
        type SerializeMap = Impossible<FieldKind, InspectError>;
        type SerializeStruct = Impossible<FieldKind, InspectError>;
        type SerializeStructVariant = Impossible<FieldKind, InspectError>;

        fn serialize_bool(self, _: bool) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_i8(self, _: i8) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_i16(self, _: i16) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_i32(self, _: i32) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_i64(self, _: i64) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_u8(self, _: u8) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_u16(self, _: u16) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_u32(self, _: u32) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_u64(self, _: u64) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_f32(self, _: f32) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_f64(self, _: f64) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_char(self, _: char) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_str(self, _: &str) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_bytes(self, _: &[u8]) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Bytes)
        }
        fn serialize_none(self) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<FieldKind, InspectError> {
            v.serialize(self)
        }
        fn serialize_unit(self) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_unit_struct(self, _: &'static str) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_unit_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
        ) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Other)
        }
        fn serialize_newtype_struct<T: ?Sized + Serialize>(
            self,
            _: &'static str,
            v: &T,
        ) -> Result<FieldKind, InspectError> {
            v.serialize(self)
        }
        fn serialize_newtype_variant<T: ?Sized + Serialize>(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            v: &T,
        ) -> Result<FieldKind, InspectError> {
            v.serialize(self)
        }
        fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, InspectError> {
            Ok(SeqCollector)
        }
        fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, InspectError> {
            Err(InspectError("unexpected tuple".into()))
        }
        fn serialize_tuple_struct(
            self,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeTupleStruct, InspectError> {
            Err(InspectError("unexpected tuple struct".into()))
        }
        fn serialize_tuple_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeTupleVariant, InspectError> {
            Err(InspectError("unexpected tuple variant".into()))
        }
        fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, InspectError> {
            Err(InspectError("unexpected map".into()))
        }
        fn serialize_struct(
            self,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeStruct, InspectError> {
            Err(InspectError("unexpected nested struct".into()))
        }
        fn serialize_struct_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeStructVariant, InspectError> {
            Err(InspectError("unexpected struct variant".into()))
        }
    }

    struct SeqCollector;

    impl SerializeSeq for SeqCollector {
        type Ok = FieldKind;
        type Error = InspectError;

        fn serialize_element<T: ?Sized + Serialize>(&mut self, _: &T) -> Result<(), InspectError> {
            Ok(())
        }
        fn end(self) -> Result<FieldKind, InspectError> {
            Ok(FieldKind::Seq)
        }
    }

    struct StructInspector {
        fields: HashMap<&'static str, FieldKind>,
    }

    impl SerializeStruct for StructInspector {
        type Ok = HashMap<&'static str, FieldKind>;
        type Error = InspectError;

        fn serialize_field<T: ?Sized + Serialize>(
            &mut self,
            key: &'static str,
            value: &T,
        ) -> Result<(), InspectError> {
            let kind = value.serialize(FieldKindSerializer)?;
            self.fields.insert(key, kind);
            Ok(())
        }

        fn end(self) -> Result<Self::Ok, InspectError> {
            Ok(self.fields)
        }
    }

    struct TopLevelStructSerializer;

    impl Serializer for TopLevelStructSerializer {
        type Ok = HashMap<&'static str, FieldKind>;
        type Error = InspectError;
        type SerializeSeq = Impossible<Self::Ok, InspectError>;
        type SerializeTuple = Impossible<Self::Ok, InspectError>;
        type SerializeTupleStruct = Impossible<Self::Ok, InspectError>;
        type SerializeTupleVariant = Impossible<Self::Ok, InspectError>;
        type SerializeMap = Impossible<Self::Ok, InspectError>;
        type SerializeStruct = StructInspector;
        type SerializeStructVariant = Impossible<Self::Ok, InspectError>;

        fn serialize_bool(self, _: bool) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_i8(self, _: i8) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_i16(self, _: i16) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_i32(self, _: i32) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_i64(self, _: i64) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_u8(self, _: u8) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_u16(self, _: u16) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_u32(self, _: u32) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_u64(self, _: u64) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_f32(self, _: f32) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_f64(self, _: f64) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_char(self, _: char) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_str(self, _: &str) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_bytes(self, _: &[u8]) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_none(self) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_some<T: ?Sized + Serialize>(self, _: &T) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_unit(self) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_unit_struct(self, _: &'static str) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_unit_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
        ) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_newtype_struct<T: ?Sized + Serialize>(
            self,
            _: &'static str,
            _: &T,
        ) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_newtype_variant<T: ?Sized + Serialize>(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            _: &T,
        ) -> Result<Self::Ok, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_tuple_struct(
            self,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeTupleStruct, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_tuple_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeTupleVariant, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, InspectError> {
            Err(InspectError("expected struct".into()))
        }
        fn serialize_struct(
            self,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeStruct, InspectError> {
            Ok(StructInspector {
                fields: HashMap::new(),
            })
        }
        fn serialize_struct_variant(
            self,
            _: &'static str,
            _: u32,
            _: &'static str,
            _: usize,
        ) -> Result<Self::SerializeStructVariant, InspectError> {
            Err(InspectError("expected struct".into()))
        }
    }

    #[test]
    fn qr_frame_js_serializes_modules_as_bytes_and_omits_qr_text() {
        let frame = QrFrameJs {
            packet_index: 0,
            session_id: 1,
            source_block: 0,
            esi: 0,
            is_repair: false,
            wire_bytes: 16,
            width: 21,
            modules: vec![0, 1, 0, 1],
        };
        let fields = frame.serialize(TopLevelStructSerializer).expect("serialize QrFrameJs");
        assert_eq!(
            fields.get("modules"),
            Some(&FieldKind::Bytes),
            "QrFrameJs.modules must serialize via serde_bytes (serialize_bytes), not serialize_seq"
        );
        assert!(
            !fields.contains_key("qrText"),
            "QrFrameJs must not serialize unused qrText field"
        );
    }

    #[test]
    fn reconstructed_file_js_serializes_data_as_bytes() {
        let file = ReconstructedFileJs {
            filename: "sample.bin".to_string(),
            mime_type: "application/octet-stream".to_string(),
            original_size: 4,
            sha256: "00".repeat(32),
            compressed: false,
            verified: true,
            data: vec![1, 2, 3, 4],
        };
        let fields = file
            .serialize(TopLevelStructSerializer)
            .expect("serialize ReconstructedFileJs");
        assert_eq!(
            fields.get("data"),
            Some(&FieldKind::Bytes),
            "ReconstructedFileJs.data must serialize via serde_bytes (serialize_bytes), not serialize_seq"
        );
    }
}
