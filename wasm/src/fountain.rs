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

use crate::base45;

pub const QR_FRAME_PREFIX: &str = "AG1:";
const WIRE_HEADER_LEN: usize = 4 + 12;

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

#[derive(Debug, Clone)]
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
    }

    pub fn block_states(&self) -> &[u8] {
        &self.block_states
    }

    pub fn is_complete(&self) -> bool {
        self.reconstructed.is_some()
    }

    pub fn take_reconstructed(&mut self) -> Option<Vec<u8>> {
        self.reconstructed.take()
    }

    pub fn reconstructed_ref(&self) -> Option<&[u8]> {
        self.reconstructed.as_deref()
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
        if oti.transfer_length() == 0 || oti.symbol_size() == 0 {
            return Err("Invalid OTI header (zero length or symbol size)".to_string());
        }

        let packet = EncodingPacket::deserialize(&wire[16..]);
        let payload_id = packet.payload_id();
        let sbn = payload_id.source_block_number();
        let esi = payload_id.encoding_symbol_id();

        let mut session_changed = false;
        if self.session_id != Some(session_id) {
            self.reset();
            self.session_id = Some(session_id);
            self.oti = Some(oti);
            self.decoder = Some(Decoder::new(oti));
            let sym = oti.symbol_size() as u64;
            self.estimated_total = ((oti.transfer_length() + sym - 1) / sym).max(1) as u32;
            self.block_states = vec![0u8; self.estimated_total as usize];
            session_changed = true;
        }

        let block_count = oti.source_blocks().max(1) as usize;
        let k_per_block = (self.estimated_total as usize + block_count - 1) / block_count;
        let is_repair = (esi as usize) >= k_per_block;

        // If already complete for this session, return completed status without reprocessing.
        if self.reconstructed.is_some() {
            return Ok(IngestStatus {
                accepted: false,
                duplicate: true,
                session_changed,
                session_id,
                unique_packets: self.seen_packets.len() as u32,
                duplicate_packets: self.duplicate_count,
                estimated_total: self.estimated_total,
                progress: 1.0,
                complete: true,
                is_repair,
                block_states: self.block_states.clone(),
            });
        }

        if !self.seen_packets.insert((sbn, esi)) {
            self.duplicate_count = self.duplicate_count.saturating_add(1);
            let unique = self.seen_packets.len() as u32;
            let progress = if self.estimated_total > 0 {
                (unique as f64 / self.estimated_total as f64).min(0.99)
            } else {
                0.0
            };
            return Ok(IngestStatus {
                accepted: false,
                duplicate: true,
                session_changed,
                session_id,
                unique_packets: unique,
                duplicate_packets: self.duplicate_count,
                estimated_total: self.estimated_total,
                progress,
                complete: false,
                is_repair,
                block_states: self.block_states.clone(),
            });
        }

        if !self.block_states.is_empty() {
            let total = self.block_states.len();
            if !is_repair {
                let block_idx = (sbn as usize)
                    .saturating_mul(k_per_block)
                    .saturating_add(esi as usize);
                if block_idx < total {
                    let was_repaired = self.block_states[block_idx] == 2;
                    self.block_states[block_idx] = 1;
                    if was_repaired {
                        // Reassign repair credit to a remaining pending slot if available.
                        if let Some(slot) = self.block_states.iter_mut().find(|s| **s == 0) {
                            *slot = 2;
                        }
                    }
                }
            } else {
                // Mark a pending slot as fountain-repaired (2) to reflect repair coverage.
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
                // Any block not received systematically was recovered via fountain repair.
                for state in &mut self.block_states {
                    if *state == 0 {
                        *state = 2;
                    }
                }
            }
        }

        let complete = self.reconstructed.is_some();
        let unique = self.seen_packets.len() as u32;
        let progress = if complete {
            1.0
        } else if self.estimated_total > 0 {
            (unique as f64 / self.estimated_total as f64).min(0.99)
        } else {
            0.0
        };

        Ok(IngestStatus {
            accepted: true,
            duplicate: false,
            session_changed,
            session_id,
            unique_packets: unique,
            duplicate_packets: self.duplicate_count,
            estimated_total: self.estimated_total,
            progress,
            complete,
            is_repair,
            block_states: self.block_states.clone(),
        })
    }
}
