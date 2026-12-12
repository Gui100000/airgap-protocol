# AGENTS.md — AirGap Protocol Engineering & Verification Guide

This file documents the exact local setup, verification commands, and engineering guardrails for coding agents and contributors working on **AirGap Protocol**.

## 1. Enable Versioned Git Hooks (One-Time Setup)

Enable the repository's versioned pre-commit hook before making commits:

```bash
git config core.hooksPath .githooks
```

On every commit, `.githooks/pre-commit` automatically runs:
1. `node scripts/check-static.js`
2. `node tests/test-fountain.js`
3. `node tests/test-qr.js`

## 2. Exact Local Commands Matching CI (`.github/workflows/ci.yml`)

Run all of these commands locally before opening or updating a pull request:

```bash
# Static analysis, security, i18n parity, sw.js integrity, and Git hygiene (CI job: static-checks)
node scripts/check-static.js

# Legacy JS fountain code & QR matrix test suites (CI job: verify-legacy)
node tests/test-fountain.js
node tests/test-qr.js

# Rust/WASM unit & integration tests (CI job: verify-rust-wasm-pwa)
cargo test --manifest-path wasm/Cargo.toml

# Frontend dependencies, WASM build, TypeScript typecheck & offline PWA bundle (CI job: verify-rust-wasm-pwa)
npm install
npm run build
```

## 3. What `scripts/check-static.js` Enforces

`scripts/check-static.js` uses only built-in Node.js modules (`fs`, `path`, `vm`, `child_process`) with zero external dependencies and exits non-zero on any violation:

- **JavaScript syntax**: Runs `node --check` on every first-party `.js` file in the repository (excluding vendored `js/jsqr.js`).
- **Zero-network policy**: Rejects `fetch(`, `XMLHttpRequest`, and `WebSocket` in first-party `js/` modules (excluding `js/jsqr.js`) and permits only `fetch(event.request)` inside `sw.js`.
- **Content Security Policy**: Verifies `index.html` defines a `<meta http-equiv="Content-Security-Policy">` tag whose `connect-src` directive is strictly `'none'` or `'self'` (no external origins or wildcards).
- **Service Worker cache integrity**: Evaluates `ASSETS_TO_CACHE` in `sw.js` and verifies every listed path exists on disk.
- **Translation parity**: Loads `I18N_DICTIONARY` from `js/i18n.js`, enforces exact EN/IT key parity with non-empty strings, and verifies any `data-i18n*` keys in `index.html` exist in both locales.
- **Git hygiene**: Runs `git ls-files -i -c --exclude-standard` and fails if any `.gitignore`-matched file (such as `cert.pfx` or `key.key`) is tracked in the Git index.

## 4. Engineering Guardrails

- Keep `js/`, `tests/`, and `scripts/` free of external runtime dependencies.
- Never track private certificates or keys (`cert.pfx`, `key.key`, `cert.key`, `cert.pem`); `server.js` automatically falls back to HTTP when `cert.pfx` is absent.
- Do not weaken or skip failing checks or existing CI jobs.
