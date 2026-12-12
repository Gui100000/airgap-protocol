# Agent & Local Verification Guide

## Core Principles

- **Zero External Runtime Dependencies**: Core JavaScript protocol, fountain code, and QR engine modules under `js/` and the standalone verification scripts under `tests/` must require zero external runtime dependencies.
- **Zero Network Calls**: Do not introduce network requests (`fetch()`, `XMLHttpRequest`, `WebSocket`, or telemetry).

## Local CI Verification Commands

Run the exact legacy JS verification commands executed by `.github/workflows/ci.yml`:

```bash
node tests/test-fountain.js
node tests/test-qr.js
```

Both commands require zero external dependencies and exit with a non-zero status code (`1`) on any assertion failure or runtime exception.

For changes touching the Rust/WASM core or Vite PWA frontend, also run the additional CI checks from `.github/workflows/ci.yml`:

```bash
cargo test --manifest-path wasm/Cargo.toml
npm install
npm run build
```
