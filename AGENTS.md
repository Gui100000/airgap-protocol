# AGENTS.md — AirGap Protocol Engineering & Verification Guide

This file documents the exact local setup, verification commands, lockfile maintenance rules, and engineering guardrails for coding agents and contributors working on **AirGap Protocol**.

## 1. Enable Versioned Git Hooks (One-Time Setup)

Enable the repository's versioned pre-commit hook before making commits:

```bash
git config core.hooksPath .githooks
```

On every commit, `.githooks/pre-commit` automatically runs:
1. `node scripts/check-static.js`
2. `node tests/test-fountain.js`
3. `node tests/test-qr.js`

## 2. Local CI Parity Verification Commands (`.github/workflows/ci.yml`)

Before pushing changes or opening a pull request, run the exact verification steps enforced by `.github/workflows/ci.yml`:

1. **Run zero-dependency static analysis, security, and Git hygiene checks (CI job: `static-checks`):**
   ```bash
   node scripts/check-static.js
   ```

2. **Install pinned Node.js dependencies (Node.js 22.x):**
   ```bash
   npm ci
   ```

3. **Run Rust/WASM unit and integration tests with lockfile enforcement (CI job: `verify-rust-wasm-pwa`):**
   ```bash
   cargo test --manifest-path wasm/Cargo.toml --locked
   ```
   (Equivalent npm script: `npm run test:rust`)

4. **Build Rust/WASM, typecheck TypeScript, and build the offline Vite PWA (CI job: `verify-rust-wasm-pwa`):**
   ```bash
   npm run build
   ```
   Requires the `wasm32-unknown-unknown` Rust target (`rustup target add wasm32-unknown-unknown`).

5. **Run legacy JavaScript verification suites (CI job: `verify-legacy`):**
   ```bash
   node tests/test-fountain.js
   node tests/test-qr.js
   ```
   (Full local legacy + telemetry script: `npm run test:legacy`)
   The standalone zero-dependency Fountain and QR suites (`node tests/test-fountain.js` and `node tests/test-qr.js`) exit with a non-zero status code (`1`) on any assertion failure or runtime exception.

## 3. What `scripts/check-static.js` Enforces

`scripts/check-static.js` uses only built-in Node.js modules (`fs`, `path`, `vm`, `child_process`) with zero external dependencies and exits non-zero on any violation:

- **JavaScript syntax**: Runs `node --check` on every first-party `.js` and `.mjs` file in the repository.
- **Zero-network policy**: Rejects `fetch(`, `XMLHttpRequest`, and `WebSocket` in first-party `src/` and `js/` runtime modules (and permits only `fetch(event.request)` if legacy `sw.js` is present).
- **Content Security Policy**: Verifies `index.html` defines a `<meta http-equiv="Content-Security-Policy">` tag whose `connect-src` directive is strictly `'none'` or `'self'` (no external origins or wildcards).
- **PWA / Service Worker cache integrity**: Verifies every asset listed in `vite.config.ts` `includeAssets` exists under `public/` (or validates `ASSETS_TO_CACHE` if legacy `sw.js` is present).
- **i18n integrity**: Enforces exact EN/IT key parity in `src/i18n.ts` (or legacy `js/i18n.js`) and validates every `data-i18n*` attribute in `index.html` exists in both locales.
- **Git hygiene**: Runs `git ls-files -i -c --exclude-standard` and fails if any `.gitignore`-matched file (such as `cert.pfx` or `key.key`) is tracked in the Git index.

## 4. Lockfile Maintenance

- Both `package-lock.json` and `wasm/Cargo.lock` are tracked in Git and enforced in CI (`npm ci` and `cargo test --locked`).
- Whenever `package.json` dependencies change, regenerate and commit `package-lock.json` using Node.js 22.x (`npm install`).
- Whenever `wasm/Cargo.toml` dependencies change, update and commit `wasm/Cargo.lock`.

## 5. Repository Invariants & Engineering Guardrails

- **100% Offline PWA**: Do not introduce external CDN scripts, fonts, telemetry, or runtime network requests. All assets and `.wasm` binaries must be precached by the Service Worker.
- **Bit-Exact Integrity**: Reconstructed payloads must pass SHA-256 verification before completion.
- **v3.0 vs Legacy v2.4**: Implement new features in the v3.0 Rust/WASM (`wasm/`) and Vite/TypeScript (`src/`) stack rather than legacy v2.4 files (`js/`).
- **Zero-dependency scripts**: Keep `js/`, `tests/`, and `scripts/` free of external runtime dependencies.
- **Private key hygiene**: Never track private certificates or keys (`cert.pfx`, `key.key`, `cert.key`, `cert.pem`); `server.js` automatically falls back to HTTP when `cert.pfx` is absent.
- **No weakened checks**: Do not weaken or skip failing checks or existing CI jobs.
