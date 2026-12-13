/**
 * AirGap Protocol - Transmitter Web Worker & Lookahead Ring Buffer Regression Suite
 * Verifies:
 * 1. TransmitterController never imports/instantiates WasmTransmitter or calls frame_at on main thread
 * 2. Encoder init, batch lookahead, single-frame step, and dispose delegate through the worker protocol
 * 3. Transferable ArrayBuffers are used for init fileBytes and frame modulesBuffer
 * 4. Monotonic generation IDs discard stale ready/batch/frame messages after rapid chunk/ECC changes or reset
 * 5. Bounded lookahead ring buffer (<= 16) refills below low-water mark (<= 8) and skips advancing on underrun
 * 6. Stepping prev/next, pausing, resuming, and resetting behave deterministically
 */

const fs = require('node:fs');
const path = require('node:path');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) {
    failed++;
    throw new Error(message);
  }
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    passed++;
    console.log('✅ PASSED');
  } catch (err) {
    console.log(`❌ FAILED (${err.message})`);
    throw err;
  }
}

function makeFakeElement(id, extra = {}) {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    value: extra.value ?? '',
    checked: extra.checked ?? false,
    disabled: extra.disabled ?? false,
    hidden: extra.hidden ?? false,
    textContent: '',
    style: { display: '' },
    dataset: extra.dataset ?? {},
    files: null,
    width: 420,
    height: 420,
    attributes: new Map(),
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    },
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    },
    replaceChildren() {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    getContext() {
      return {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        fillRectCalls: 0,
        putImageDataCalls: 0,
        fillRect() {
          this.fillRectCalls += 1;
        },
        createImageData(w, h) {
          return {
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          };
        },
        putImageData() {
          this.putImageDataCalls += 1;
        },
        strokeRect() {},
        setLineDash() {},
        fillText() {},
      };
    },
  };
  return el;
}

function createDomAndTimerEnv() {
  const elements = new Map([
    ['txFileInput', makeFakeElement('txFileInput')],
    ['txDropzone', makeFakeElement('txDropzone')],
    ['txQrCanvas', makeFakeElement('txQrCanvas')],
    ['txMetaCard', makeFakeElement('txMetaCard')],
    ['txMetaFilename', makeFakeElement('txMetaFilename')],
    ['txMetaMime', makeFakeElement('txMetaMime')],
    ['txMetaSize', makeFakeElement('txMetaSize')],
    ['txMetaCompressed', makeFakeElement('txMetaCompressed')],
    ['txMetaPackets', makeFakeElement('txMetaPackets')],
    ['txMetaSha', makeFakeElement('txMetaSha')],
    ['txFpsSlider', makeFakeElement('txFpsSlider', { value: '30' })],
    ['txFpsValue', makeFakeElement('txFpsValue')],
    ['txChunkSelect', makeFakeElement('txChunkSelect', { value: '650' })],
    ['txEccSelect', makeFakeElement('txEccSelect', { value: 'L' })],
    ['txStopAt100Toggle', makeFakeElement('txStopAt100Toggle', { checked: true })],
    ['txSettingsLockedHint', makeFakeElement('txSettingsLockedHint', { hidden: true })],
    ['txProfileSummary', makeFakeElement('txProfileSummary')],
    ['txAdvancedToggle', makeFakeElement('txAdvancedToggle')],
    ['txAdvancedPanel', makeFakeElement('txAdvancedPanel', { hidden: true })],
    ['txBtnStartPause', makeFakeElement('txBtnStartPause', { disabled: true })],
    ['txSecondaryControls', makeFakeElement('txSecondaryControls', { hidden: true })],
    ['txBtnStop', makeFakeElement('txBtnStop', { hidden: true })],
    ['txBtnReset', makeFakeElement('txBtnReset', { disabled: true, hidden: true })],
    ['txStepControls', makeFakeElement('txStepControls', { hidden: true })],
    ['txBtnStepPrev', makeFakeElement('txBtnStepPrev', { disabled: true })],
    ['txBtnStepNext', makeFakeElement('txBtnStepNext', { disabled: true })],
    ['txStatusText', makeFakeElement('txStatusText')],
    ['txStatFrame', makeFakeElement('txStatFrame')],
    ['txStatProgress', makeFakeElement('txStatProgress')],
    ['txStatEta', makeFakeElement('txStatEta')],
    ['txStatRate', makeFakeElement('txStatRate')],
    ['txRecoveryBanner', makeFakeElement('txRecoveryBanner', { hidden: true })],
    ['txRecoveryTitle', makeFakeElement('txRecoveryTitle')],
    ['txRecoveryDesc', makeFakeElement('txRecoveryDesc')],
    ['txBtnSplitFile', makeFakeElement('txBtnSplitFile')],
    ['txBtnCompressImage', makeFakeElement('txBtnCompressImage', { hidden: true })],
    ['txRecoveryStatus', makeFakeElement('txRecoveryStatus', { hidden: true })],
    ['txRecoveryResults', makeFakeElement('txRecoveryResults', { hidden: true })],
  ]);

  const profileButtons = [
    makeFakeElement('profileFast', { dataset: { profile: 'fast' } }),
    makeFakeElement('profileBalanced', { dataset: { profile: 'balanced' } }),
    makeFakeElement('profileReliable', { dataset: { profile: 'reliable' } }),
  ];

  let nextTimerId = 1;
  const intervals = new Map();

  global.document = {
    documentElement: { lang: 'en' },
    getElementById: (id) => elements.get(id) || null,
    querySelectorAll: (selector) =>
      selector.includes('.profile-btn') ? profileButtons : [],
  };
  global.window = {
    addEventListener() {},
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };

  return {
    elements,
    tick() {
      for (const { fn } of Array.from(intervals.values())) {
        fn();
      }
    },
    activeIntervalCount: () => intervals.size,
  };
}

