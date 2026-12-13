/**
 * AirGap Protocol - Transmitter QR ImageData Renderer Verification & Microbenchmark Suite
 * Verifies:
 * 1. Pixel-by-pixel equivalence against the reference fillRect renderer across multiple QR widths & scales
 * 2. Regression: putImageData runs exactly once per frame and fillRect is never called during drawQrMatrix
 * 3. Buffer reuse across frames, no pixel bleed-through on inverted frames, and quiet zone integrity
 * 4. Reallocation on dimension/scale changes and cleanup in reset() (including 420x420 placeholder overwrite)
 * 5. Before-and-after microbenchmark for 650 B ECC L (89x89) and 900 B ECC Q (137x137) frames
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { performance } = require('perf_hooks');
const ts = require('typescript');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    failedTests++;
    throw new Error(message);
  }
}

/**
 * Transpiles and loads src/transmitter.ts with mocked browser DOM, Canvas 2D, and wasm-bridge.
 */
function createTransmitterHarness() {
  const stats = {
    createImageDataCalls: 0,
    putImageDataCalls: 0,
    fillRectCalls: 0,
    strokeRectCalls: 0,
    fillTextCalls: 0,
    canvasWidthSets: 0,
    canvasHeightSets: 0,
  };

  let curWidth = 0;
  let curHeight = 0;
  let backingPixels = new Uint8ClampedArray(0);
  let lastPutImageData = null;

  function resizeBackingStore(w, h) {
    backingPixels = new Uint8ClampedArray(w * h * 4);
  }

  function parseHexColor(color) {
    if (color === '#FFFFFF' || color === '#ffffff') return [255, 255, 255, 255];
    if (color === '#000000') return [0, 0, 0, 255];
    if (color === '#24292f') return [0x24, 0x29, 0x2f, 255];
    if (color === '#57606a') return [0x57, 0x60, 0x6a, 255];
    return [128, 128, 128, 255];
  }

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    imageSmoothingEnabled: true,
    setLineDash() {},
    strokeRect() {
      stats.strokeRectCalls++;
    },
    fillText() {
      stats.fillTextCalls++;
    },
    fillRect(x, y, w, h) {
      stats.fillRectCalls++;
      const [r, g, b, a] = parseHexColor(this.fillStyle);
      const x0 = Math.max(0, x | 0);
      const y0 = Math.max(0, y | 0);
      const x1 = Math.min(curWidth, (x + w) | 0);
      const y1 = Math.min(curHeight, (y + h) | 0);
      for (let py = y0; py < y1; py++) {
        let idx = (py * curWidth + x0) * 4;
        for (let px = x0; px < x1; px++) {
          backingPixels[idx] = r;
          backingPixels[idx + 1] = g;
          backingPixels[idx + 2] = b;
          backingPixels[idx + 3] = a;
          idx += 4;
        }
      }
    },
    createImageData(w, h) {
      stats.createImageDataCalls++;
      return {
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      };
    },
    putImageData(imageData, dx, dy) {
      stats.putImageDataCalls++;
      lastPutImageData = imageData;
      if (dx === 0 && dy === 0 && imageData.width === curWidth && imageData.height === curHeight) {
        backingPixels.set(imageData.data);
        return;
      }
      for (let py = 0; py < imageData.height; py++) {
        const ty = dy + py;
        if (ty < 0 || ty >= curHeight) continue;
        for (let px = 0; px < imageData.width; px++) {
          const tx = dx + px;
          if (tx < 0 || tx >= curWidth) continue;
          const srcIdx = (py * imageData.width + px) * 4;
          const dstIdx = (ty * curWidth + tx) * 4;
          backingPixels[dstIdx] = imageData.data[srcIdx];
          backingPixels[dstIdx + 1] = imageData.data[srcIdx + 1];
          backingPixels[dstIdx + 2] = imageData.data[srcIdx + 2];
          backingPixels[dstIdx + 3] = imageData.data[srcIdx + 3];
        }
      }
    },
  };

  const canvas = {
    get width() {
      return curWidth;
    },
    set width(v) {
      stats.canvasWidthSets++;
      curWidth = v;
      resizeBackingStore(curWidth, curHeight);
    },
    get height() {
      return curHeight;
    },
    set height(v) {
      stats.canvasHeightSets++;
      curHeight = v;
      resizeBackingStore(curWidth, curHeight);
    },
    getContext(type) {
      return type === '2d' ? ctx : null;
    },
  };

  function makeEl(extra = {}) {
    return {
      textContent: '',
      value: '',
      disabled: false,
      style: {},
      dataset: {},
      classList: {
        add() {},
        remove() {},
        toggle() {
          return false;
        },
        contains() {
          return false;
        },
      },
      addEventListener() {},
      ...extra,
    };
  }

  const elements = {
    txFileInput: makeEl(),
    txDropzone: makeEl(),
    txQrCanvas: canvas,
    txMetaCard: makeEl(),
    txMetaFilename: makeEl(),
    txMetaMime: makeEl(),
    txMetaSize: makeEl(),
    txMetaCompressed: makeEl(),
    txMetaPackets: makeEl(),
    txMetaSha: makeEl(),
    txFpsSlider: makeEl({ value: '10' }),
    txFpsValue: makeEl(),
    txChunkSelect: makeEl({ value: '650' }),
    txEccSelect: makeEl({ value: 'L' }),
    txBtnStartPause: makeEl(),
    txBtnStepPrev: makeEl(),
    txBtnStepNext: makeEl(),
    txBtnReset: makeEl(),
    txStatusText: makeEl(),
    txStatFrame: makeEl(),
    txStatMode: makeEl(),
    txStatRate: makeEl(),
    txStatQrDim: makeEl(),
  };

  const sourcePath = path.join(__dirname, '../src/transmitter.ts');
  const tsSource = fs
    .readFileSync(sourcePath, 'utf8')
    .replace(/import\.meta\.url/g, "'file:///src/transmitter.ts'");
  const transpiled = ts.transpileModule(tsSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sourcePath,
  }).outputText;

  function loadLocalTsModule(relPath) {
    const fullPath = path.join(__dirname, '../src', relPath);
    const code = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
      fileName: fullPath,
    }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(
      code,
      {
        module: mod,
        exports: mod.exports,
        document: sandbox.document,
        navigator: sandbox.navigator,
        Math,
        Number,
        Boolean,
        Error,
        console,
      },
      { filename: `src/${relPath}` },
    );
    return mod.exports;
  }

  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require(specifier) {
      if (specifier === './a11y.ts') {
        return {
          announceAssertive() {},
          announcePolite() {},
          updateCanvasDescription() {},
        };
      }
      if (specifier === './file-recovery.ts') {
        return {
          async compressImageFile() {
            throw new Error('compressImageFile stub should not be called in render tests');
          },
          createZipBundle() {
            throw new Error('createZipBundle stub should not be called in render tests');
          },
          splitFileIntoParts() {
            throw new Error('splitFileIntoParts stub should not be called in render tests');
          },
        };
      }
      if (specifier === './i18n.ts') {
        return {
          appI18n: {
            t(key) {
              return key;
            },
          },
        };
      }
      if (specifier === './toast.ts') {
        return {
          showToast() {},
        };
      }
      if (specifier === './transmitter-state.ts') {
        return loadLocalTsModule('transmitter-state.ts');
      }
      if (specifier === './wake-lock.ts') {
        return loadLocalTsModule('wake-lock.ts');
      }
      if (specifier === './zip.ts') {
        return {
          async createZipBundle() {
            return new Uint8Array(0);
          },
        };
      }
      throw new Error(`Unexpected require in transmitter.ts: ${specifier}`);
    },
    document: {
      getElementById(id) {
        return elements[id] || null;
      },
    },
    window: {
      addEventListener() {},
      setInterval() {
        return 1;
      },
      clearInterval() {},
    },
    navigator: {},
    TextEncoder,
    Uint8Array,
    Uint8ClampedArray,
    Uint32Array,
    ArrayBuffer,
    Math,
    Number,
    Error,
    console,
  };

  vm.runInNewContext(transpiled, sandbox, { filename: 'src/transmitter.ts' });
  const { TransmitterController } = moduleObj.exports;
  const mockWorker = {
    onmessage: null,
    onerror: null,
    postMessage() {},
    terminate() {},
  };
  const controller = new TransmitterController({ createWorker: () => mockWorker });

  function resetStats() {
    stats.createImageDataCalls = 0;
    stats.putImageDataCalls = 0;
    stats.fillRectCalls = 0;
    stats.strokeRectCalls = 0;
    stats.fillTextCalls = 0;
    stats.canvasWidthSets = 0;
    stats.canvasHeightSets = 0;
  }

  return {
    controller,
    canvas,
    ctx,
    stats,
    resetStats,
    getBackingPixels: () => backingPixels,
    getLastPutImageData: () => lastPutImageData,
  };
}

