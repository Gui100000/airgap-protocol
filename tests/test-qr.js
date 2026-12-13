const assert = require('assert');
const crypto = require('crypto');
const { QREngine } = require('../js/qr-engine.js');

console.log('Testing QREngine with various payload sizes...');

const testSizes = [64, 180, 256, 380, 512, 768];
const eccLevels = ['L', 'M', 'Q', 'H'];
const expectedTests = testSizes.length * eccLevels.length + 1;

let passedTests = 0;
let failedTests = 0;

// Golden SHA-256 digests of bit-exact QR matrices captured from uncached baseline
const GOLDEN_MATRIX_HASHES = {
  '64_L': { version: 4, moduleCount: 33, sha256: '6e8d32fe47cc292b8d073f2b307433ef05fd1ccc041feeab88da96ef56f98bbb' },
  '64_M': { version: 5, moduleCount: 37, sha256: 'acd3c0bf45ddd1e947a7de97a6634bf0fb3c5474df9cabaeab0456cee2e77fbe' },
  '64_Q': { version: 6, moduleCount: 41, sha256: '9668c144750596d291a1b9d069ff2197182095bdb9ebc2ced07c0eeb547c514f' },
  '64_H': { version: 8, moduleCount: 49, sha256: 'd8037c9e8930550c2191d10df6b26727f5a4747669c824e7b9f60d86977a8473' },
  '180_L': { version: 8, moduleCount: 49, sha256: '483ce516918bb22a2a2eba0a764f09d4f344758d2a4fe278c17743a3a94b366c' },
  '180_M': { version: 10, moduleCount: 57, sha256: '0f7408087cd34be776a56c87c8c864b563c78cc6f64f3c4cde33f824dca01901' },
  '180_Q': { version: 12, moduleCount: 65, sha256: 'bb1bd24676dfc89f0aa98353e0bf80a6c4834b0a8bbdee631c62999525c62c91' },
  '180_H': { version: 14, moduleCount: 73, sha256: '8f34f0e2e1f63b3787ea9c5024dadf9d94fba9f2f7113a598685b7a7d6268b16' },
  '256_L': { version: 10, moduleCount: 57, sha256: '8a140caedc03257a6ebd9573e33b307579d21ff3779191837ddd8a09e280349e' },
  '256_M': { version: 12, moduleCount: 65, sha256: 'd48cddccc424c5c1e2014e486e2629738fa5288acd40fa5f9eacee2325afb833' },
  '256_Q': { version: 14, moduleCount: 73, sha256: '949ce398997184b728c24a9e5d4db626fddcf9abcf368b7b2ee1d87ebd72517b' },
  '256_H': { version: 17, moduleCount: 85, sha256: '11ffd5e7be6e53f115d395fddac4ec0f2dee24deb6e6f5cc96c6db7c9646500b' },
  '380_L': { version: 13, moduleCount: 69, sha256: 'fc0537e3bf9158bc089f50eb6c4dda62cb37281dd49a26aecb32f5be257ade7b' },
  '380_M': { version: 15, moduleCount: 77, sha256: 'aa116dba2d300591d2ce3e27b65e4364e254ebf7c7a967f8d285429c3c773b30' },
  '380_Q': { version: 18, moduleCount: 89, sha256: 'f398d46cdbc29a7e2feef23bb4e6221939dbf9ec078ae09038970543bcddde70' },
  '380_H': { version: 20, moduleCount: 97, sha256: '6155ec117a28ad866e1ab7e4ef902118de500f4a63ae48cb5ba8d9f3f69cf3ad' },
  '512_L': { version: 15, moduleCount: 77, sha256: '5a765315f5cad2c5e944295e59aa3421ea87e1a4bc018e629d215d160cc5b99c' },
  '512_M': { version: 18, moduleCount: 89, sha256: 'd73a9c0553d19c63f25b1a676203339627a23a14691ab55505b19a4f947426f7' },
  '512_Q': { version: 22, moduleCount: 105, sha256: '1a4b8321d0c4f019cdc05149fb8979d45157ffe974c96ae8273351e71c4ca83a' },
  '512_H': { version: 25, moduleCount: 117, sha256: 'b70c276c3b7d1f194d6aa2f4226c3181bf257c32821d3e849b81165d7390c199' },
  '768_L': { version: 19, moduleCount: 93, sha256: 'a801bac1513300ceb143770185a95182150a9e37e9708470566568ba136c99f5' },
  '768_M': { version: 22, moduleCount: 105, sha256: 'dcce633250a025579633ab54aa397895b144359c7ca88ea1a69dcbfdba316ec3' },
  '768_Q': { version: 27, moduleCount: 125, sha256: '99cdd8ff3ed773cc400bf01cb01e599d490a68fbbf2a2d9691d5888587cef07e' },
  '768_H': { version: 31, moduleCount: 141, sha256: '48fefc3c72916d2eb19f5e636e4ab39e04f4c02c35d488e3b72c8f402b8ba6b1' }
};

