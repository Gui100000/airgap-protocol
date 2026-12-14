//! RaptorQ fountain code encoder/decoder and wire packet framing.
//!
//! Each QR frame encodes `"AG1:" + base45(wire_packet)` where `wire_packet` is:
//! ```text
//! [0..4]    session_id (u32 LE)
//! [4..16]   ObjectTransmissionInformation (12 bytes)
//! [16..]    Serialized raptorq::EncodingPacket (4-byte PayloadId + symbol payload)
//! ```
//!
//! Because every packet carries the 12-byte OTI and 4-byte session ID, a receiver
//! can begin scanning at any frame in the stream and seamlessly switch sessions.

use std::collections::HashSet;

use raptorq::{Decoder, Encoder, EncodingPacket, ObjectTransmissionInformation};
use serde::Serialize;

use crate::base45;

pub const QR_FRAME_PREFIX: &str = "AG1:";
const WIRE_HEADER_LEN: usize = 4 + 12;
const MAX_TRANSFER_LENGTH: u64 = 64 * 1024 * 1024; // 64 MiB
const MAX_SYMBOL_SIZE: u16 = 4096;
const MAX_SOURCE_SYMBOLS_PER_BLOCK: u64 = 56_403; // RFC 6330 K'_max

fn validate_oti(oti: ObjectTransmissionInformation) -> Result<u32, String> {
    let transfer_length = oti.transfer_length();
    if transfer_length == 0 || transfer_length > MAX_TRANSFER_LENGTH {
        return Err(format!(
            "Invalid OTI transfer_length {transfer_length} (must be 1..={MAX_TRANSFER_LENGTH})"
        ));
    }

    let symbol_size = oti.symbol_size();
    if symbol_size == 0 || symbol_size > MAX_SYMBOL_SIZE {
        return Err(format!(
            "Invalid OTI symbol_size {symbol_size} (must be 1..={MAX_SYMBOL_SIZE})"
        ));
    }

    let source_blocks = oti.source_blocks();
    if source_blocks == 0 {
        return Err("Invalid OTI header (zero source_blocks)".to_string());
    }

    let sub_blocks = oti.sub_blocks();
    if sub_blocks == 0 {
        return Err("Invalid OTI header (zero sub_blocks)".to_string());
    }

    let symbol_alignment = oti.symbol_alignment();
    if symbol_alignment == 0 {
        return Err("Invalid OTI header (zero symbol_alignment)".to_string());
    }

    let alignment_u16 = u16::from(symbol_alignment);
    if symbol_size % alignment_u16 != 0 {
        return Err(format!(
            "Invalid OTI header (symbol_size {symbol_size} is not a multiple of symbol_alignment {symbol_alignment})"
        ));
    }

    let max_sub_blocks = symbol_size / alignment_u16;
    if sub_blocks > max_sub_blocks {
        return Err(format!(
            "Invalid OTI header (sub_blocks {sub_blocks} exceeds symbol_size / symbol_alignment {max_sub_blocks})"
        ));
    }

    let total_symbols = transfer_length.div_ceil(u64::from(symbol_size));
    let max_symbols_per_block = total_symbols.div_ceil(u64::from(source_blocks));
    if max_symbols_per_block > MAX_SOURCE_SYMBOLS_PER_BLOCK {
        return Err(format!(
            "Invalid OTI header (source symbols per block {max_symbols_per_block} exceeds RFC 6330 limit {MAX_SOURCE_SYMBOLS_PER_BLOCK})"
        ));
    }

    let estimated_total = u32::try_from(total_symbols)
        .map_err(|_| "Invalid OTI header (total symbol count overflow)".to_string())?
        .max(1);

    Ok(estimated_total)
}

#[derive(Debug, Clone)]
pub struct GeneratedPacket {
    pub index: u32,
    pub session_id: u32,
    pub source_block: u8,
    pub esi: u32,
    pub is_repair: bool,
    pub qr_text: String,
    pub wire_len: usize,
}

pub struct FountainTransmitter {
    session_id: u32,
    oti_bytes: [u8; 12],
    encoder: Encoder,
    systematic_packets: Vec<EncodingPacket>,
    source_block_counts: Vec<u32>,
    next_index: u32,
}

impl FountainTransmitter {
    /// Creates a new RaptorQ fountain transmitter for `container_bytes`.
    /// `symbol_size` is clamped to a safe QR-friendly range `[64, 1200]`.
    pub fn new(container_bytes: &[u8], session_id: u32, symbol_size: u16) -> Self {
        let clamped_mtu = symbol_size.clamp(64, 1200);
        let encoder = Encoder::with_defaults(container_bytes, clamped_mtu);
        let oti = encoder.get_config();
        let oti_bytes = oti.serialize();

        let mut systematic_packets = Vec::new();
        let mut source_block_counts = Vec::new();
        for block_encoder in encoder.get_block_encoders() {
            let packets = block_encoder.source_packets();
            source_block_counts.push(packets.len() as u32);
            systematic_packets.extend(packets);
        }

        Self {
            session_id,
            oti_bytes,
            encoder,
            systematic_packets,
            source_block_counts,
            next_index: 0,
        }
    }

