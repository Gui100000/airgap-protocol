/**
 * AirGap Protocol - Receiver Telemetry Throttle & Incremental Constellation Regression Suite
 * Verifies:
 * 1. Worker 50ms telemetry throttling, no-op skip on duplicate packets, and immediate flush on first resolved & completion
 * 2. Main-thread requestAnimationFrame coalescing of DECODER_PROGRESS updates
 * 3. O(K) rxBlockMap marking (exactly K writes for K=4000) and O(K) fillRect calls (2*K total: K pending + K incremental)
 * 4. Zero clientWidth/clientHeight reads and zero canvas.width/canvas.height assignments during steady-state reception
 * 5. Full constellation repaint on ResizeObserver / window resize, language toggle, and new transfer
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { ProtocolEngine, FLAGS } = require('../js/protocol.js');
const { GF2Solver } = require('../js/fountain.js');
const { AirgapApp } = require('../js/app.js');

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
 * Loads js/worker-decoder.js in an isolated VM context with controllable clock and message capture.
 */
function createWorkerHarness(initialTimeMs = 1000) {
  let nowMs = initialTimeMs;
  const postedMessages = [];

  class MockDate extends Date {
    static now() {
      return nowMs;
    }
  }

  const sandbox = {
    Date: MockDate,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Math,
    Promise,
    ProtocolEngine,
    FLAGS,
    GF2Solver,
    console,
    self: {
      onmessage: null,
      postMessage(msg) {
        postedMessages.push({ time: nowMs, msg });
      }
    }
  };

  const workerCode = fs.readFileSync(path.join(__dirname, '../js/worker-decoder.js'), 'utf8');
  vm.runInNewContext(workerCode, sandbox, { filename: 'js/worker-decoder.js' });

  return {
    postedMessages,
    getTime: () => nowMs,
    setTime: (t) => { nowMs = t; },
    advanceTime: (dt) => { nowMs += dt; },
    async send(data) {
      await sandbox.self.onmessage({ data });
    }
  };
}

/**
 * Creates a mocked browser DOM/Canvas/RAF/ResizeObserver environment for testing AirgapApp.
 */