function hashQrMatrix(qr) {
  const bits = [];
  for (let r = 0; r < qr.moduleCount; r++) {
    for (let c = 0; c < qr.moduleCount; c++) {
      bits.push(qr.modules[r][c] ? '1' : '0');
    }
  }
  return crypto.createHash('sha256').update(bits.join('')).digest('hex');
}

function createRasterMockCanvas(initialW = 300, initialH = 150) {
  let _w = initialW;
  let _h = initialH;
  let pixels = new Uint8Array(_w * _h);
  const stats = {
    widthSets: 0,
    heightSets: 0,
    fillRectCalls: 0,
    darkFillRectCalls: 0
  };

  const ctx = {
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    fillRect(x, y, w, h) {
      stats.fillRectCalls++;
      const color = this.fillStyle === '#000000' ? 1 : 0;
      if (color === 1) stats.darkFillRectCalls++;
      for (let py = y; py < y + h; py++) {
        if (py < 0 || py >= _h) continue;
        const rowOff = py * _w;
        for (let px = x; px < x + w; px++) {
          if (px < 0 || px >= _w) continue;
          pixels[rowOff + px] = color;
        }
      }
    }
  };

  return {
    stats,
    get pixels() { return pixels; },
    get width() { return _w; },
    set width(v) {
      _w = v;
      stats.widthSets++;
      pixels = new Uint8Array(_w * _h);
    },
    get height() { return _h; },
    set height(v) {
      _h = v;
      stats.heightSets++;
      pixels = new Uint8Array(_w * _h);
    },
    getContext() { return ctx; }
  };
}

function rasterizeReferencePerModule(qr, targetSize = 380, minMargin = 3) {
  const moduleCount = qr.moduleCount;
  const cellSize = Math.max(2, Math.floor(targetSize / (moduleCount + minMargin * 2)));
  const qrPixelSpan = moduleCount * cellSize;
  const startX = Math.floor((targetSize - qrPixelSpan) / 2);
  const startY = Math.floor((targetSize - qrPixelSpan) / 2);
  const pixels = new Uint8Array(targetSize * targetSize); // 0 = white
  let darkModules = 0;

  for (let r = 0; r < moduleCount; r++) {
    const y = startY + r * cellSize;
    for (let c = 0; c < moduleCount; c++) {
      if (qr.modules[r][c]) {
        darkModules++;
        const x = startX + c * cellSize;
        for (let py = y; py < y + cellSize; py++) {
          const rowOff = py * targetSize;
          for (let px = x; px < x + cellSize; px++) {
            pixels[rowOff + px] = 1;
          }
        }
      }
    }
  }
  return { pixels, darkModules };
}

// 1. Matrix generation and bit-for-bit equivalence (cold + warm RS_POLY_CACHE)
for (const size of testSizes) {
  const dummyData = new Uint8Array(size);
  for (let i = 0; i < size; i++) dummyData[i] = (i * 37) & 0xff;

  for (const ecc of eccLevels) {
    try {
      const qr = QREngine.generate(dummyData, { ecc });
      const expected = GOLDEN_MATRIX_HASHES[`${size}_${ecc}`];
      assert.strictEqual(qr.typeNumber, expected.version, `Version mismatch for ${size}B ${ecc}`);
      assert.strictEqual(qr.moduleCount, expected.moduleCount, `Module count mismatch for ${size}B ${ecc}`);
      assert.strictEqual(hashQrMatrix(qr), expected.sha256, `Bit-for-bit matrix mismatch for ${size}B ${ecc}`);

      // Repeat generation to verify warm RS_POLY_CACHE produces identical output
      const qrRepeat = QREngine.generate(dummyData, { ecc });
      assert.strictEqual(hashQrMatrix(qrRepeat), expected.sha256, `Warm-cache matrix mismatch for ${size}B ${ecc}`);

      console.log(`✅ Size: ${size}B, ECC: ${ecc} -> Generated QR Version ${qr.typeNumber} (${qr.moduleCount}x${qr.moduleCount}) [bit-exact]`);
      passedTests++;
    } catch (e) {
      console.error(`❌ Failed Size: ${size}B, ECC: ${ecc} -> ${e && e.message ? e.message : e}`);
      failedTests++;
    }
  }
}