    pub fn session_id(&self) -> u32 {
        self.session_id
    }

    pub fn total_source_packets(&self) -> u32 {
        self.systematic_packets.len() as u32
    }

    pub fn symbol_size(&self) -> u16 {
        self.encoder.get_config().symbol_size()
    }

    /// Deterministically generates the packet for frame `index`.
    /// Indices `0..K` are systematic source packets; `K..` are RaptorQ repair packets.
    pub fn packet_at(&self, index: u32) -> GeneratedPacket {
        let total_source = self.systematic_packets.len() as u32;
        let (packet, is_repair) = if index < total_source {
            (self.systematic_packets[index as usize].clone(), false)
        } else {
            let repair_seq = index - total_source;
            let block_encoders = self.encoder.get_block_encoders();
            let block_count = block_encoders.len().max(1);
            let sbn = (repair_seq as usize) % block_count;
            let repair_round = repair_seq / (block_count as u32);
            let k_block = self.source_block_counts[sbn];
            let repair_esi = k_block.saturating_add(repair_round);
            let mut repair = block_encoders[sbn].repair_packets(repair_esi, 1);
            (repair.remove(0), true)
        };

        let payload_id = packet.payload_id();
        let source_block = payload_id.source_block_number();
        let esi = payload_id.encoding_symbol_id();
        let serialized_packet = packet.serialize();
        let mut wire = Vec::with_capacity(WIRE_HEADER_LEN + serialized_packet.len());
        wire.extend_from_slice(&self.session_id.to_le_bytes());
        wire.extend_from_slice(&self.oti_bytes);
        wire.extend_from_slice(&serialized_packet);

        let mut qr_text = String::with_capacity(QR_FRAME_PREFIX.len() + (wire.len() * 3) / 2 + 2);
        qr_text.push_str(QR_FRAME_PREFIX);
        qr_text.push_str(&base45::encode(&wire));

        GeneratedPacket {
            index,
            session_id: self.session_id,
            source_block,
            esi,
            is_repair,
            qr_text,
            wire_len: wire.len(),
        }
    }

