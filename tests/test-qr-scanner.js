/**
 * AirGap Protocol - QRScanner Regression Test Suite
 * Verifies BarcodeDetector direct video scanning, early return on empty frames,
 * inverted scanning, fallback behavior on errors/missing BarcodeDetector,
 * scanImageFile, and jsQR stub behavior.
 */

'use strict';

const assert = require('assert');
const path = require('path');

const jsqrPath = path.resolve(__dirname, '../js/jsqr.js');
const scannerPath = path.resolve(__dirname, '../js/qr-scanner.js');

function loadModules() {
  delete require.cache[jsqrPath];
  delete require.cache[scannerPath];
  require(jsqrPath);
  require(scannerPath);
}

function createMockCanvas(width = 4, height = 2, initialPixels = null) {
  const pixelCount = width * height * 4;
  const backingPixels = initialPixels
    ? new Uint8ClampedArray(initialPixels)
    : new Uint8ClampedArray(pixelCount).fill(200);

  const stats = {
    drawImageCalls: 0,
    drawImageSources: [],
    getImageDataCalls: 0,
    putImageDataCalls: 0,
    lastPutData: null
  };

  const ctx = {
    drawImage(source, x, y, w, h) {
      stats.drawImageCalls++;
      stats.drawImageSources.push(source);
    },
    getImageData(x, y, w, h) {
      stats.getImageDataCalls++;
      return {
        data: new Uint8ClampedArray(backingPixels),
        width: w,
        height: h
      };
    },
    putImageData(imgData, x, y) {
      stats.putImageDataCalls++;
      backingPixels.set(imgData.data);
      stats.lastPutData = new Uint8ClampedArray(imgData.data);
    }
  };

  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return ctx;
    }
  };

  return { canvas, stats, backingPixels };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  const origBarcodeDetector = global.BarcodeDetector;
  const origJsQR = global.jsQR;
  const origCreateImageBitmap = global.createImageBitmap;
  try {
    await fn();
    console.log('✅ PASSED');
    passed++;
  } catch (err) {
    console.log(`❌ FAILED: ${err.message}`);
    failed++;
  } finally {
    if (origBarcodeDetector === undefined) delete global.BarcodeDetector;
    else global.BarcodeDetector = origBarcodeDetector;

    if (origJsQR === undefined) delete global.jsQR;
    else global.jsQR = origJsQR;

    if (origCreateImageBitmap === undefined) delete global.createImageBitmap;
    else global.createImageBitmap = origCreateImageBitmap;
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - QR SCANNER REGRESSION SUITE');
  console.log('====================================================\n');

  await test('Empty non-inverted frame skips drawImage, getImageData, and jsQR', async () => {
    const detectSources = [];
    global.BarcodeDetector = class {
      async detect(source) {
        detectSources.push(source);
        return [];
      }
    };
    loadModules();

    let jsQRCalls = 0;
    global.jsQR = () => {
      jsQRCalls++;
      return null;
    };

    const video = { videoWidth: 1280, videoHeight: 720 };
    const { canvas, stats } = createMockCanvas(1280, 720);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(pkt));

    await scanner._processCurrentVideoFrame();

    assert.strictEqual(detectSources.length, 1);
    assert.strictEqual(detectSources[0], video, 'BarcodeDetector must receive video directly');
    assert.strictEqual(stats.drawImageCalls, 0, 'drawImage must not be called');
    assert.strictEqual(stats.getImageDataCalls, 0, 'getImageData must not be called');
    assert.strictEqual(stats.putImageDataCalls, 0, 'putImageData must not be called');
    assert.strictEqual(jsQRCalls, 0, 'jsQR must not be called on empty BarcodeDetector frames');
    assert.strictEqual(packets.length, 0);
  });

  await test('Zero-dimension video frame returns immediately', async () => {
    let detectCalls = 0;
    global.BarcodeDetector = class {
      async detect() {
        detectCalls++;
        return [];
      }
    };
    loadModules();

    const video = { videoWidth: 0, videoHeight: 0 };
    const { canvas, stats } = createMockCanvas();
    const scanner = new global.QRScanner(video, canvas, () => {});

    await scanner._processCurrentVideoFrame();

    assert.strictEqual(detectCalls, 0);
    assert.strictEqual(stats.drawImageCalls, 0);
    assert.strictEqual(stats.getImageDataCalls, 0);
  });

  await test('Valid QR detection via BarcodeDetector dispatches rawValue and rawBytes without canvas work', async () => {
    const responses = [
      [{ rawValue: 'AB' }],
      [{ rawBytes: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) }]
    ];
    let callIdx = 0;
    const detectSources = [];
    global.BarcodeDetector = class {
      async detect(source) {
        detectSources.push(source);
        return responses[callIdx++];
      }
    };
    loadModules();

    let jsQRCalls = 0;
    global.jsQR = () => {
      jsQRCalls++;
      return null;
    };

    const video = { videoWidth: 640, videoHeight: 480 };
    const { canvas, stats } = createMockCanvas(640, 480);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(Array.from(pkt)));

    await scanner._processCurrentVideoFrame();
    await scanner._processCurrentVideoFrame();

    assert.strictEqual(detectSources[0], video);
    assert.strictEqual(detectSources[1], video);
    assert.strictEqual(stats.drawImageCalls, 0);
    assert.strictEqual(stats.getImageDataCalls, 0);
    assert.strictEqual(jsQRCalls, 0);
    assert.deepStrictEqual(packets, [
      [65, 66],
      [0xde, 0xad, 0xbe, 0xef]
    ]);
  });

  await test('isInverted mode draws to canvas, inverts pixels, passes canvas to BarcodeDetector, and skips jsQR', async () => {
    const detectSources = [];
    global.BarcodeDetector = class {
      async detect(source) {
        detectSources.push(source);
        return [];
      }
    };
    loadModules();

    let jsQRCalls = 0;
    global.jsQR = () => {
      jsQRCalls++;
      return null;
    };

    // 1x1 pixel: R=10, G=20, B=30, A=255 -> inverted: 245, 235, 225, 255
    const video = { videoWidth: 1, videoHeight: 1 };
    const { canvas, stats } = createMockCanvas(1, 1, [10, 20, 30, 255]);
    const scanner = new global.QRScanner(video, canvas, () => {});
    scanner.setInvertScanning(true);

    await scanner._processCurrentVideoFrame();

    assert.strictEqual(detectSources.length, 1);
    assert.strictEqual(detectSources[0], canvas, 'Inverted mode must pass canvas to BarcodeDetector');
    assert.strictEqual(stats.drawImageCalls, 1);
    assert.strictEqual(stats.getImageDataCalls, 1);
    assert.strictEqual(stats.putImageDataCalls, 1);
    assert.deepStrictEqual(Array.from(stats.lastPutData), [245, 235, 225, 255]);
    assert.strictEqual(jsQRCalls, 0, 'jsQR must not run when BarcodeDetector succeeds');
  });

  await test('BarcodeDetector error in non-inverted mode lazily draws canvas and runs FallbackQRDecoder', async () => {
    global.BarcodeDetector = class {
      async detect() {
        throw new Error('HTMLVideoElement not supported');
      }
    };
    loadModules();

    let jsQRCalls = 0;
    global.jsQR = (data, w, h) => {
      jsQRCalls++;
      assert.strictEqual(w, 2);
      assert.strictEqual(h, 2);
      return { binaryData: [1, 2, 3] };
    };

    const video = { videoWidth: 2, videoHeight: 2 };
    const { canvas, stats } = createMockCanvas(2, 2);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(Array.from(pkt)));

    await scanner._processCurrentVideoFrame();

    assert.strictEqual(stats.drawImageCalls, 1, 'Fallback must draw video to canvas lazily');
    assert.strictEqual(stats.drawImageSources[0], video);
    assert.strictEqual(stats.getImageDataCalls, 1);
    assert.strictEqual(jsQRCalls, 1);
    assert.deepStrictEqual(packets, [[1, 2, 3]]);
  });

  await test('BarcodeDetector error in isInverted mode reuses inverted ImageData without double-inverting', async () => {
    global.BarcodeDetector = class {
      async detect() {
        throw new Error('detect failed');
      }
    };
    loadModules();

    let seenPixels = null;
    global.jsQR = (data) => {
      seenPixels = Array.from(data);
      return { data: 'OK' };
    };

    const video = { videoWidth: 1, videoHeight: 1 };
    const { canvas, stats } = createMockCanvas(1, 1, [10, 20, 30, 255]);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(Array.from(pkt)));
    scanner.setInvertScanning(true);

    await scanner._processCurrentVideoFrame();

    assert.strictEqual(stats.drawImageCalls, 1, 'Must not redraw canvas on fallback');
    assert.strictEqual(stats.getImageDataCalls, 1, 'Must reuse inverted ImageData instead of second readback');
    assert.strictEqual(stats.putImageDataCalls, 1);
    assert.deepStrictEqual(seenPixels, [245, 235, 225, 255], 'Pixels must be inverted exactly once');
    assert.deepStrictEqual(packets, [[79, 75]]);
  });

  await test('Missing BarcodeDetector uses lazy canvas draw and FallbackQRDecoder (normal and inverted)', async () => {
    delete global.BarcodeDetector;
    loadModules();

    const seenFrames = [];
    global.jsQR = (data) => {
      seenFrames.push(Array.from(data));
      return { binaryData: [42] };
    };

    const video = { videoWidth: 1, videoHeight: 1 };
    const { canvas, stats } = createMockCanvas(1, 1, [100, 150, 200, 255]);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(Array.from(pkt)));

    // Normal mode
    await scanner._processCurrentVideoFrame();
    assert.strictEqual(stats.drawImageCalls, 1);
    assert.strictEqual(stats.getImageDataCalls, 1);
    assert.deepStrictEqual(seenFrames[0], [100, 150, 200, 255]);

    // Inverted mode
    scanner.setInvertScanning(true);
    await scanner._processCurrentVideoFrame();
    assert.strictEqual(stats.drawImageCalls, 2);
    assert.strictEqual(stats.getImageDataCalls, 2);
    assert.deepStrictEqual(seenFrames[1], [155, 105, 55, 255]);
    assert.deepStrictEqual(packets, [[42], [42]]);
  });

  await test('scanImageFile preserves BarcodeDetector and FallbackQRDecoder behavior', async () => {
    const fakeBitmap = { width: 4, height: 4 };
    global.createImageBitmap = async () => fakeBitmap;

    let detectResult = [{ rawValue: 'SNAP' }];
    global.BarcodeDetector = class {
      async detect(source) {
        assert.strictEqual(source, canvas);
        return detectResult;
      }
    };
    loadModules();

    let jsQRResult = null;
    global.jsQR = () => jsQRResult;

    const video = { videoWidth: 4, videoHeight: 4 };
    const { canvas } = createMockCanvas(4, 4);
    const packets = [];
    const scanner = new global.QRScanner(video, canvas, (pkt) => packets.push(Array.from(pkt)));

    // 1. BarcodeDetector hit
    assert.strictEqual(await scanner.scanImageFile({}), true);
    assert.deepStrictEqual(packets[0], [83, 78, 65, 80]);

    // 2. BarcodeDetector empty -> FallbackQRDecoder hit
    detectResult = [];
    jsQRResult = { binaryData: [9, 8, 7] };
    assert.strictEqual(await scanner.scanImageFile({}), true);
    assert.deepStrictEqual(packets[1], [9, 8, 7]);

    // 3. Both empty -> returns false
    jsQRResult = null;
    assert.strictEqual(await scanner.scanImageFile({}), false);
  });

  await test('js/jsqr.js exports global.jsQR and returns null without pixel buffer allocation', async () => {
    loadModules();
    assert.strictEqual(typeof global.jsQR, 'function');

    const origUint8Array = global.Uint8Array;
    let allocated = false;
    global.Uint8Array = function(...args) {
      allocated = true;
      return new origUint8Array(...args);
    };
    try {
      const result = global.jsQR(new Uint8ClampedArray(16), 2, 2, { inversionAttempts: 'attemptBoth' });
      assert.strictEqual(result, null);
      assert.strictEqual(allocated, false, 'jsQR stub must not allocate Uint8Array');
    } finally {
      global.Uint8Array = origUint8Array;
    }
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('====================================================');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
