/**
 * AirGap Protocol - QRScanner Canvas Detection Unit Tests
 * Verifies shared canvas detection pipeline across _processCurrentVideoFrame and scanImageFile.
 */

require('../js/qr-scanner.js');

const QRScanner = global.QRScanner;

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertBytesEqual(actual, expected, label) {
  assert(actual instanceof Uint8Array, `${label}: expected Uint8Array, got ${typeof actual}`);
  assert(
    actual.length === expected.length,
    `${label}: expected length ${expected.length}, got ${actual.length}`
  );
  for (let i = 0; i < expected.length; i++) {
    assert(
      actual[i] === expected[i],
      `${label}: byte mismatch at index ${i} (expected ${expected[i]}, got ${actual[i]})`
    );
  }
}

function createMockHarness(options = {}) {
  const calls = {
    drawImage: [],
    getImageData: [],
    detect: [],
    jsQR: [],
    packets: []
  };

  const ctx = {
    drawImage(...args) {
      calls.drawImage.push(args);
    },
    getImageData(x, y, width, height) {
      calls.getImageData.push({ x, y, width, height });
      if (options.getImageDataError) {
        throw options.getImageDataError;
      }
      return {
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height
      };
    },
    putImageData() {}
  };

  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return ctx;
    }
  };

  const video = {
    videoWidth: options.videoWidth !== undefined ? options.videoWidth : 320,
    videoHeight: options.videoHeight !== undefined ? options.videoHeight : 240
  };

  const onPacketDetected = (bytes) => {
    calls.packets.push(bytes);
    if (options.onPacketDetected) {
      options.onPacketDetected(bytes, calls.packets.length);
    }
  };

  if (options.barcodeDetector) {
    global.BarcodeDetector = class MockBarcodeDetector {
      constructor(config) {
        this.config = config;
      }
      async detect(targetCanvas) {
        calls.detect.push(targetCanvas);
        return options.barcodeDetector(targetCanvas);
      }
    };
  } else {
    delete global.BarcodeDetector;
  }

  if (options.jsQR) {
    global.jsQR = (data, width, height, opts) => {
      calls.jsQR.push({ data, width, height, opts });
      return options.jsQR(data, width, height, opts);
    };
  } else {
    delete global.jsQR;
  }

  global.createImageBitmap = async (file) => ({
    file,
    width: options.bitmapWidth || 640,
    height: options.bitmapHeight || 480
  });

  const scanner = new QRScanner(video, canvas, onPacketDetected);
  return { scanner, canvas, video, ctx, calls };
}