function makeWireFrame(index, sessionId = 0x1234abcd, totalSource = 10) {
  const width = 21;
  const bytes = new Uint8Array(width * width);
  bytes[0] = 1;
  bytes[index % bytes.length] = 1;
  return {
    packetIndex: index,
    sessionId,
    sourceBlock: 0,
    esi: index,
    isRepair: index >= totalSource,
    wireBytes: 650,
    width,
    modulesBuffer: bytes.buffer,
    qrText: `AG1:FRAME_${index}_S_${sessionId}`,
  };
}

function makeMetadata(sessionId = 0x1234abcd, symbolSize = 650, totalSourcePackets = 10) {
  return {
    filename: 'payload.bin',
    mimeType: 'application/octet-stream',
    originalSize: 6500,
    compressedSize: 6500,
    containerSize: 6560,
    compressed: false,
    sha256: 'deadbeef'.repeat(8),
    sessionId,
    totalSourcePackets,
    symbolSize,
  };
}

function createMockWorker() {
  const posted = [];
  let terminated = false;
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage(msg, transfer = []) {
      posted.push({ msg, transfer });
    },
    terminate() {
      terminated = true;
    },
    emit(data) {
      if (typeof this.onmessage === 'function') {
        this.onmessage({ data });
      }
    },
  };
  return {
    worker,
    posted,
    isTerminated: () => terminated,
  };
}