// 2. Canvas dimension reset guards on repeated 380px renders and dynamic resizes
console.log('\nTesting renderToCanvas dimension reset guards and run-length batching...');
try {
  const mockCanvas = createRasterMockCanvas(300, 150);

  const framePayloads = [64, 180, 380, 512, 768].map((len, idx) => {
    const buf = new Uint8Array(len);
    for (let i = 0; i < len; i++) buf[i] = (i * (31 + idx * 7)) & 0xff;
    return buf;
  });

  // First render should resize from 300x150 -> 380x380 once
  const firstQr = QREngine.render(framePayloads[0], mockCanvas, { ecc: 'M', size: 380, margin: 3 });
  assert.strictEqual(mockCanvas.width, 380);
  assert.strictEqual(mockCanvas.height, 380);
  assert.strictEqual(mockCanvas.stats.widthSets, 1, 'Expected 1 width assignment on initial 380px render');
  assert.strictEqual(mockCanvas.stats.heightSets, 1, 'Expected 1 height assignment on initial 380px render');

  // Pixel equivalence and reduced fillRect count check on first render
  const refFirst = rasterizeReferencePerModule(firstQr, 380, 3);
  assert.strictEqual(Buffer.compare(Buffer.from(mockCanvas.pixels), Buffer.from(refFirst.pixels)), 0, 'Pixel mismatch on initial 380px render');
  assert.ok(
    mockCanvas.stats.darkFillRectCalls < refFirst.darkModules * 0.65,
    `Expected batched dark fillRect calls (${mockCanvas.stats.darkFillRectCalls}) to be significantly fewer than dark modules (${refFirst.darkModules})`
  );

  // Repeated 380px renders must cause zero width/height reassignments and match pixels identically
  for (let i = 1; i < framePayloads.length; i++) {
    mockCanvas.stats.darkFillRectCalls = 0;
    mockCanvas.stats.fillRectCalls = 0;

    const qr = QREngine.render(framePayloads[i], mockCanvas, { ecc: 'Q', size: 380, margin: 3 });
    assert.strictEqual(mockCanvas.stats.widthSets, 1, `Unexpected canvas.width reset on repeated 380px frame #${i}`);
    assert.strictEqual(mockCanvas.stats.heightSets, 1, `Unexpected canvas.height reset on repeated 380px frame #${i}`);

    const ref = rasterizeReferencePerModule(qr, 380, 3);
    assert.strictEqual(
      Buffer.compare(Buffer.from(mockCanvas.pixels), Buffer.from(ref.pixels)),
      0,
      `Pixel mismatch on repeated 380px frame #${i} (${framePayloads[i].length}B)`
    );
    assert.ok(
      mockCanvas.stats.darkFillRectCalls < ref.darkModules * 0.65,
      `Expected batched dark fillRect calls (${mockCanvas.stats.darkFillRectCalls}) < 65% of dark modules (${ref.darkModules})`
    );
  }
  console.log('✅ Zero canvas.width/height reassignments across repeated 380px renders');
  console.log('✅ Pixel-for-pixel equivalence and ~50% fewer dark-module fillRect calls verified');

  // Changing options.size must still resize canvas properly
  const resizedQr = QREngine.render(framePayloads[2], mockCanvas, { ecc: 'M', size: 420, margin: 3 });
  assert.strictEqual(mockCanvas.width, 420);
  assert.strictEqual(mockCanvas.height, 420);
  assert.strictEqual(mockCanvas.stats.widthSets, 2, 'Expected width assignment when options.size changes to 420');
  assert.strictEqual(mockCanvas.stats.heightSets, 2, 'Expected height assignment when options.size changes to 420');
  const refResized = rasterizeReferencePerModule(resizedQr, 420, 3);
  assert.strictEqual(
    Buffer.compare(Buffer.from(mockCanvas.pixels), Buffer.from(refResized.pixels)),
    0,
    'Pixel mismatch after resizing canvas to 420px'
  );
  console.log('✅ Canvas resizes properly and renders pixel-exact output when options.size changes');
  passedTests++;
} catch (e) {
  console.error(`❌ Failed renderToCanvas checks -> ${e && e.message ? e.message : e}`);
  failedTests++;
}

console.log(`\n📊 QR TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);

if (failedTests > 0 || passedTests + failedTests !== expectedTests) {
  process.exitCode = 1;
}
