/**
 * AirGap Protocol - OpticalScanner Direct RGBA Buffer Transfer Regression Suite
 *
 * Verifies:
 * 1. captureAndSendFrame transfers imgData.data.buffer directly (zero copy) and
 *    handles decode-result messages without a returned rgbaBuffer.
 * 2. decodeCanvas transfers imgData.data.buffer directly without copying.
 * 3. decodeImageFile transfers imgData.data.buffer directly without copying.
 * 4. Subview Uint8ClampedArray (non-zero byteOffset or smaller byteLength) falls
 *    back to slicing the exact active pixel byte range.
 */

import assert from 'node:assert/strict';
import { OpticalScanner, extractTransferableRgbaBuffer } from '../src/scanner.ts';

function createMockCanvas(getImageDataImpl) {
  const ctx = {
    drawImage() {},
    getImageData(x, y, w, h) {
      return getImageDataImpl(x, y, w, h);
    },
  };
  return {
    width: 0,
    height: 0,
    getContext(type) {
      return type === '2d' ? ctx : null;
    },
  };
}

function setupScannerTestEnv() {
  const postedMessages = [];
  const createdCanvases = [];
  let workerInstance = null;
  let nextImageDataFactory = (w, h) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
    return { width: w, height: h, data };
  };

  class MockWorker {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
      workerInstance = this;
    }
    postMessage(msg, transfer = []) {
      postedMessages.push({ msg, transfer });
    }
    terminate() {
      this.terminated = true;
    }
    emit(data) {
      if (this.onmessage) {
        this.onmessage({ data });
      }
    }
  }

  globalThis.Worker = MockWorker;
  globalThis.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = createMockCanvas((_x, _y, w, h) => nextImageDataFactory(w, h));
      createdCanvases.push(canvas);
      return canvas;
    },
  };

  const events = {
    decoded: [],
    backendChanges: [],
    metrics: [],
    errors: [],
  };

  const mockVideo = {
    readyState: 2,
    videoWidth: 1280,
    videoHeight: 720,
    srcObject: null,
    classList: {
      toggle() {},
    },
  };

  const scanner = new OpticalScanner(mockVideo, {
    onQrDecoded: (text, backend, durationMs) => {
      events.decoded.push({ text, backend, durationMs });
    },
    onBackendChange: (backend, nativeSupported) => {
      events.backendChanges.push({ backend, nativeSupported });
    },
    onScanMetrics: (scanFps, lastDecodeMs) => {
      events.metrics.push({ scanFps, lastDecodeMs });
    },
    onError: (message) => {
      events.errors.push(message);
    },
  });

  // Mark worker as ready
  workerInstance.emit({
    type: 'ready',
    nativeSupported: false,
    activeBackend: 'Rust/WASM (rqrr)',
  });

  return {
    scanner,
    worker: workerInstance,
    postedMessages,
    createdCanvases,
    events,
    setNextImageDataFactory(fn) {
      nextImageDataFactory = fn;
    },
  };
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - SCANNER DIRECT BUFFER SUITE');
  console.log('====================================================\n');

  let passed = 0;

  // Test 1: captureAndSendFrame transfers imgData.data.buffer directly (zero copy)
  {
    process.stdout.write('• Testing: captureAndSendFrame transfers imgData.data.buffer directly ... ');
    const env = setupScannerTestEnv();
    const allocatedBuffers = [];
    env.setNextImageDataFactory((w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      allocatedBuffers.push(data.buffer);
      return { width: w, height: h, data };
    });

    // Simulate active camera scanning state before triggering live frame 1
    env.scanner.scanning = true;
    env.scanner.captureAndSendFrame();
    const frame1Call = env.postedMessages.find((m) => m.msg.type === 'decode-frame');
    assert.ok(frame1Call, 'Expected decode-frame message to be posted');
    assert.equal(allocatedBuffers.length, 1);
    assert.strictEqual(
      frame1Call.msg.rgbaBuffer,
      allocatedBuffers[0],
      'captureAndSendFrame must transfer imgData.data.buffer directly without copying',
    );
    assert.deepEqual(
      frame1Call.transfer,
      [allocatedBuffers[0]],
      'Transfer list must contain the exact imgData.data.buffer',
    );

    // Emit decode-result WITHOUT rgbaBuffer (worker no longer returns it)
    env.worker.emit({
      type: 'decode-result',
      id: frame1Call.msg.id,
      text: 'AG1:TESTFRAME1',
      backend: 'Rust/WASM (rqrr)',
      durationMs: 4.2,
    });

    assert.equal(env.events.decoded.length, 1);
    assert.equal(env.events.decoded[0].text, 'AG1:TESTFRAME1');
    assert.equal(env.events.metrics.length, 1);

    // Trigger frame 2 and confirm it also transfers its fresh buffer directly
    env.scanner.captureAndSendFrame();
    const decodeFrameCalls = env.postedMessages.filter((m) => m.msg.type === 'decode-frame');
    assert.equal(decodeFrameCalls.length, 2);
    assert.equal(allocatedBuffers.length, 2);
    assert.strictEqual(
      decodeFrameCalls[1].msg.rgbaBuffer,
      allocatedBuffers[1],
      'Second live frame must also transfer imgData.data.buffer directly without copying',
    );
    assert.deepEqual(decodeFrameCalls[1].transfer, [allocatedBuffers[1]]);

    env.scanner.stopCamera();
    env.worker.terminate();
    console.log('✅ PASSED');
    passed++;
  }

  // Test 2: decodeCanvas transfers imgData.data.buffer directly without copying
  {
    process.stdout.write('• Testing: decodeCanvas transfers imgData.data.buffer directly ... ');
    const env = setupScannerTestEnv();
    const sourceData = new Uint8ClampedArray(16 * 16 * 4);
    sourceData[0] = 42;
    const sourceCanvas = createMockCanvas(() => ({
      width: 16,
      height: 16,
      data: sourceData,
    }));
    sourceCanvas.width = 16;
    sourceCanvas.height = 16;

    const decodePromise = env.scanner.decodeCanvas(sourceCanvas);
    const call = env.postedMessages.find((m) => m.msg.type === 'decode-frame');
    assert.ok(call, 'Expected decode-frame message from decodeCanvas');
    assert.strictEqual(
      call.msg.rgbaBuffer,
      sourceData.buffer,
      'decodeCanvas must transfer imgData.data.buffer directly without slicing',
    );
    assert.deepEqual(call.transfer, [sourceData.buffer]);
    assert.equal(call.msg.width, 16);
    assert.equal(call.msg.height, 16);

    env.worker.emit({
      type: 'decode-result',
      id: call.msg.id,
      text: 'AG1:CANVAS',
      backend: 'Rust/WASM (rqrr)',
      durationMs: 2.5,
    });

    const result = await decodePromise;
    assert.equal(result.text, 'AG1:CANVAS');
    assert.equal(result.backend, 'Rust/WASM (rqrr)');
    assert.equal(result.durationMs, 2.5);

    env.scanner.stopCamera();
    env.worker.terminate();
    console.log('✅ PASSED');
    passed++;
  }

  // Test 3: decodeImageFile transfers imgData.data.buffer directly without copying
  {
    process.stdout.write('• Testing: decodeImageFile transfers imgData.data.buffer directly ... ');
    const env = setupScannerTestEnv();
    let bitmapClosed = false;
    globalThis.createImageBitmap = async () => ({
      width: 32,
      height: 24,
      close() {
        bitmapClosed = true;
      },
    });

    let allocatedBuffer = null;
    env.setNextImageDataFactory((w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      allocatedBuffer = data.buffer;
      return { width: w, height: h, data };
    });

    const decodePromise = env.scanner.decodeImageFile({});
    // Allow microtask for createImageBitmap to resolve
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(bitmapClosed, true, 'ImageBitmap must be closed after drawImage');
    const call = env.postedMessages.find((m) => m.msg.type === 'decode-frame');
    assert.ok(call, 'Expected decode-frame message from decodeImageFile');
    assert.strictEqual(
      call.msg.rgbaBuffer,
      allocatedBuffer,
      'decodeImageFile must transfer imgData.data.buffer directly without slicing',
    );
    assert.deepEqual(call.transfer, [allocatedBuffer]);
    assert.equal(call.msg.width, 32);
    assert.equal(call.msg.height, 24);

    env.worker.emit({
      type: 'decode-result',
      id: call.msg.id,
      text: 'AG1:IMAGEFILE',
      backend: 'BarcodeDetector',
      durationMs: 1.8,
    });

    const result = await decodePromise;
    assert.equal(result.text, 'AG1:IMAGEFILE');
    assert.equal(result.backend, 'BarcodeDetector');

    env.scanner.stopCamera();
    env.worker.terminate();
    console.log('✅ PASSED');
    passed++;
  }

  // Test 4: Subview Uint8ClampedArray falls back to slicing exact active pixel byte range
  {
    process.stdout.write('• Testing: subview Uint8ClampedArray fallback slices exact pixel range ... ');
    // Case A: non-zero byteOffset and smaller byteLength
    const backing = new ArrayBuffer(128);
    const fullBytes = new Uint8Array(backing);
    for (let i = 0; i < fullBytes.length; i++) fullBytes[i] = i;

    const subviewOffset = 16;
    const pixelByteLength = 4 * 4 * 4; // 4x4 RGBA = 64 bytes
    const subview = new Uint8ClampedArray(backing, subviewOffset, pixelByteLength);

    const extracted = extractTransferableRgbaBuffer(subview);
    assert.notStrictEqual(extracted, backing, 'Subview must not transfer the oversized backing buffer');
    assert.equal(
      extracted.byteLength,
      pixelByteLength,
      'Fallback slice must produce exact pixel byte length',
    );
    const extractedBytes = new Uint8Array(extracted);
    for (let i = 0; i < pixelByteLength; i++) {
      assert.equal(extractedBytes[i], subviewOffset + i);
    }

    // Case B: zero byteOffset but smaller byteLength than backing buffer
    const prefixView = new Uint8ClampedArray(backing, 0, pixelByteLength);
    const extractedPrefix = extractTransferableRgbaBuffer(prefixView);
    assert.notStrictEqual(extractedPrefix, backing);
    assert.equal(extractedPrefix.byteLength, pixelByteLength);
    assert.equal(new Uint8Array(extractedPrefix)[0], 0);
    assert.equal(new Uint8Array(extractedPrefix)[pixelByteLength - 1], pixelByteLength - 1);

    // Case C: full buffer via decodeCanvas with a subview ImageData mock
    const env = setupScannerTestEnv();
    const subviewCanvas = createMockCanvas(() => ({
      width: 4,
      height: 4,
      data: subview,
    }));
    subviewCanvas.width = 4;
    subviewCanvas.height = 4;

    const decodePromise = env.scanner.decodeCanvas(subviewCanvas);
    const call = env.postedMessages.find((m) => m.msg.type === 'decode-frame');
    assert.ok(call);
    assert.notStrictEqual(call.msg.rgbaBuffer, backing);
    assert.equal(call.msg.rgbaBuffer.byteLength, pixelByteLength);
    assert.deepEqual(call.transfer, [call.msg.rgbaBuffer]);

    env.worker.emit({
      type: 'decode-result',
      id: call.msg.id,
      text: null,
      backend: 'Rust/WASM (rqrr)',
      durationMs: 1.0,
    });
    const res = await decodePromise;
    assert.equal(res.text, null);

    env.scanner.stopCamera();
    env.worker.terminate();
    console.log('✅ PASSED');
    passed++;
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, 0 Failed`);
  console.log('====================================================');
}

runTests().catch((err) => {
  console.error('❌ FAILED:', err);
  process.exit(1);
});
