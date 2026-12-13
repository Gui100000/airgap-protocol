<p align="center">
  <img src="./public/assets/logo.jpg" alt="AirGap Protocol Logo" width="160" style="border-radius: 16px;">
</p>

# 📡 AirGap Protocol — Offline Air-Gapped QR File Transfer PWA

[![CI](https://github.com/Gui100000/airgap-protocol/actions/workflows/ci.yml/badge.svg)](https://github.com/Gui100000/airgap-protocol/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-39ff14?style=for-the-badge)](./LICENSE)
[![Zero-Network](https://img.shields.io/badge/Network-100%25_Offline_PWA-ff007f?style=for-the-badge)](#offline-pwa-architecture)
[![Rust/WASM](https://img.shields.io/badge/Core-Rust_WASM_RaptorQ-00f0ff?style=for-the-badge)](#architecture)

> **100% Offline, Client-Side Optical File Transfer Bridge.**  
> Transfer any file across physically air-gapped devices using animated QR fountain-code streams powered by a **Rust → WebAssembly (`raptorq`, `lz4_flex`, `sha2`, `qrcode`, `rqrr`)** core and a **Vite + TypeScript** Progressive Web App.

---

## ✨ Key Features

- **100% Offline PWA**: Web App Manifest + Workbox Service Worker (`vite-plugin-pwa`) precaches all HTML, CSS, JS, Web Worker bundles, icons, and `.wasm` binaries so both Transmitter and Receiver operate completely offline after the first load.
- **Transmitter Mode (TX)**:
  - Accepts any file via drag-and-drop, file picker, or clipboard paste (`Ctrl+V`).
  - Packages file metadata (`filename`, `mime_type`, `original_size`) + SHA-256 digest, applies smart LZ4 compression (`lz4_flex`, bypassed automatically for incompressible files), and encodes an unbounded **RaptorQ** (`raptorq`) fountain stream.
  - Renders crisp high-contrast black-on-white QR codes with a spec-compliant 4-module pure white quiet zone, adjustable FPS (1–30 FPS), payload density (500–900 B/frame), QR ECC level (`L`/`M`/`Q`), start/pause/step/reset controls, and Screen Wake Lock.
- **Receiver Mode (RX)**:
  - Uses targeted camera constraints (`1280×720`, `facingMode: "environment"`, and continuous autofocus `focusMode: "continuous"` when supported) with a central square crop and ping-pong reusable `ArrayBuffer` pixel buffers to minimize GC overhead.
  - **Dedicated Web Worker (`src/workers/qr-decode.worker.ts`)** keeps the UI thread smooth.
  - **Hybrid QR Decoding**: Prefers native `BarcodeDetector` (`qr_code`) where available and automatically falls back to the pure-Rust/WASM `rqrr` decoder for universal browser support, with live telemetry showing active backend, scan rate (FPS), unique packets, duplicates ignored, and reconstruction progress.
  - **Rateless Recovery**: Missing frames or joining mid-stream never require restarting; once sufficient packets arrive, the file is reconstructed bit-for-bit, decompressed, SHA-256 verified, and offered for one-click download preserving the original filename and MIME type.

---

## 🏛️ Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                        TRANSMITTER (TX) — Rust/WASM                          │
├──────────────────────────────────────────────────────────────────────────────┤
│  Any File ──► Framing (AGP1 + JSON metadata + SHA-256)                       │
│           ──► Smart LZ4 Compression (lz4_flex)                               │
│           ──► RaptorQ Fountain Encoder (raptorq: systematic + repair)        │
│           ──► Self-describing Wire Packet (SessionID + 12B OTI + Symbol)     │
│           ──► Base45 Alphanumeric ("AG1:...") ──► QR Matrix (qrcode)         │
│           ──► High-Contrast Canvas (4-module quiet zone, adjustable FPS)     │
└──────────────────────────────────────────────────────────────────────────────┘
                                   │
                            Optical Channel
                       (Screen ──► Rear Camera)
                                   ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                 RECEIVER (RX) — Dedicated Web Worker + WASM                  │
├──────────────────────────────────────────────────────────────────────────────┤
│  Camera (720p, environment, continuous AF) ──► Central Crop + Reusable Buf   │
│           ──► Web Worker: BarcodeDetector (native) ──► fallback: WASM rqrr   │
│           ──► Base45 Decode & Session/Duplicate Filtering                    │
│           ──► RaptorQ Fountain Decoder (raptorq)                             │
│           ──► LZ4 Decompress ──► SHA-256 Bit-Exact Verification              │
│           ──► 1-Click Download (original filename & MIME type)               │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Why Base45 (`AG1:`) Framing?
Native `BarcodeDetector.detect()` decodes QR payloads into UTF-8 JavaScript strings (`rawValue`), which corrupts arbitrary raw binary bytes (`0x80–0xFF`). Encoding each RaptorQ wire packet with RFC 9285 **Base45** uses the exact 45-character QR Alphanumeric alphabet (`0-9A-Z $%*+-./:`), adding only ~3.1% overhead while guaranteeing 100% bit-exact interoperability across both native `BarcodeDetector` and Rust/WASM `rqrr`.

### Project Layout

```text
airgap-protocol/
├── wasm/                       # Rust -> WebAssembly core crate (airgap-wasm)
│   ├── Cargo.toml
│   ├── src/
│   │   ├── lib.rs              # wasm-bindgen exports (WasmTransmitter, WasmReceiver, WasmQrDecoder)
│   │   ├── framing.rs          # AGP1 container, metadata, smart LZ4, SHA-256 verification
│   │   ├── fountain.rs         # RaptorQ fountain encoder/decoder & wire framing
│   │   ├── base45.rs           # RFC 9285 Base45 QR Alphanumeric codec
│   │   └── qr.rs               # Pure-Rust QR encoder (qrcode) & reusable rqrr decoder
│   └── tests/
│       └── integration_tests.rs
├── src/                        # Vite + TypeScript frontend
│   ├── main.ts                 # App bootstrap, tab switching, PWA SW registration
│   ├── transmitter.ts          # TX mode controller & quiet-zone canvas renderer
│   ├── receiver.ts             # RX mode controller, telemetry & SHA-256 verified download
│   ├── scanner.ts              # 720p camera, continuous AF, central crop, reusable buffers
│   ├── wasm-bridge.ts          # Lazy singleton WASM loader
│   ├── types.ts                # Shared TypeScript interfaces
│   ├── styles.css              # High-contrast responsive HUD styles
│   └── workers/
│       └── qr-decode.worker.ts # Dedicated hybrid BarcodeDetector / WASM rqrr worker
├── public/assets/              # Static icons & logo precached by PWA
├── index.html                  # Vite entry point (strict same-origin CSP)
├── vite.config.ts              # Vite + vite-plugin-pwa (Workbox precaching incl. .wasm)
├── tsconfig.json               # Strict TypeScript configuration
├── package.json                # Build, dev, typecheck, and test scripts
├── js/ & tests/                # Legacy pure-JS reference implementation & test suites
└── server.js                   # Optional local HTTP/HTTPS static server (serves dist/)
```

---

## 🛠️ Prerequisites

- **Rust** (stable toolchain) + WebAssembly target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```
- **Node.js** `>= 20.x` and **npm** (`wasm-pack` is installed as a devDependency via `npm install`)

---

## 🚀 Local Build, Development & Testing

```bash
# 1. Install frontend & tooling dependencies
npm install

# 2. Run all test suites (Rust integration tests + legacy JS verification tests)
npm test

# 3. Compile Rust -> WebAssembly (outputs to wasm/pkg/)
npm run build:wasm

# 4. Run Vite development server
npm run dev

# 5. Full production build (WASM + TypeScript typecheck + Vite PWA bundle in dist/)
npm run build

# 6. Preview the production offline PWA locally
npm run preview
```

### Offline PWA Verification
After running `npm run build && npm run preview`:
1. Open the app once in Chrome/Edge/Safari/Firefox so the Workbox Service Worker installs and precaches `index.html`, JS/CSS bundles, `qr-decode.worker-*.js`, `airgap_wasm_bg-*.wasm`, `manifest.webmanifest`, and icons.
2. Disable all network connectivity (or toggle **Offline** in DevTools → Network).
3. Reload the page — both Transmitter and Receiver modes continue to load and operate 100% offline.

---

## ⚖️ License

Distributed under the **MIT License**. See [`LICENSE`](./LICENSE) for details.
