import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const wasmJsPath = path.join(repoRoot, 'wasm', 'pkg', 'airgap_wasm.js');
const wasmBinPath = path.join(repoRoot, 'wasm', 'pkg', 'airgap_wasm_bg.wasm');

if (!fs.existsSync(wasmJsPath) || !fs.existsSync(wasmBinPath)) {
  throw new Error(
    'Compiled WASM package not found at wasm/pkg/. Run `npm run build:wasm` before `npm run test:wasm`.',
  );
}

const wasmModule = await import(pathToFileURL(wasmJsPath).href);
const wasmBytes = fs.readFileSync(wasmBinPath);
wasmModule.initSync({ module: wasmBytes });

const { WasmTransmitter, WasmReceiver, WasmQrDecoder } = wasmModule;

function renderMatrixToLuma(modules, width, quietZone = 4, scale = 4) {
  const totalModules = width + quietZone * 2;
  const dim = totalModules * scale;
  const luma = new Uint8Array(dim * dim);
  luma.fill(255);

  for (let y = 0; y < width; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (modules[rowOff + x] === 1) {
        const py0 = (y + quietZone) * scale;
        const px0 = (x + quietZone) * scale;
        for (let dy = 0; dy < scale; dy++) {
          const dstRow = (py0 + dy) * dim + px0;
          for (let dx = 0; dx < scale; dx++) {
            luma[dstRow + dx] = 0;
          }
        }
      }
    }
  }

  return { dim, luma };
}

async function runTest() {
  console.log('Running WASM FFI Uint8Array & Direct Blob Regression Suite...');

  // Deterministic binary payload
  const payload = new Uint8Array(2048);
  let state = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    payload[i] = (state >>> 24) & 0xff;
  }

  const tx = new WasmTransmitter(payload, 'ffi-test.bin', 'application/octet-stream', 650, 'L');
  const rx = new WasmReceiver();
  const decoder = new WasmQrDecoder();

  try {
    // 1. Verify frame_at returns Uint8Array modules and omits qrText
    const frameAt0 = tx.frame_at(0);
    assert.ok(
      frameAt0.modules instanceof Uint8Array,
      `Expected frame_at(0).modules to be Uint8Array, got ${Object.prototype.toString.call(frameAt0.modules)}`,
    );
    assert.equal(Array.isArray(frameAt0.modules), false, 'frame_at(0).modules must not be a plain Array');
    assert.equal(frameAt0.modules.length, frameAt0.width * frameAt0.width, 'modules length must equal width^2');
    assert.equal('qrText' in frameAt0, false, 'QrFrame must not include unused qrText property');

    // 2. Verify next_frame returns Uint8Array modules and omits qrText, and complete full optical transfer
    let completed = false;
    for (let i = 0; i < 40 && !completed; i++) {
      const frame = tx.next_frame();
      assert.ok(
        frame.modules instanceof Uint8Array,
        `Expected next_frame().modules to be Uint8Array, got ${Object.prototype.toString.call(frame.modules)}`,
      );
      assert.equal(Array.isArray(frame.modules), false, 'next_frame().modules must not be a plain Array');
      assert.equal('qrText' in frame, false, 'next_frame() must not include unused qrText property');

      const { dim, luma } = renderMatrixToLuma(frame.modules, frame.width, 4, 4);
      const qrText = decoder.decode_luma(luma, dim, dim);
      assert.ok(qrText, `Expected WasmQrDecoder to decode rendered QR frame #${i}`);

      const status = rx.ingest_qr_text(qrText);
      completed = Boolean(status.complete);
    }

    assert.equal(completed, true, 'WasmReceiver must complete reconstruction from decoded QR frames');

    // 3. Verify take_reconstructed_file returns Uint8Array data and works directly with Blob
    const reconstructed = rx.take_reconstructed_file();
    assert.ok(
      reconstructed.data instanceof Uint8Array,
      `Expected reconstructed.data to be Uint8Array, got ${Object.prototype.toString.call(reconstructed.data)}`,
    );
    assert.equal(Array.isArray(reconstructed.data), false, 'reconstructed.data must not be a plain Array');
    assert.equal(reconstructed.verified, true, 'reconstructed file must pass SHA-256 verification');
    assert.equal(reconstructed.filename, 'ffi-test.bin');
    assert.equal(reconstructed.mimeType, 'application/octet-stream');
    assert.equal(reconstructed.originalSize, payload.length);
    assert.deepEqual(reconstructed.data, payload, 'reconstructed bytes must match input bit-for-bit');

    // 4. Verify direct Blob creation from reconstructed.data without conversion or slicing
    const blob = new Blob([reconstructed.data], { type: reconstructed.mimeType });
    assert.equal(blob.size, payload.length);
    const blobBytes = new Uint8Array(await blob.arrayBuffer());
    assert.deepEqual(blobBytes, payload, 'Blob created directly from Uint8Array must preserve exact bytes');

    console.log('PASS: WasmTransmitter (frame_at, next_frame), WasmReceiver (take_reconstructed_file), and direct Blob verified.');
  } finally {
    tx.free();
    rx.free();
    decoder.free();
  }
}

await runTest();
