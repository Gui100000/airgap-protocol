# 🤝 Contributing to AirGap Protocol

Thank you for your interest in contributing to **AirGap Protocol**!

## Core Engineering Principles
1. **Zero External Runtime Dependencies**: All cryptographic hashing, fountain sampling, QR matrix rasterization, and image optimization MUST remain 100% self-contained in pure vanilla JavaScript/WebAssembly without third-party node_modules or CDN scripts.
2. **Zero Network Calls**: No feature may introduce `fetch()`, `XMLHttpRequest`, `WebSocket`, or cloud telemetry.
3. **Mathematical Rigor**: All modifications to the Soliton degree distribution or $\text{GF}(2)$ Gaussian solver must maintain 100% pass rate in `tests/test-fountain.js`.

## Development Workflow
```bash
# 1. Clone your fork
git clone https://github.com/<your-username>/airgap-protocol.git
cd airgap-protocol

# 2. Enable versioned Git hooks (runs static checks + legacy tests on every commit)
git config core.hooksPath .githooks

# 3. Run zero-dependency static analysis, security, i18n, and hygiene checks (matches CI static-checks)
node scripts/check-static.js

# 4. Run legacy JS verification test suites (matches CI verify-legacy)
node tests/test-fountain.js
node tests/test-qr.js

# 5. Run Rust/WASM tests and full PWA build (matches CI verify-rust-wasm-pwa)
cargo test --manifest-path wasm/Cargo.toml
npm install
npm run build

# 6. Test optical camera scanning locally (falls back to HTTP when cert.pfx is absent)
node server.js
```

## Pull Request Guidelines
- Enable `.githooks/pre-commit` via `git config core.hooksPath .githooks` before committing.
- Ensure `node scripts/check-static.js`, `node tests/test-fountain.js`, `node tests/test-qr.js`, `cargo test --manifest-path wasm/Cargo.toml`, and `npm run build` all pass locally.
- Follow existing modular architecture in `js/` and `src/`.
- Ensure new features are accompanied by corresponding tests.
- Update `I18N_DICTIONARY` in `js/i18n.js` with both English and Italian translations (exact key parity is enforced by `scripts/check-static.js`).
- Never commit ignored files or private keys (`cert.pfx`, `key.key`).