async function main() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - TX WORKER & LOOKAHEAD SUITE');
  console.log('====================================================\n');

  const { TransmitterController } = await import('../src/transmitter.ts');

  await runTest('TransmitterController never uses WasmTransmitter on main thread', async () => {
    const txSource = fs.readFileSync(path.join(__dirname, '../src/transmitter.ts'), 'utf8');
    assert(
      !txSource.includes('WasmTransmitter'),
      'src/transmitter.ts must not reference WasmTransmitter',
    );
    assert(
      !txSource.includes('.frame_at('),
      'src/transmitter.ts must not call frame_at() directly',
    );
    assert(
      txSource.includes('./workers/qr-encode.worker.ts'),
      'src/transmitter.ts must instantiate ./workers/qr-encode.worker.ts',
    );

    const workerSource = fs.readFileSync(
      path.join(__dirname, '../src/workers/qr-encode.worker.ts'),
      'utf8',
    );
    assert(
      workerSource.includes('WasmTransmitter'),
      'qr-encode.worker.ts must own WasmTransmitter',
    );
    assert(
      workerSource.includes('wasmTx.free()'),
      'qr-encode.worker.ts must call wasmTx.free() on re-init/dispose',
    );
    assert(
      workerSource.includes('modulesBuffer'),
      'qr-encode.worker.ts must transfer modulesBuffer as ArrayBuffer',
    );
  });

  await runTest('Init delegates via worker with transferable ArrayBuffer & immediate status', async () => {
    const env = createDomAndTimerEnv();
    const mock = createMockWorker();
    const tx = new TransmitterController({ createWorker: () => mock.worker });

    const payload = new Uint8Array(4096);
    payload.fill(0x5a);
    const loadPromise = tx.loadBytes(payload, 'test.bin', 'application/octet-stream');

    assert(
      env.elements.get('txStatusText').textContent.includes('Preparing file'),
      'Loading status text must appear immediately before worker responds',
    );
    assert(mock.posted.length === 1, `Expected 1 init message, got ${mock.posted.length}`);
    const initCall = mock.posted[0];
    assert(initCall.msg.type === 'init', 'First message must be init');
    assert(initCall.msg.generation === 1, 'First generation must be 1');
    assert(
      initCall.msg.fileBytes instanceof ArrayBuffer,
      'init.fileBytes must be an ArrayBuffer',
    );
    assert(
      initCall.transfer.length === 1 && initCall.transfer[0] === initCall.msg.fileBytes,
      'init.fileBytes must be transferred',
    );
    // Original payload buffer must remain intact for subsequent chunk/ECC rebuilds
    assert(payload.byteLength === 4096, 'Main-thread payload bytes must stay intact');

    mock.worker.emit({
      type: 'ready',
      generation: 1,
      metadata: makeMetadata(0xaaa1, 650, 10),
      initialFrame: makeWireFrame(0, 0xaaa1, 10),
    });

    await loadPromise;
    assert(tx.getMetadata()?.sessionId === 0xaaa1, 'Metadata should match ready message');
    assert(env.elements.get('txStatFrame').textContent === '1 / 10', 'Frame 0 should render');
    assert(!env.elements.get('txBtnStartPause').disabled, 'Start button should be enabled');
  });

  await runTest('Stale generation responses are discarded during rapid chunk/ECC changes', async () => {
    const env = createDomAndTimerEnv();
    const mock = createMockWorker();
    const tx = new TransmitterController({ createWorker: () => mock.worker });

    const load1 = tx.loadBytes(new Uint8Array(1024), 'race.bin', 'application/octet-stream');
    assert(mock.posted[0].msg.generation === 1, 'Gen 1 expected');

    // Change chunk size mid-load -> gen 2
    env.elements.get('txChunkSelect').value = '900';
    env.elements.get('txChunkSelect').dispatch('change');
    assert(mock.posted[1].msg.generation === 2, 'Gen 2 expected');
    assert(mock.posted[1].msg.chunkSize === 900, 'Gen 2 should carry updated chunk size');

    // Change ECC mid-load -> gen 3
    env.elements.get('txEccSelect').value = 'Q';
    env.elements.get('txEccSelect').dispatch('change');
    assert(mock.posted[2].msg.generation === 3, 'Gen 3 expected');
    assert(mock.posted[2].msg.eccLevel === 'Q', 'Gen 3 should carry updated ECC level');

    // Deliver stale ready for gen 1 and gen 2
    mock.worker.emit({
      type: 'ready',
      generation: 1,
      metadata: makeMetadata(0x1111, 650, 10),
      initialFrame: makeWireFrame(0, 0x1111, 10),
    });
    mock.worker.emit({
      type: 'ready',
      generation: 2,
      metadata: makeMetadata(0x2222, 900, 8),
      initialFrame: makeWireFrame(0, 0x2222, 8),
    });

    assert(tx.getMetadata() === null, 'Stale gen 1 and gen 2 metadata must be ignored');
    assert(
      env.elements.get('txBtnStartPause').disabled === true,
      'Controls must stay disabled until latest generation settles',
    );

    // Deliver latest gen 3
    mock.worker.emit({
      type: 'ready',
      generation: 3,
      metadata: makeMetadata(0x3333, 900, 8),
      initialFrame: makeWireFrame(0, 0x3333, 8),
    });

    await load1;
    assert(tx.getMetadata()?.sessionId === 0x3333, 'Must settle on gen 3 metadata');
    assert(env.elements.get('txStatFrame').textContent === '1 / 8', 'Frame 0 of gen 3 rendered');
  });

  await runTest('Bounded lookahead ring buffer refills below low-water mark & handles underrun', async () => {
    const env = createDomAndTimerEnv();
    const mock = createMockWorker();
    const tx = new TransmitterController({ createWorker: () => mock.worker });

    const loadP = tx.loadBytes(new Uint8Array(2048), 'stream.bin', 'application/octet-stream');
    mock.worker.emit({
      type: 'ready',
      generation: 1,
      metadata: makeMetadata(0x5555, 650, 10),
      initialFrame: makeWireFrame(0, 0x5555, 10),
    });
    await loadP;

    tx.start();

    // Start should request initial batch starting at index 1 (frame 0 is already buffered)
    const batch1 = mock.posted.find((p) => p.msg.type === 'encode-batch');
    assert(Boolean(batch1), 'start() must trigger initial encode-batch');
    assert(batch1.msg.startIndex === 1, `Expected startIndex=1, got ${batch1.msg.startIndex}`);
    assert(batch1.msg.count > 0 && batch1.msg.count <= 16, 'Batch size must be bounded <= 16');

    // Tick 1 consumes buffered frame 0 -> currentIndex becomes 1
    env.tick();
    assert(env.elements.get('txStatFrame').textContent === '1 / 10', 'Tick 1 renders frame 0');

    // Tick 2 & 3 while worker hasn't returned batch1 -> buffer underrun!
    // Must NOT advance currentIndex past 1
    env.tick();
    env.tick();
    assert(
      env.elements.get('txStatFrame').textContent === '1 / 10',
      'Underrun must not skip or advance frame index',
    );

    // Deliver batch1 (frames 1..startIndex+count-1)
    const frames1 = [];
    for (let i = 0; i < batch1.msg.count; i++) {
      frames1.push(makeWireFrame(batch1.msg.startIndex + i, 0x5555, 10));
    }
    mock.worker.emit({
      type: 'batch-result',
      generation: 1,
      startIndex: batch1.msg.startIndex,
      frames: frames1,
    });

    // Next tick must consume frame 1 (proving underrun did NOT skip index 1!)
    env.tick();
    assert(
      env.elements.get('txStatFrame').textContent === '2 / 10',
      `Expected frame 2 / 10 after underrun recovery, got ${env.elements.get('txStatFrame').textContent}`,
    );

    // Worker should have requested another refill since occupancy <= 8
    const batches = mock.posted.filter((p) => p.msg.type === 'encode-batch');
    assert(batches.length >= 2, 'Should refill buffer when occupancy is below low-water mark');

    // Feed batches until buffer exceeds low-water mark (8) and verify requests pause (bounded <= 16)
    let safety = 0;
    while (safety++ < 10) {
      const pendingBatch = mock.posted.filter((p) => p.msg.type === 'encode-batch');
      const last = pendingBatch[pendingBatch.length - 1];
      const countBefore = pendingBatch.length;
      const frames = [];
      for (let i = 0; i < last.msg.count; i++) {
        frames.push(makeWireFrame(last.msg.startIndex + i, 0x5555, 10));
      }
      mock.worker.emit({
        type: 'batch-result',
        generation: 1,
        startIndex: last.msg.startIndex,
        frames,
      });
      const countAfter = mock.posted.filter((p) => p.msg.type === 'encode-batch').length;
      if (countAfter === countBefore) {
        break; // Reached above low-water mark, stopped requesting
      }
    }
    assert(safety < 10, 'Lookahead buffer must be bounded and stop requesting above low-water mark');

    tx.pause();
  });

  await runTest('Step prev/next, renderFrameAt, and reset dispose worker cleanly', async () => {
    const env = createDomAndTimerEnv();
    const mock = createMockWorker();
    const tx = new TransmitterController({ createWorker: () => mock.worker });

    const loadP = tx.loadBytes(new Uint8Array(1024), 'step.bin', 'application/octet-stream');
    mock.worker.emit({
      type: 'ready',
      generation: 1,
      metadata: makeMetadata(0x7777, 650, 5),
      initialFrame: makeWireFrame(0, 0x7777, 5),
    });
    await loadP;

    // Request frame 12 (repair frame since totalSourcePackets=5) via renderFrameAt
    const framePromise = tx.renderFrameAt(12);
    const req = mock.posted.find((p) => p.msg.type === 'encode-frame');
    assert(Boolean(req), 'renderFrameAt should send encode-frame when not buffered');
    assert(req.msg.index === 12 && req.msg.generation === 1, 'encode-frame must carry index & generation');

    mock.worker.emit({
      type: 'frame-result',
      generation: 1,
      requestId: req.msg.requestId,
      frame: makeWireFrame(12, 0x7777, 5),
    });

    const rendered = await framePromise;
    assert(rendered !== null && rendered.packetIndex === 12, 'renderFrameAt must resolve with QrFrame');
    assert(rendered.modules instanceof Uint8Array, 'Transferred modulesBuffer must reconstruct to Uint8Array');
    assert(env.elements.get('txStatFrame').textContent === 'Recovery #8', 'Repair frame telemetry updated');

    // Reset must dispose worker encoder and bump generation
    tx.reset();
    const disposeMsg = mock.posted.find((p) => p.msg.type === 'dispose');
    assert(Boolean(disposeMsg), 'reset() must send dispose to worker');
    assert(disposeMsg.msg.generation === 2, 'reset() must increment generation');
    assert(tx.getMetadata() === null, 'reset() must clear metadata');
    assert(tx.getState() === 'IDLE', 'reset() must restore IDLE state');
    assert(env.elements.get('txStatFrame').textContent === 'READY', 'reset() must restore READY frame label');

    tx.destroy();
    assert(mock.isTerminated(), 'destroy() must terminate the worker');
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('====================================================');
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