function createAppHarness({ initialWidth = 600, initialHeight = 240 } = {}) {
  const stats = {
    clientWidthReads: 0,
    clientHeightReads: 0,
    canvasWidthSets: 0,
    canvasHeightSets: 0,
    clearRectCalls: 0,
    fillRectCalls: 0,
    fillRectByColor: {},
    lastDrawCoords: [],
    rafScheduledCount: 0,
    rafCancelledCount: 0
  };

  let curClientWidth = initialWidth;
  let curClientHeight = initialHeight;
  let curCanvasWidth = 0;
  let curCanvasHeight = 0;

  const ctx = {
    fillStyle: '',
    clearRect() {
      stats.clearRectCalls++;
    },
    fillRect(x, y, w, h) {
      stats.fillRectCalls++;
      const c = this.fillStyle;
      stats.fillRectByColor[c] = (stats.fillRectByColor[c] || 0) + 1;
      stats.lastDrawCoords.push({ x, y, w, h, color: c });
    }
  };

  const canvas = {
    get clientWidth() {
      stats.clientWidthReads++;
      return curClientWidth;
    },
    get clientHeight() {
      stats.clientHeightReads++;
      return curClientHeight;
    },
    get width() {
      return curCanvasWidth;
    },
    set width(v) {
      stats.canvasWidthSets++;
      curCanvasWidth = v;
    },
    get height() {
      return curCanvasHeight;
    },
    set height(v) {
      stats.canvasHeightSets++;
      curCanvasHeight = v;
    },
    getContext() {
      return ctx;
    }
  };

  const elements = {
    rxConstellationCanvas: canvas,
    rxTelemetrySolved: { textContent: '' },
    rxTelemetryMissing: { textContent: '' },
    rxTelemetrySpeed: { textContent: '' },
    rxTelemetryEta: { textContent: '' },
    rxTelemetryElapsed: { textContent: '' },
    rxTelemetryDropped: { textContent: '' },
    rxStatusText: { textContent: '' },
    txStatusText: { textContent: '' },
    rxCompletionBanner: { classList: { add() {}, remove() {} } },
    rxCompletionTitle: { textContent: '' },
    rxCompletionSha: { textContent: '' },
    langToggleBtn: {
      textContent: 'EN',
      listeners: {},
      addEventListener(ev, fn) { this.listeners[ev] = fn; }
    }
  };

  const windowListeners = {};
  let resizeObserverCallback = null;
  const rafQueue = new Map();
  let nextRafId = 1;

  global.document = {
    getElementById(id) {
      return elements[id] || null;
    }
  };

  global.window = {
    addEventListener(ev, fn) {
      windowListeners[ev] = windowListeners[ev] || [];
      windowListeners[ev].push(fn);
    }
  };

  global.ResizeObserver = class MockResizeObserver {
    constructor(cb) {
      resizeObserverCallback = cb;
    }
    observe() {}
    disconnect() {}
  };

  global.requestAnimationFrame = (cb) => {
    stats.rafScheduledCount++;
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };

  global.cancelAnimationFrame = (id) => {
    if (rafQueue.has(id)) {
      stats.rafCancelledCount++;
      rafQueue.delete(id);
    }
  };

  global.Logger = {
    info() {},
    success() {},
    warn() {},
    error() {}
  };

  global.AirgapUtilities = {
    formatBytes(n) { return `${n} B`; }
  };

  global.i18n = {
    currentLang: 'en',
    setLanguage(lang) { this.currentLang = lang; },
    t(key) { return key; }
  };

  global.Blob = class MockBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type;
    }
  };

  const app = new AirgapApp();
  app.rxStartTime = Date.now() - 1000;
  app._updateTxUIState = () => {};
  app._renderTestPattern = () => {};

  function flushRaf() {
    const callbacks = Array.from(rafQueue.values());
    rafQueue.clear();
    for (const cb of callbacks) cb();
  }

  function resetStats() {
    stats.clientWidthReads = 0;
    stats.clientHeightReads = 0;
    stats.canvasWidthSets = 0;
    stats.canvasHeightSets = 0;
    stats.clearRectCalls = 0;
    stats.fillRectCalls = 0;
    stats.fillRectByColor = {};
    stats.lastDrawCoords = [];
    stats.rafScheduledCount = 0;
    stats.rafCancelledCount = 0;
  }

  function triggerResizeObserver(w, h) {
    curClientWidth = w;
    curClientHeight = h;
    if (resizeObserverCallback) {
      resizeObserverCallback([{ contentRect: { width: w, height: h } }]);
    }
  }

  function triggerWindowResize(w, h) {
    curClientWidth = w;
    curClientHeight = h;
    const fns = windowListeners.resize || [];
    for (const fn of fns) fn();
  }

  return {
    app,
    stats,
    elements,
    flushRaf,
    resetStats,
    triggerResizeObserver,
    triggerWindowResize
  };
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - RX TELEMETRY & CONSTELLATION SUITE');
  console.log('====================================================\n');

  // TEST 1: Worker 50ms throttle, first-resolved immediate emit, duplicate skip, completion flush at K=4000 (30 FPS)
  process.stdout.write('• Testing: Worker 50ms telemetry throttle, duplicate skip & immediate flush (K=4000 @ 30 FPS) ... ');
  try {
    const K = 4000;
    const chunkSize = 8;
    const fileId = 0x11223344;
    const frameIntervalMs = 1000 / 30; // 33.333ms per packet (30 FPS)
    const worker = createWorkerHarness(1000);

    // Send 4000 systematic packets at 30 FPS plus redundant duplicate packets in between
    const payload = new Uint8Array(chunkSize);
    for (let i = 0; i < K; i++) {
      payload[0] = i & 0xFF;
      const packet = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: i,
        totalBlocksK: K,
        flags: FLAGS.SYSTEMATIC,
        payload
      });
      await worker.send({
        type: 'PROCESS_PACKET',
        payload: { rawBuffer: packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength) }
      });

      // Inject duplicate packet (index 0) every 100 packets after 60ms to ensure no-op skip works even past throttle window
      if (i > 0 && i % 100 === 0 && i < K - 1) {
        worker.advanceTime(60);
        const dupPacket = ProtocolEngine.serializePacket({
          fileId,
          packetIndex: 0,
          totalBlocksK: K,
          flags: FLAGS.SYSTEMATIC,
          payload: new Uint8Array(chunkSize)
        });
        const beforeCount = worker.postedMessages.filter(m => m.msg.type === 'DECODER_PROGRESS').length;
        await worker.send({
          type: 'PROCESS_PACKET',
          payload: { rawBuffer: dupPacket.buffer.slice(dupPacket.byteOffset, dupPacket.byteOffset + dupPacket.byteLength) }
        });
        const afterCount = worker.postedMessages.filter(m => m.msg.type === 'DECODER_PROGRESS').length;
        assert(afterCount === beforeCount, `Duplicate degree-0 packet at i=${i} must not post DECODER_PROGRESS`);
      }

      worker.advanceTime(frameIntervalMs);
    }

    const progressMsgs = worker.postedMessages.filter(m => m.msg.type === 'DECODER_PROGRESS');
    assert(progressMsgs.length > 0, 'Expected DECODER_PROGRESS messages');

    // First resolved packet must emit immediately at t=1000
    assert(progressMsgs[0].time === 1000, `First resolved packet should emit immediately at t=1000, got ${progressMsgs[0].time}`);
    assert(progressMsgs[0].msg.payload.resolvedCount === 1, 'First progress message should have resolvedCount=1');

    // Completion packet must emit immediately even if < 50ms since previous post
    const lastProgress = progressMsgs[progressMsgs.length - 1];
    assert(lastProgress.msg.payload.isComplete === true, 'Final DECODER_PROGRESS must have isComplete=true');
    assert(lastProgress.msg.payload.resolvedCount === K, `Final DECODER_PROGRESS must have resolvedCount=${K}`);

    // All non-final intervals must be >= 50ms
    for (let j = 1; j < progressMsgs.length - 1; j++) {
      const dt = progressMsgs[j].time - progressMsgs[j - 1].time;
      assert(dt >= 50, `Progress interval at index ${j} was ${dt.toFixed(2)}ms (< 50ms)`);
    }

    // Verify telemetry post rate is at most 20/sec (<= totalDurationSec * 20 + 2 for first & final flush)
    const totalDurationSec = (lastProgress.time - progressMsgs[0].time) / 1000;
    const maxAllowedPosts = Math.ceil(totalDurationSec * 20) + 2;
    assert(
      progressMsgs.length <= maxAllowedPosts,
      `Expected <= ${maxAllowedPosts} progress posts over ${totalDurationSec.toFixed(1)}s, got ${progressMsgs.length}`
    );

    // Verify DECODER_PROGRESS payload schema compatibility
    const sample = progressMsgs[0].msg.payload;
    for (const key of ['fileId', 'resolvedCount', 'totalBlocksK', 'rank', 'progressRatio', 'packetsReceived', 'isComplete']) {
      assert(key in sample, `Missing required payload field: ${key}`);
    }

    console.log(`✅ PASSED (${progressMsgs.length} posts for K=${K}, reduced from ${K + 39})`);
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: RAF coalescing of multiple DECODER_PROGRESS messages
  process.stdout.write('• Testing: Main-thread requestAnimationFrame coalescing of DECODER_PROGRESS ... ');
  try {
    const h = createAppHarness();
    h.app._initConstellationResizeObserver();
    h.triggerResizeObserver(600, 240);

    h.app._handleRxWorkerMessage({
      type: 'MANIFEST_ACQUIRED',
      payload: { fileName: 'test.bin', fileSize: 38000, totalBlocksK: 100, chunkSize: 380 }
    });
    h.resetStats();

    // Send 5 progress messages before the next animation frame
    for (let r = 10; r <= 50; r += 10) {
      h.app._handleRxWorkerMessage({
        type: 'DECODER_PROGRESS',
        payload: { fileId: 1, resolvedCount: r, totalBlocksK: 100, rank: r, progressRatio: r / 100, packetsReceived: r, isComplete: false }
      });
    }

    assert(h.stats.rafScheduledCount === 1, `Expected 1 RAF scheduled for 5 coalesced updates, got ${h.stats.rafScheduledCount}`);
    assert(h.stats.fillRectCalls === 0, 'No canvas drawing should happen before RAF callback runs');

    h.flushRaf();
    assert(h.elements.rxTelemetrySolved.textContent === '50 / 100 (50%)', `Unexpected telemetry text: ${h.elements.rxTelemetrySolved.textContent}`);
    assert(h.stats.fillRectCalls === 50, `Expected 50 incremental fillRect calls, got ${h.stats.fillRectCalls}`);

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Full K=4000 transfer O(K) loop iterations, 2*K fillRect calls, zero steady-state layout reads & canvas resets
  process.stdout.write('• Testing: K=4000 full transfer (K marking iterations, 2*K fillRect, 0 steady-state layout/resets) ... ');
  try {
    const K = 4000;
    const h = createAppHarness({ initialWidth: 640, initialHeight: 240 });
    h.app._initConstellationResizeObserver();
    h.triggerResizeObserver(640, 240);

    // Manifest acquired -> draws initial K pending cells
    h.app._handleRxWorkerMessage({
      type: 'MANIFEST_ACQUIRED',
      payload: { fileName: 'large.bin', fileSize: K * 380, totalBlocksK: K, chunkSize: 380 }
    });

    assert(h.stats.fillRectCalls === K, `Manifest initial draw should invoke fillRect ${K} times, got ${h.stats.fillRectCalls}`);
    assert(h.stats.fillRectByColor['#1c2128'] === K, `Expected ${K} pending cells (#1c2128)`);

    // Wrap rxBlockMap with Proxy to count exact marking writes during steady-state reception
    let blockMapWrites = 0;
    const rawBlockMap = h.app.rxBlockMap;
    h.app.rxBlockMap = new Proxy(rawBlockMap, {
      set(target, prop, value) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          blockMapWrites++;
        }
        target[prop] = value;
        return true;
      },
      get(target, prop) {
        const val = target[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    const initialFillRects = h.stats.fillRectCalls;
    h.resetStats();

    // Simulate steady-state throttled progress updates (20 updates/sec => ~2 blocks/update for 2000 frames)
    for (let r = 2; r <= K; r += 2) {
      h.app._handleRxWorkerMessage({
        type: 'DECODER_PROGRESS',
        payload: {
          fileId: 1,
          resolvedCount: r,
          totalBlocksK: K,
          rank: r,
          progressRatio: r / K,
          packetsReceived: r,
          isComplete: r === K
        }
      });
      h.flushRaf();
    }

    const totalFillRects = initialFillRects + h.stats.fillRectCalls;

    assert(h.stats.clientWidthReads === 0, `Expected 0 steady-state clientWidth reads, got ${h.stats.clientWidthReads}`);
    assert(h.stats.clientHeightReads === 0, `Expected 0 steady-state clientHeight reads, got ${h.stats.clientHeightReads}`);
    assert(h.stats.canvasWidthSets === 0, `Expected 0 steady-state canvas.width assignments, got ${h.stats.canvasWidthSets}`);
    assert(h.stats.canvasHeightSets === 0, `Expected 0 steady-state canvas.height assignments, got ${h.stats.canvasHeightSets}`);
    assert(h.stats.clearRectCalls === 0, `Expected 0 steady-state clearRect calls, got ${h.stats.clearRectCalls}`);
    assert(blockMapWrites === K, `Expected exactly ${K} rxBlockMap writes, got ${blockMapWrites}`);
    assert(h.stats.fillRectCalls === K, `Expected exactly ${K} incremental fillRect calls, got ${h.stats.fillRectCalls}`);
    assert(h.stats.fillRectByColor['#39ff14'] === K, `Expected ${K} resolved cells (#39ff14), got ${h.stats.fillRectByColor['#39ff14']}`);
    assert(totalFillRects === 2 * K, `Expected total fillRect calls = 2*K (${2 * K}), got ${totalFillRects}`);

    console.log(`✅ PASSED (${blockMapWrites} writes, ${totalFillRects} total fillRects, 0 layout reads/resets)`);
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: ResizeObserver, window resize, language toggle, and new transfer trigger full repaint
  process.stdout.write('• Testing: Full repaint on ResizeObserver, window resize, language toggle & new transfer ... ');
  try {
    const K = 200;
    const h = createAppHarness({ initialWidth: 400, initialHeight: 200 });
    h.app._initConstellationResizeObserver();
    h.app._bindI18nButtons();
    h.triggerResizeObserver(400, 200);

    h.app._handleRxWorkerMessage({
      type: 'MANIFEST_ACQUIRED',
      payload: { fileName: 'mid.bin', fileSize: K * 380, totalBlocksK: K, chunkSize: 380 }
    });
    h.app._handleRxWorkerMessage({
      type: 'DECODER_PROGRESS',
      payload: { fileId: 1, resolvedCount: 80, totalBlocksK: K, rank: 80, progressRatio: 0.4, packetsReceived: 80, isComplete: false }
    });
    h.flushRaf();

    // 1. ResizeObserver triggers full repaint with 80 resolved + 120 pending at new dimensions
    h.resetStats();
    h.triggerResizeObserver(800, 300);
    assert(h.stats.canvasWidthSets === 1 && h.stats.canvasHeightSets === 1, 'ResizeObserver should update canvas backing store once');
    assert(h.stats.clearRectCalls === 1, 'ResizeObserver should clearRect once');
    assert(h.stats.fillRectCalls === K, `ResizeObserver should repaint all ${K} cells, got ${h.stats.fillRectCalls}`);
    assert(h.stats.fillRectByColor['#39ff14'] === 80, `Expected 80 resolved cells after resize, got ${h.stats.fillRectByColor['#39ff14']}`);
    assert(h.stats.fillRectByColor['#1c2128'] === 120, `Expected 120 pending cells after resize, got ${h.stats.fillRectByColor['#1c2128']}`);

    // 2. Window resize fallback also repaints accurately
    h.resetStats();
    h.triggerWindowResize(500, 250);
    assert(h.stats.canvasWidthSets === 1 && h.stats.canvasHeightSets === 1, 'Window resize should update canvas dimensions once');
    assert(h.stats.fillRectCalls === K, `Window resize should repaint all ${K} cells, got ${h.stats.fillRectCalls}`);

    // 3. Language toggle button triggers full repaint without resizing canvas
    h.resetStats();
    h.elements.langToggleBtn.listeners.click();
    assert(h.stats.canvasWidthSets === 0 && h.stats.canvasHeightSets === 0, 'Language toggle should not reset canvas dimensions');
    assert(h.stats.fillRectCalls === K, `Language toggle should repaint all ${K} cells, got ${h.stats.fillRectCalls}`);
    assert(h.stats.fillRectByColor['#39ff14'] === 80, 'Language toggle must preserve 80 resolved cells');
    assert(h.stats.fillRectByColor['#1c2128'] === 120, 'Language toggle must preserve 120 pending cells');

    // 4. Subsequent incremental progress after resize/lang toggle draws only delta (80 -> 100 = 20 cells)
    h.resetStats();
    h.app._handleRxWorkerMessage({
      type: 'DECODER_PROGRESS',
      payload: { fileId: 1, resolvedCount: 100, totalBlocksK: K, rank: 100, progressRatio: 0.5, packetsReceived: 100, isComplete: false }
    });
    h.flushRaf();
    assert(h.stats.fillRectCalls === 20, `Expected 20 delta cells after full repaint, got ${h.stats.fillRectCalls}`);

    // 5. New transfer with different totalBlocksK resets cursor and repaints
    h.resetStats();
    h.app._handleRxWorkerMessage({
      type: 'DECODER_PROGRESS',
      payload: { fileId: 2, resolvedCount: 5, totalBlocksK: 50, rank: 5, progressRatio: 0.1, packetsReceived: 5, isComplete: false }
    });
    h.flushRaf();
    assert(h.stats.fillRectCalls === 50, `New totalBlocksK should trigger full repaint of 50 cells, got ${h.stats.fillRectCalls}`);
    assert(h.stats.fillRectByColor['#39ff14'] === 5, 'New transfer should show 5 resolved cells');
    assert(h.stats.fillRectByColor['#1c2128'] === 45, 'New transfer should show 45 pending cells');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests();