    /// Returns the next packet in the fountain stream and advances the internal counter.
    pub fn next_packet(&mut self) -> GeneratedPacket {
        let idx = self.next_index;
        self.next_index = self.next_index.wrapping_add(1);
        self.packet_at(idx)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestStatus {
    pub accepted: bool,
    pub duplicate: bool,
    pub session_changed: bool,
    pub session_id: u32,
    pub unique_packets: u32,
    pub duplicate_packets: u32,
    pub estimated_total: u32,
    pub progress: f64,
    pub complete: bool,
    pub is_repair: bool,
    /// Per-block state map: 0 = pending, 1 = systematic (raw), 2 = fountain (repaired).
    pub block_states: Vec<u8>,
}

pub struct FountainReceiver {
    session_id: Option<u32>,
    oti: Option<ObjectTransmissionInformation>,
    decoder: Option<Decoder>,
    seen_packets: HashSet<(u8, u32)>,
    duplicate_count: u32,
    estimated_total: u32,
    block_states: Vec<u8>,
    reconstructed: Option<Vec<u8>>,
    completed: bool,
}

impl Default for FountainReceiver {
    fn default() -> Self {
        Self::new()
    }
}

impl FountainReceiver {
    pub fn new() -> Self {
        Self {
            session_id: None,
            oti: None,
            decoder: None,
            seen_packets: HashSet::new(),
            duplicate_count: 0,
            estimated_total: 0,
            block_states: Vec::new(),
            reconstructed: None,
            completed: false,
        }
    }

    pub fn reset(&mut self) {
        self.session_id = None;
        self.oti = None;
        self.decoder = None;
        self.seen_packets.clear();
        self.duplicate_count = 0;
        self.estimated_total = 0;
        self.block_states.clear();
        self.reconstructed = None;
        self.completed = false;
    }

    pub fn block_states(&self) -> &[u8] {
        &self.block_states
    }

    pub fn is_complete(&self) -> bool {
        self.completed
    }

    pub fn take_reconstructed(&mut self) -> Option<Vec<u8>> {
        self.reconstructed.take()
    }

    pub fn reconstructed_ref(&self) -> Option<&[u8]> {
        self.reconstructed.as_deref()
    }

    fn build_status(
        &self,
        accepted: bool,
        duplicate: bool,
        session_changed: bool,
        session_id: u32,
        is_repair: bool,
    ) -> IngestStatus {
        let complete = self.completed;
        let unique_packets = self.seen_packets.len() as u32;
        let progress = if complete {
            1.0
        } else if self.estimated_total > 0 {
            (unique_packets as f64 / self.estimated_total as f64).min(0.99)
        } else {
            0.0
        };

        IngestStatus {
            accepted,
            duplicate,
            session_changed,
            session_id,
            unique_packets,
            duplicate_packets: self.duplicate_count,
            estimated_total: self.estimated_total,
            progress,
            complete,
            is_repair,
            block_states: self.block_states.clone(),
        }
    }

    /// Parses an `"AG1:..."` QR payload and feeds it into the RaptorQ decoder.
    pub fn ingest_qr_text(&mut self, qr_text: &str) -> Result<IngestStatus, String> {
        let trimmed = qr_text.trim();
        let encoded = trimmed
            .strip_prefix(QR_FRAME_PREFIX)
            .ok_or_else(|| "QR code does not have AG1: AirGap prefix".to_string())?;

        let wire = base45::decode(encoded)?;
        if wire.len() <= WIRE_HEADER_LEN + 4 {
            return Err("Wire packet too short".to_string());
        }

        let session_id = u32::from_le_bytes([wire[0], wire[1], wire[2], wire[3]]);
        let mut oti_bytes = [0u8; 12];
        oti_bytes.copy_from_slice(&wire[4..16]);
        let oti = ObjectTransmissionInformation::deserialize(&oti_bytes);
        let estimated_total = validate_oti(oti)?;

        let packet = EncodingPacket::deserialize(&wire[16..]);
        let payload_id = packet.payload_id();
        let sbn = payload_id.source_block_number();
        let esi = payload_id.encoding_symbol_id();

        if sbn >= oti.source_blocks() {
            return Err(format!(
                "Invalid packet source block number {sbn} (source_blocks={})",
                oti.source_blocks()
            ));
        }

        let expected_symbol_len = usize::from(oti.symbol_size());
        if packet.data().len() != expected_symbol_len {
            return Err(format!(
                "Invalid packet payload length {} (expected symbol_size={expected_symbol_len})",
                packet.data().len()
            ));
        }

        let mut session_changed = false;
        if self.session_id == Some(session_id) {
            if self.oti != Some(oti) {
                return Err("Mismatched OTI header for active session".to_string());
            }
        } else {
            self.reset();
            self.session_id = Some(session_id);
            self.oti = Some(oti);
            self.decoder = Some(Decoder::new(oti));
            self.estimated_total = estimated_total;
            self.block_states = vec![0u8; self.estimated_total as usize];
            session_changed = true;
        }

        let source_blocks = self
            .oti
            .map(|o| (o.source_blocks() as u32).max(1))
            .unwrap_or(1);
        let symbols_per_block = (self.estimated_total / source_blocks).max(1);
        let is_repair = if source_blocks == 1 {
            esi >= self.estimated_total
        } else {
            esi >= symbols_per_block
        };

        // If already complete for this session, return completed status without reprocessing.
        if self.completed {
            return Ok(self.build_status(false, true, session_changed, session_id, is_repair));
        }

        if !self.seen_packets.insert((sbn, esi)) {
            self.duplicate_count = self.duplicate_count.saturating_add(1);
            return Ok(self.build_status(false, true, session_changed, session_id, is_repair));
        }

        if !self.block_states.is_empty() {
            let total = self.block_states.len();
            if !is_repair {
                let linear_idx = if source_blocks == 1 {
                    esi as usize
                } else {
                    (sbn as usize)
                        .saturating_mul(symbols_per_block as usize)
                        .saturating_add(esi as usize)
                };
                if linear_idx < total {
                    let was_repaired = self.block_states[linear_idx] == 2;
                    self.block_states[linear_idx] = 1;
                    if was_repaired {
                        // Reassign repair credit to a remaining pending slot if available.
                        if let Some(slot) = self.block_states.iter_mut().find(|s| **s == 0) {
                            *slot = 2;
                        }
                    }
                }
            } else {
                // Mark a pending slot as fountain-repaired (2) to reflect live repair coverage.
                let start = (esi as usize) % total;
                for offset in 0..total {
                    let idx = (start + offset) % total;
                    if self.block_states[idx] == 0 {
                        self.block_states[idx] = 2;
                        break;
                    }
                }
            }
        }

        if let Some(decoder) = self.decoder.as_mut() {
            if let Some(result) = decoder.decode(packet) {
                self.reconstructed = Some(result);
                self.completed = true;
                // Any block not received systematically was repaired by RaptorQ fountain decoding.
                for state in &mut self.block_states {
                    if *state == 0 {
                        *state = 2;
                    }
                }
            }
        }

        Ok(self.build_status(true, false, session_changed, session_id, is_repair))
    }
}