/**
 * Deterministic pseudo-random QR-like module matrix generator.
 */
function generatePatternModules(width, seed, asArray = false) {
  const len = width * width;
  const data = asArray ? new Array(len) : new Uint8Array(len);
  let state = seed >>> 0;
  for (let i = 0; i < len; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = (state >>> 31) & 1;
  }
  return data;
}

function makeQrFrame(width, modules, packetIndex = 0) {
  return {
    packetIndex,
    sessionId: 0x1234,
    sourceBlock: 0,
    esi: packetIndex,
    isRepair: false,
    wireBytes: 650,
    width,
    modules,
    qrText: '',
  };
}

/**
 * Reference fillRect renderer matching the previous TransmitterController.drawQrMatrix implementation.
 */
function renderReferenceFillRect(frame, targetPx = 420) {
  const quietZone = 4;
  const totalModules = frame.width + quietZone * 2;
  const scale = Math.max(2, Math.floor(targetPx / totalModules));
  const canvasDim = totalModules * scale;

  const pixels = new Uint8ClampedArray(canvasDim * canvasDim * 4);
  pixels.fill(255); // fillStyle = '#FFFFFF'; fillRect(0, 0, canvasDim, canvasDim)

  const modules = frame.modules;
  const w = frame.width;
  let fillRectCalls = 1; // background clear

  for (let y = 0; y < w; y++) {
    const rowOffset = y * w;
    const py = (y + quietZone) * scale;
    for (let x = 0; x < w; x++) {
      if (modules[rowOffset + x] === 1) {
        fillRectCalls++;
        const px = (x + quietZone) * scale;
        for (let sy = 0; sy < scale; sy++) {
          const rowStart = ((py + sy) * canvasDim + px) * 4;
          for (let sx = 0; sx < scale; sx++) {
            const idx = rowStart + sx * 4;
            pixels[idx] = 0;
            pixels[idx + 1] = 0;
            pixels[idx + 2] = 0;
            pixels[idx + 3] = 255;
          }
        }
      }
    }
  }

  return { pixels, canvasDim, scale, fillRectCalls };
}