function cleanupGlobals() {
  delete global.BarcodeDetector;
  delete global.jsQR;
  delete global.createImageBitmap;
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (err) {
    console.log('❌ FAILED:', err.message);
    failedTests++;
  } finally {
    cleanupGlobals();
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - QRSCANNER UNIT TEST SUITE');
  console.log('====================================================\n');

  await runTest('BarcodeDetector rawValue match in _processCurrentVideoFrame returns undefined and skips fallback', async () => {
    const { scanner, calls } = createMockHarness({
      barcodeDetector: async () => [{ rawValue: 'AB' }],
      jsQR: () => {
        throw new Error('Fallback should not be invoked when BarcodeDetector succeeds');
      }
    });

    const result = await scanner._processCurrentVideoFrame();
    assert(result === undefined, `Expected undefined, got ${result}`);
    assert(calls.detect.length === 1, 'Expected BarcodeDetector.detect to be called once');
    assert(calls.getImageData.length === 0, 'Expected getImageData not to be called');
    assert(calls.packets.length === 1, 'Expected one packet dispatched');
    assertBytesEqual(calls.packets[0], new Uint8Array([0x41, 0x42]), 'rawValue bytes');
  });

  await runTest('BarcodeDetector rawBytes match in scanImageFile returns true and skips empty entries', async () => {
    const rawBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const { scanner, canvas, calls } = createMockHarness({
      bitmapWidth: 400,
      bitmapHeight: 300,
      barcodeDetector: async () => [{ rawValue: '' }, { rawBytes }],
      jsQR: () => {
        throw new Error('Fallback should not be invoked when BarcodeDetector succeeds');
      }
    });

    const result = await scanner.scanImageFile({ name: 'qr.png' });
    assert(result === true, `Expected true, got ${result}`);
    assert(canvas.width === 400 && canvas.height === 300, 'Canvas dimensions should match bitmap');
    assert(calls.drawImage.length === 1, 'Expected drawImage to be called once');
    assert(calls.detect.length === 1, 'Expected BarcodeDetector.detect to be called once');
    assert(calls.getImageData.length === 0, 'Expected getImageData not to be called');
    assert(calls.packets.length === 1, 'Expected one packet dispatched');
    assertBytesEqual(calls.packets[0], rawBytes, 'rawBytes');
  });

  await runTest('BarcodeDetector error falls back to FallbackQRDecoder in _processCurrentVideoFrame', async () => {
    const { scanner, calls } = createMockHarness({
      videoWidth: 160,
      videoHeight: 120,
      barcodeDetector: async () => {
        throw new Error('Hardware detector unavailable');
      },
      jsQR: () => ({ binaryData: [1, 2, 3, 4] })
    });

    const result = await scanner._processCurrentVideoFrame();
    assert(result === undefined, `Expected undefined, got ${result}`);
    assert(calls.detect.length === 1, 'Expected BarcodeDetector.detect to be called once');
    assert(calls.getImageData.length === 1, 'Expected fallback getImageData to be called once');
    assert(
      calls.getImageData[0].width === 160 && calls.getImageData[0].height === 120,
      'Expected getImageData to use video dimensions'
    );
    assert(calls.jsQR.length === 1, 'Expected jsQR fallback to be called once');
    assert(calls.packets.length === 1, 'Expected one packet dispatched');
    assertBytesEqual(calls.packets[0], new Uint8Array([1, 2, 3, 4]), 'fallback binaryData');
  });

  await runTest('BarcodeDetector error falls back to FallbackQRDecoder in scanImageFile and returns true', async () => {
    const { scanner, calls } = createMockHarness({
      bitmapWidth: 512,
      bitmapHeight: 512,
      barcodeDetector: async () => {
        throw new Error('Hardware detector failed');
      },
      jsQR: () => ({ data: 'OK' })
    });

    const result = await scanner.scanImageFile({ name: 'snapshot.png' });
    assert(result === true, `Expected true, got ${result}`);
    assert(calls.detect.length === 1, 'Expected BarcodeDetector.detect to be called once');
    assert(calls.getImageData.length === 1, 'Expected fallback getImageData to be called once');
    assert(
      calls.getImageData[0].width === 512 && calls.getImageData[0].height === 512,
      'Expected getImageData to use bitmap dimensions'
    );
    assert(calls.packets.length === 1, 'Expected one packet dispatched');
    assertBytesEqual(calls.packets[0], new Uint8Array([0x4f, 0x4b]), 'fallback string data');
  });

  await runTest('No match from either engine returns undefined for video frame and false for scanImageFile', async () => {
    const { scanner, calls } = createMockHarness({
      barcodeDetector: async () => [],
      jsQR: () => null
    });

    const videoResult = await scanner._processCurrentVideoFrame();
    assert(videoResult === undefined, `Expected undefined, got ${videoResult}`);

    const fileResult = await scanner.scanImageFile({ name: 'empty.png' });
    assert(fileResult === false, `Expected false, got ${fileResult}`);
    assert(calls.packets.length === 0, 'Expected no packets dispatched');
  });

  await runTest('Fallback error is suppressed in _processCurrentVideoFrame and resolves to undefined', async () => {
    const { scanner, calls } = createMockHarness({
      barcodeDetector: async () => [],
      getImageDataError: new Error('Canvas tainted')
    });

    const result = await scanner._processCurrentVideoFrame();
    assert(result === undefined, `Expected undefined, got ${result}`);
    assert(calls.getImageData.length === 1, 'Expected getImageData to be attempted');
    assert(calls.packets.length === 0, 'Expected no packets dispatched');
  });

  await runTest('Fallback jsQR error is suppressed in _processCurrentVideoFrame and resolves to undefined', async () => {
    const { scanner, calls } = createMockHarness({
      jsQR: () => {
        throw new Error('Decoder crashed');
      }
    });

    const result = await scanner._processCurrentVideoFrame();
    assert(result === undefined, `Expected undefined, got ${result}`);
    assert(calls.jsQR.length === 1, 'Expected jsQR to be attempted');
    assert(calls.packets.length === 0, 'Expected no packets dispatched');
  });

  await runTest('Fallback getImageData error propagates in scanImageFile', async () => {
    const expectedError = new Error('SecurityError: tainted canvas');
    const { scanner } = createMockHarness({
      barcodeDetector: async () => [],
      getImageDataError: expectedError
    });

    let caught = null;
    try {
      await scanner.scanImageFile({ name: 'tainted.png' });
    } catch (err) {
      caught = err;
    }

    assert(caught === expectedError, `Expected error to propagate, got ${caught}`);
  });

  await runTest('Fallback jsQR error propagates in scanImageFile', async () => {
    const expectedError = new Error('jsQR internal error');
    const { scanner } = createMockHarness({
      jsQR: () => {
        throw expectedError;
      }
    });

    let caught = null;
    try {
      await scanner.scanImageFile({ name: 'broken.png' });
    } catch (err) {
      caught = err;
    }

    assert(caught === expectedError, `Expected error to propagate, got ${caught}`);
  });

  await runTest('Exception from _dispatchPacket during BarcodeDetector path falls back to FallbackQRDecoder', async () => {
    const { scanner, calls } = createMockHarness({
      barcodeDetector: async () => [{ rawValue: 'X' }],
      jsQR: () => ({ binaryData: [0x59] }),
      onPacketDetected: (_bytes, callNumber) => {
        if (callNumber === 1) {
          throw new Error('Transient handler error on BarcodeDetector match');
        }
      }
    });

    const result = await scanner.scanImageFile({ name: 'retry.png' });
    assert(result === true, `Expected true after fallback recovery, got ${result}`);
    assert(calls.jsQR.length === 1, 'Expected fallback decoder to run after BarcodeDetector dispatch threw');
    assert(calls.packets.length === 2, 'Expected two dispatch attempts');
    assertBytesEqual(calls.packets[1], new Uint8Array([0x59]), 'recovered fallback bytes');
  });

  console.log('\n====================================================');
  console.log(`QRSCANNER TEST SUMMARY: ${passedTests} passed, ${failedTests} failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
