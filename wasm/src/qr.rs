//! Pure-Rust QR code matrix encoding (`qrcode`) and grayscale decoding (`rqrr`).
//!
//! `QrDecoder` owns a reusable grayscale luminance buffer in WASM linear memory
//! so repeated camera frames avoid per-frame heap allocations.

use qrcode::{Color, EcLevel, QrCode};

pub struct QrMatrix {
    pub width: u32,
    /// Row-major module array: `1` = dark module, `0` = light module.
    pub modules: Vec<u8>,
}

/// Parses an error-correction level string (`"L"`, `"M"`, `"Q"`, `"H"`).
pub fn parse_ec_level(level: &str) -> EcLevel {
    match level.trim().to_ascii_uppercase().as_str() {
        "M" => EcLevel::M,
        "Q" => EcLevel::Q,
        "H" => EcLevel::H,
        _ => EcLevel::L,
    }
}

/// Encodes `text` into a QR code module matrix.
pub fn encode_qr_matrix(text: &str, ec_level: EcLevel) -> Result<QrMatrix, String> {
    let code = QrCode::with_error_correction_level(text.as_bytes(), ec_level)
        .map_err(|e| format!("QR encoding failed: {e}"))?;
    let width = code.width() as u32;
    let colors = code.to_colors();
    let mut modules = Vec::with_capacity(colors.len());
    for c in colors {
        modules.push(match c {
            Color::Dark => 1,
            Color::Light => 0,
        });
    }
    Ok(QrMatrix { width, modules })
}

/// Renders a QR matrix into a grayscale (`u8`) image with `quiet_zone` modules
/// and `scale` pixels per module. Useful for testing and headless verification.
pub fn render_matrix_to_luma(matrix: &QrMatrix, quiet_zone: u32, scale: u32) -> (u32, Vec<u8>) {
    let scale = scale.max(1);
    let total_modules = matrix.width + 2 * quiet_zone;
    let img_dim = total_modules * scale;
    let mut luma = vec![255u8; (img_dim * img_dim) as usize];

    for my in 0..matrix.width {
        for mx in 0..matrix.width {
            if matrix.modules[(my * matrix.width + mx) as usize] == 1 {
                let start_x = (mx + quiet_zone) * scale;
                let start_y = (my + quiet_zone) * scale;
                for dy in 0..scale {
                    let row_offset = ((start_y + dy) * img_dim + start_x) as usize;
                    for dx in 0..scale {
                        luma[row_offset + dx as usize] = 0;
                    }
                }
            }
        }
    }

    (img_dim, luma)
}

/// Reusable pure-Rust QR decoder backed by `rqrr`.
pub struct QrFrameDecoder {
    luma_buf: Vec<u8>,
}

impl Default for QrFrameDecoder {
    fn default() -> Self {
        Self::new()
    }
}

impl QrFrameDecoder {
    pub fn new() -> Self {
        Self {
            luma_buf: Vec::new(),
        }
    }

    /// Decodes a QR code from an RGBA pixel buffer (4 bytes/pixel) by converting
    /// into the internal reusable grayscale buffer. When `try_inverted` is `true`,
    /// retries inverted polarity on miss for light-on-dark screens/reflections.
    pub fn decode_rgba(
        &mut self,
        rgba: &[u8],
        width: u32,
        height: u32,
        try_inverted: bool,
    ) -> Option<String> {
        let pixel_count = (width as usize).checked_mul(height as usize)?;
        if rgba.len() < pixel_count * 4 {
            return None;
        }

        if self.luma_buf.len() != pixel_count {
            self.luma_buf.resize(pixel_count, 0);
        }

        // Fast integer luminance approximation: (77*R + 150*G + 29*B) >> 8
        for (i, dst) in self.luma_buf.iter_mut().enumerate() {
            let base = i * 4;
            let r = rgba[base] as u32;
            let g = rgba[base + 1] as u32;
            let b = rgba[base + 2] as u32;
            *dst = ((77 * r + 150 * g + 29 * b) >> 8) as u8;
        }

        if let Some(text) = decode_luma_slice(&self.luma_buf, width as usize, height as usize) {
            return Some(text);
        }

        if !try_inverted {
            return None;
        }

        // Fallback: invert luma in-place for light-on-dark screens/reflections.
        for px in &mut self.luma_buf {
            *px = 255 - *px;
        }
        decode_luma_slice(&self.luma_buf, width as usize, height as usize)
    }

    /// Decodes a QR code directly from a grayscale luminance buffer (`width * height` bytes).
    pub fn decode_luma(&self, luma: &[u8], width: u32, height: u32) -> Option<String> {
        let pixel_count = (width as usize).checked_mul(height as usize)?;
        if luma.len() < pixel_count {
            return None;
        }
        decode_luma_slice(&luma[..pixel_count], width as usize, height as usize)
    }
}

fn decode_luma_slice(luma: &[u8], width: usize, height: usize) -> Option<String> {
    let mut img = rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| {
        luma[y * width + x]
    });
    let grids = img.detect_grids();
    for grid in grids {
        if let Ok((_meta, content)) = grid.decode() {
            if !content.is_empty() {
                return Some(content);
            }
        }
    }
    None
}