function assertPixelsEqual(actual, expected, label) {
  assert(
    actual.length === expected.length,
    `${label}: byte length mismatch (actual=${actual.length}, expected=${expected.length})`,
  );
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      const pixelIndex = i >>> 2;
      const channel = i & 3;
      throw new Error(
        `${label}: pixel mismatch at pixel ${pixelIndex} channel ${channel} (actual=${actual[i]}, expected=${expected[i]})`,
      );
    }
  }
}

function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - TX QR IMAGEDATA RENDER SUITE');
  console.log('====================================================\n');

  // TEST 1: Pixel-by-pixel equivalence across multiple QR widths, scales, and array types
  process.stdout.write(
    '• Testing: Pixel-by-pixel equivalence vs reference fillRect across QR widths & scales ... ',
  );
  try {
    const cases = [
      { width: 21, seed: 101, asArray: false }, // v1, scale=14, canvasDim=406
      { width: 57, seed: 202, asArray: true }, // v10, scale=6, canvasDim=390 (number[])
      { width: 89, seed: 303, asArray: false }, // 650B ECC L, scale=4, canvasDim=388
      { width: 97, seed: 404, asArray: false }, // v20, scale=4, canvasDim=420 (matches idle placeholder!)
      { width: 117, seed: 505, asArray: true }, // v25, scale=3, canvasDim=375
      { width: 137, seed: 606, asArray: false }, // 900B ECC Q, scale=2, canvasDim=290
      { width: 177, seed: 707, asArray: false }, // v40, scale=2, canvasDim=370
    ];

    const h = createTransmitterHarness();
    for (const tc of cases) {
      const modules = generatePatternModules(tc.width, tc.seed, tc.asArray);
      const frame = makeQrFrame(tc.width, modules);
      const expected = renderReferenceFillRect(frame);

      h.resetStats();
      h.controller.drawQrMatrix(frame);

      assert(
        h.canvas.width === expected.canvasDim && h.canvas.height === expected.canvasDim,
        `width=${tc.width}: canvas dimensions mismatch (${h.canvas.width}x${h.canvas.height} vs ${expected.canvasDim}x${expected.canvasDim})`,
      );
      assertPixelsEqual(
        h.getBackingPixels(),
        expected.pixels,
        `width=${tc.width} scale=${expected.scale}`,
      );
    }

    console.log(`✅ PASSED (${cases.length} QR sizes verified pixel-for-pixel)`);
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Regression — putImageData called once per frame, fillRect never called, buffer reused
  process.stdout.write(
    '• Testing: Regression (1 putImageData/frame, 0 fillRect calls, cached buffer reuse) ... ',
  );
  try {
    const h = createTransmitterHarness();
    h.resetStats();

    const w = 89;
    const frame0 = makeQrFrame(w, generatePatternModules(w, 1111), 0);
    const frame1 = makeQrFrame(w, generatePatternModules(w, 2222), 1);
    const frame2 = makeQrFrame(w, generatePatternModules(w, 3333), 2);

    h.controller.drawQrMatrix(frame0);
    const firstImageData = h.getLastPutImageData();
    assert(h.stats.createImageDataCalls === 1, `Expected 1 createImageData on first frame, got ${h.stats.createImageDataCalls}`);
    assert(h.stats.putImageDataCalls === 1, `Expected 1 putImageData on first frame, got ${h.stats.putImageDataCalls}`);
    assert(h.stats.fillRectCalls === 0, `Expected 0 fillRect calls during drawQrMatrix, got ${h.stats.fillRectCalls}`);

    h.controller.drawQrMatrix(frame1);
    assert(h.getLastPutImageData() === firstImageData, 'Expected ImageData buffer to be reused on frame 1');
    assert(h.stats.createImageDataCalls === 1, `Expected createImageData still 1, got ${h.stats.createImageDataCalls}`);
    assert(h.stats.putImageDataCalls === 2, `Expected 2 putImageData calls after 2 frames, got ${h.stats.putImageDataCalls}`);
    assert(h.stats.fillRectCalls === 0, `Expected 0 fillRect calls after frame 1, got ${h.stats.fillRectCalls}`);

    h.controller.drawQrMatrix(frame2);
    assert(h.getLastPutImageData() === firstImageData, 'Expected ImageData buffer to be reused on frame 2');
    assert(h.stats.createImageDataCalls === 1, `Expected createImageData still 1, got ${h.stats.createImageDataCalls}`);
    assert(h.stats.putImageDataCalls === 3, `Expected 3 putImageData calls after 3 frames, got ${h.stats.putImageDataCalls}`);
    assert(h.stats.fillRectCalls === 0, `Expected 0 fillRect calls after frame 2, got ${h.stats.fillRectCalls}`);

    const expected2 = renderReferenceFillRect(frame2);
    assertPixelsEqual(h.getBackingPixels(), expected2.pixels, 'frame2 after reuse');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: No pixel bleed-through between inverted frames & quiet zone stays pure white
  process.stdout.write(
    '• Testing: Inverted consecutive frames have zero bleed-through and pure white quiet zone ... ',
  );
  try {
    const h = createTransmitterHarness();
    const w = 137;
    const allDark = new Uint8Array(w * w).fill(1);
    const allLight = new Uint8Array(w * w).fill(0);

    h.controller.drawQrMatrix(makeQrFrame(w, allDark, 0));
    const expectedDark = renderReferenceFillRect(makeQrFrame(w, allDark, 0));
    assertPixelsEqual(h.getBackingPixels(), expectedDark.pixels, 'all-dark frame');

    h.resetStats();
    h.controller.drawQrMatrix(makeQrFrame(w, allLight, 1));
    assert(h.stats.createImageDataCalls === 0, 'Same dimensions should not reallocate ImageData');
    assert(h.stats.putImageDataCalls === 1, 'Expected 1 putImageData call');
    assert(h.stats.fillRectCalls === 0, 'Expected 0 fillRect calls');

    const expectedLight = renderReferenceFillRect(makeQrFrame(w, allLight, 1));
    assertPixelsEqual(h.getBackingPixels(), expectedLight.pixels, 'all-light frame after all-dark');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: reset() releases cached buffer and subsequent draw overwrites 406x406 placeholder
  process.stdout.write(
    '• Testing: reset() clears cached ImageData and next frame overwrites 406x406 placeholder ... ',
  );
  try {
    const h = createTransmitterHarness();
    const w21 = 21; // totalModules = 29, scale = 14, canvasDim = 406 (exact match with drawIdlePlaceholder)
    const frameA = makeQrFrame(w21, generatePatternModules(w21, 777), 0);

    h.resetStats();
    h.controller.drawQrMatrix(frameA);
    const beforeResetImageData = h.getLastPutImageData();
    assert(h.canvas.width === 406 && h.canvas.height === 406, 'Expected 406x406 canvas for 21x21 QR');
    assert(h.stats.createImageDataCalls === 1, 'Expected 1 createImageData before reset');

    // Call reset() -> clears cached buffer references & draws 406x406 idle placeholder
    h.controller.reset();
    assert(h.controller.qrImageData === null, 'reset() must null qrImageData');
    assert(h.controller.qrPixels32 === null, 'reset() must null qrPixels32');
    assert(h.canvas.width === 406 && h.canvas.height === 406, 'Idle placeholder should be 406x406');

    // Draw again with 406x406 QR (canvas.width already 406!) -> must reallocate and overwrite placeholder
    h.resetStats();
    const frameB = makeQrFrame(w21, generatePatternModules(w21, 888), 1);
    h.controller.drawQrMatrix(frameB);
    assert(h.stats.createImageDataCalls === 1, 'Expected fresh createImageData after reset()');
    assert(h.getLastPutImageData() !== beforeResetImageData, 'Expected new ImageData instance after reset()');
    assert(h.stats.putImageDataCalls === 1, 'Expected 1 putImageData call');
    assert(h.stats.fillRectCalls === 0, 'Expected 0 fillRect calls');

    const expectedB = renderReferenceFillRect(frameB);
    assertPixelsEqual(h.getBackingPixels(), expectedB.pixels, '406x406 QR after reset placeholder');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // MICROBENCHMARK: Compare before (fillRect loop) vs after (ImageData + putImageData)
  console.log('\n====================================================');
  console.log('⚡ MICROBENCHMARK (650 B ECC L 89x89 & 900 B ECC Q 137x137)');
  console.log('====================================================');
  const benchCases = [
    { label: '650 B ECC L (89x89)', width: 89, iterations: 200 },
    { label: '900 B ECC Q (137x137)', width: 137, iterations: 200 },
  ];

  for (const bc of benchCases) {
    const frames = [];
    for (let i = 0; i < 10; i++) {
      frames.push(makeQrFrame(bc.width, generatePatternModules(bc.width, 5000 + i), i));
    }

    // Measure BEFORE (legacy fillRect loop on mocked 2D context)
    const hBefore = createTransmitterHarness();
    const quietZone = 4;
    const totalModules = bc.width + quietZone * 2;
    const scale = Math.max(2, Math.floor(420 / totalModules));
    const canvasDim = totalModules * scale;
    hBefore.canvas.width = canvasDim;
    hBefore.canvas.height = canvasDim;
    hBefore.resetStats();

    // Warmup
    for (let i = 0; i < 20; i++) {
      const f = frames[i % frames.length];
      hBefore.ctx.fillStyle = '#FFFFFF';
      hBefore.ctx.fillRect(0, 0, canvasDim, canvasDim);
      hBefore.ctx.fillStyle = '#000000';
      for (let y = 0; y < f.width; y++) {
        const ro = y * f.width;
        const py = (y + quietZone) * scale;
        for (let x = 0; x < f.width; x++) {
          if (f.modules[ro + x] === 1) {
            hBefore.ctx.fillRect((x + quietZone) * scale, py, scale, scale);
          }
        }
      }
    }
    hBefore.resetStats();

    const t0Before = performance.now();
    for (let i = 0; i < bc.iterations; i++) {
      const f = frames[i % frames.length];
      hBefore.ctx.fillStyle = '#FFFFFF';
      hBefore.ctx.fillRect(0, 0, canvasDim, canvasDim);
      hBefore.ctx.fillStyle = '#000000';
      for (let y = 0; y < f.width; y++) {
        const ro = y * f.width;
        const py = (y + quietZone) * scale;
        for (let x = 0; x < f.width; x++) {
          if (f.modules[ro + x] === 1) {
            hBefore.ctx.fillRect((x + quietZone) * scale, py, scale, scale);
          }
        }
      }
    }
    const beforeMs = (performance.now() - t0Before) / bc.iterations;
    const beforeCallsPerFrame = Math.round(hBefore.stats.fillRectCalls / bc.iterations);

    // Measure AFTER (TransmitterController.drawQrMatrix with cached ImageData)
    const hAfter = createTransmitterHarness();
    for (let i = 0; i < 20; i++) {
      hAfter.controller.drawQrMatrix(frames[i % frames.length]);
    }
    hAfter.resetStats();

    const t0After = performance.now();
    for (let i = 0; i < bc.iterations; i++) {
      hAfter.controller.drawQrMatrix(frames[i % frames.length]);
    }
    const afterMs = (performance.now() - t0After) / bc.iterations;
    const afterPutCallsPerFrame = Math.round(hAfter.stats.putImageDataCalls / bc.iterations);
    const afterFillCallsPerFrame = Math.round(hAfter.stats.fillRectCalls / bc.iterations);

    console.log(
      `• ${bc.label} (${canvasDim}x${canvasDim}, scale=${scale}):\n` +
        `    BEFORE (fillRect):  ${beforeMs.toFixed(3)} ms/frame | ${beforeCallsPerFrame} Canvas 2D calls/frame\n` +
        `    AFTER  (ImageData): ${afterMs.toFixed(3)} ms/frame | ${afterPutCallsPerFrame} putImageData + ${afterFillCallsPerFrame} fillRect calls/frame (${(beforeMs / afterMs).toFixed(2)}x faster)`,
    );
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests();
