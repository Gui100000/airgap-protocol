# AirGap Protocol Agent & Local Verification Guide

## Local CI Parity Verification Commands

Before pushing changes or opening a pull request, run the exact verification steps enforced by `.github/workflows/ci.yml`:

1. **Install pinned Node.js dependencies (Node.js 22.x):**
   ```bash
   npm ci
   ```

2. **Run Rust/WASM unit and integration tests with lockfile enforcement:**
   ```bash
   cargo test --manifest-path wasm/Cargo.toml --locked
   ```
   (Equivalent npm script: `npm run test:rust`)

3. **Build Rust/WASM, typecheck TypeScript, and build the offline Vite PWA:**
   ```bash
   npm run build
   ```
   Requires the `wasm32-unknown-unknown` Rust target (`rustup target add wasm32-unknown-unknown`).

4. **Run legacy JavaScript verification suites:**
   ```bash
   npm run test:legacy
   ```
   The standalone zero-dependency Fountain and QR suites (`node tests/test-fountain.js` and `node tests/test-qr.js`) exit with a non-zero status code (`1`) on any assertion failure or runtime exception.

## Lockfile Maintenance

- Both `package-lock.json` and `wasm/Cargo.lock` are tracked in Git and enforced in CI (`npm ci` and `cargo test --locked`).
- Whenever `package.json` dependencies change, regenerate and commit `package-lock.json` using Node.js 22.x (`npm install`).
- Whenever `wasm/Cargo.toml` dependencies change, update and commit `wasm/Cargo.lock`.

## Repository Invariants

- **100% Offline PWA**: Do not introduce external CDN scripts, fonts, telemetry, or runtime network requests. All assets and `.wasm` binaries must be precached by the Service Worker.
- **Bit-Exact Integrity**: Reconstructed payloads must pass SHA-256 verification before completion.
- **v3.0 vs Legacy v2.4**: Implement new features in the v3.0 Rust/WASM (`wasm/`) and Vite/TypeScript (`src/`) stack rather than legacy v2.4 files (`js/`, `css/`, `sw.js`, `manifest.json`).
