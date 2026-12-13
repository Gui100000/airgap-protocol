/**
 * AirGap Protocol - Transmitter Input Handler & Notice Test Suite
 * Verifies:
 * 1. Same-file reselection resets fileInput.value on change and reloads the file
 * 2. Multi-file drop bundles files into a ZIP archive and initializes the worker encoder
 * 3. Empty drop (0 files) shows an inline notice in #txStatusText
 * 4. Active-stream paste guard blocks overwrites, keeps playback running, and shows a pause-first notice
 * 5. Inactive TX panel ignores paste events
 * 6. Multi-file paste bundles files into a ZIP archive and initializes the worker encoder
 * 7. Unsupported clipboard paste (no file and empty text/plain) shows an inline notice
 * 8. Worker encoder error path shows "Encoder error: ..." cleanly in #txStatusText
 * 9. index.html marks #txStatusText as a polite live status region
 */

const fs = require('node:fs');
const path = require('node:path');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function createMockFile(name, content, type = 'text/plain') {
  return new File([content], name, { type });
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...cls) {
      for (const c of cls) set.add(c);
    },
    remove(...cls) {
      for (const c of cls) set.delete(c);
    },
    contains(c) {
      return set.has(c);
    },
    toggle(c, force) {
      if (force) set.add(c);
      else set.delete(c);
    },
  };
}

function createMockElement(extra = {}) {
  const listeners = new Map();
  return {
    textContent: '',
    value: '',
    disabled: false,
    style: { display: '' },
    dataset: {},
    classList: createClassList(),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const fns = listeners.get(type) || [];
      for (const fn of fns) fn(event);
    },
    querySelector() {
      return null;
    },
    ...extra,
  };
}

function makeWireFrame(index, sessionId = 0x1a2b, totalSource = 4) {
  const width = 21;
  const bytes = new Uint8Array(width * width);
  bytes[0] = 1;
  return {
    packetIndex: index,
    sessionId,
    sourceBlock: 0,
    esi: index,
    isRepair: index >= totalSource,
    wireBytes: 128,
    width,
    modulesBuffer: bytes.buffer,
    qrText: `AG1:FRAME_${index}`,
  };
}

function makeMetadata(filename, mimeType, originalSize, sessionId = 0x1a2b, totalSourcePackets = 4) {
  return {
    filename,
    mimeType,
    originalSize,
    compressedSize: originalSize,
    containerSize: originalSize + 64,
    compressed: false,
    sha256: 'a'.repeat(64),
    sessionId,
    totalSourcePackets,
    symbolSize: 650,
  };
}

function createMockWorker({ autoReady = true } = {}) {
  const posted = [];
  let terminated = false;
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage(msg, transfer = []) {
      const copy = { ...msg };
      if (msg.type === 'init' && msg.fileBytes instanceof ArrayBuffer) {
        copy.bytesCopy = new Uint8Array(msg.fileBytes.slice(0));
      }
      posted.push({ msg: copy, transfer });

      if (autoReady && msg.type === 'init') {
        queueMicrotask(() => {
          worker.emit({
            type: 'ready',
            generation: msg.generation,
            metadata: makeMetadata(msg.filename, msg.mimeType, copy.bytesCopy.byteLength),
            initialFrame: makeWireFrame(0),
          });
        });
      } else if (autoReady && msg.type === 'encode-frame') {
        queueMicrotask(() => {
          worker.emit({
            type: 'frame-result',
            generation: msg.generation,
            requestId: msg.requestId,
            frame: makeWireFrame(msg.index),
          });
        });
      }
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
    getInitCalls: () => posted.filter((p) => p.msg.type === 'init'),
    isTerminated: () => terminated,
  };
}

function createDomEnv() {
  const windowListeners = new Map();
  const intervals = new Map();
  let nextIntervalId = 1;

  const ctx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    fillRect() {},
    createImageData(w, h) {
      return {
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      };
    },
    putImageData() {},
    strokeRect() {},
    setLineDash() {},
    fillText() {},
  };

  const elements = {
    'panel-tx': createMockElement({ classList: createClassList(['tab-panel', 'active']) }),
    txFileInput: createMockElement({ files: [] }),
    txDropzone: createMockElement(),
    txQrCanvas: createMockElement({
      width: 420,
      height: 420,
      getContext() {
        return ctx;
      },
    }),
    txMetaCard: createMockElement(),
    txMetaFilename: createMockElement(),
    txMetaMime: createMockElement(),
    txMetaSize: createMockElement(),
    txMetaCompressed: createMockElement(),
    txMetaPackets: createMockElement(),
    txMetaSha: createMockElement(),
    txFpsSlider: createMockElement({ value: '10' }),
    txFpsValue: createMockElement(),
    txChunkSelect: createMockElement({ value: '650' }),
    txEccSelect: createMockElement({ value: 'L' }),
    txBtnStartPause: createMockElement(),
    txBtnStepPrev: createMockElement(),
    txBtnStepNext: createMockElement(),
    txBtnReset: createMockElement(),
    txStatusText: createMockElement({
      textContent: 'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.',
    }),
    txStatFrame: createMockElement(),
    txStatMode: createMockElement(),
    txStatRate: createMockElement(),
    txStatQrDim: createMockElement(),
  };

  const mockWindow = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const fns = windowListeners.get(type) || [];
      for (const fn of fns) fn(event);
    },
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };

  global.document = {
    getElementById(id) {
      return elements[id] || null;
    },
    createElement() {
      return createMockElement({
        setAttribute() {},
        appendChild() {},
      });
    },
  };
  global.window = mockWindow;

  return { elements, mockWindow, intervals };
}

async function flushAsync() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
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
  }
}

async function main() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - TRANSMITTER INPUT HANDLER SUITE');
  console.log('====================================================\n');

  const { TransmitterController } = await import('../src/transmitter.ts');

  await runTest('same-file reselection resets fileInput.value and reloads', async () => {
    const { elements } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    const fileV1 = createMockFile('report.txt', 'version 1');
    elements.txFileInput.value = 'C:\\fakepath\\report.txt';
    elements.txFileInput.files = [fileV1];
    elements.txFileInput.dispatch('change');
    assert(
      elements.txFileInput.value === '',
      'fileInput.value must be cleared synchronously on change',
    );
    await flushAsync();

    let inits = mock.getInitCalls();
    assert(inits.length === 1, `Expected first load to initialize worker, got ${inits.length}`);
    assert(inits[0].msg.filename === 'report.txt', 'Expected report.txt to load');

    // Reselecting a modified file at the same path
    const fileV2 = createMockFile('report.txt', 'version 2 updated');
    elements.txFileInput.value = 'C:\\fakepath\\report.txt';
    elements.txFileInput.files = [fileV2];
    elements.txFileInput.dispatch('change');
    assert(
      elements.txFileInput.value === '',
      'fileInput.value must be cleared again on second change',
    );
    await flushAsync();

    inits = mock.getInitCalls();
    assert(inits.length === 2, 'Expected second load at same path to initialize worker');
    assert(
      new TextDecoder().decode(inits[1].msg.bytesCopy) === 'version 2 updated',
      'Expected updated file bytes to be encoded',
    );
  });

  await runTest('multi-file drop bundles files into ZIP archive and initializes worker', async () => {
    const { elements } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    const f1 = createMockFile('alpha.bin', 'first');
    const f2 = createMockFile('beta.bin', 'second');
    const f3 = createMockFile('gamma.bin', 'third');

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: { files: [f1, f2, f3] },
    });
    await flushAsync();

    const inits = mock.getInitCalls();
    assert(inits.length === 1, 'Expected one bundled ZIP init call');
    assert(
      inits[0].msg.filename === 'bundle_3_files.zip',
      `Expected bundle_3_files.zip, got ${inits[0].msg.filename}`,
    );
    assert(inits[0].msg.mimeType === 'application/zip', 'Expected application/zip MIME type');
    assert(
      elements.txStatusText.textContent.includes('Ready to stream 4 source blocks'),
      `Expected ready message in status text, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('empty drop (0 files) shows inline notice without crashing', async () => {
    const { elements } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: { files: [] },
    });
    await flushAsync();

    assert(mock.getInitCalls().length === 0, 'Empty drop must not initialize encoder');
    assert(
      elements.txStatusText.textContent.includes('No file detected in drop'),
      `Expected empty-drop notice, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('active-stream paste guard blocks overwrite and shows pause-first notice', async () => {
    const { elements, mockWindow } = createDomEnv();
    const mock = createMockWorker();
    const tx = new TransmitterController({ createWorker: () => mock.worker });

    await tx.loadFile(createMockFile('active.txt', 'streaming payload'));
    tx.start();

    mockWindow.dispatch('paste', {
      clipboardData: {
        files: [createMockFile('intruder.txt', 'overwrite attempt')],
        getData() {
          return 'overwrite text';
        },
      },
    });
    await flushAsync();

    assert(mock.getInitCalls().length === 1, 'Active stream must not be overwritten by paste');
    assert(tx.getMetadata().filename === 'active.txt', 'Active metadata must remain unchanged');
    assert(
      elements.txStatusText.textContent.includes('pause the QR stream before pasting'),
      `Expected pause-first notice, got: ${elements.txStatusText.textContent}`,
    );

    // Ensure renderFrameAt during active playback does not erase the status notice
    await tx.renderFrameAt(1);
    assert(
      elements.txStatusText.textContent.includes('pause the QR stream before pasting'),
      'renderFrameAt must not overwrite active-stream paste notice',
    );
    tx.pause();
  });

  await runTest('inactive TX panel ignores paste events', async () => {
    const { elements, mockWindow } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    const initialStatus = elements.txStatusText.textContent;
    elements['panel-tx'].classList.remove('active');

    mockWindow.dispatch('paste', {
      clipboardData: {
        files: [],
        getData() {
          return '';
        },
      },
    });
    await flushAsync();

    assert(mock.getInitCalls().length === 0, 'Inactive TX panel must ignore paste');
    assert(
      elements.txStatusText.textContent === initialStatus,
      'Inactive TX panel must not mutate txStatusText on paste',
    );
  });

  await runTest('multi-file paste bundles files into ZIP archive and initializes worker', async () => {
    const { elements, mockWindow } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    mockWindow.dispatch('paste', {
      clipboardData: {
        files: [
          createMockFile('clip1.png', 'img1', 'image/png'),
          createMockFile('clip2.png', 'img2', 'image/png'),
        ],
        getData() {
          return '';
        },
      },
    });
    await flushAsync();

    const inits = mock.getInitCalls();
    assert(inits.length === 1, 'Expected one bundled ZIP init call on multi-file paste');
    assert(
      inits[0].msg.filename === 'bundle_2_files.zip',
      `Expected bundle_2_files.zip, got ${inits[0].msg.filename}`,
    );
    assert(
      elements.txStatusText.textContent.includes('Ready to stream 4 source blocks'),
      `Expected ready message on paste, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('unsupported clipboard paste shows inline notice', async () => {
    const { elements, mockWindow } = createDomEnv();
    const mock = createMockWorker();
    new TransmitterController({ createWorker: () => mock.worker });

    mockWindow.dispatch('paste', {
      clipboardData: {
        files: [],
        getData() {
          return '';
        },
      },
    });
    await flushAsync();

    assert(mock.getInitCalls().length === 0, 'Unsupported paste must not initialize encoder');
    assert(
      elements.txStatusText.textContent.includes(
        'Clipboard does not contain a supported file or plain text',
      ),
      `Expected unsupported-clipboard notice, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('worker encoder error path stays clear in #txStatusText', async () => {
    const { elements } = createDomEnv();
    const mock = createMockWorker({ autoReady: false });
    new TransmitterController({ createWorker: () => mock.worker });

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: {
        files: [createMockFile('a.bin', 'a')],
      },
    });
    await flushAsync();

    const inits = mock.getInitCalls();
    assert(inits.length === 1, 'Expected init message posted to worker');
    mock.worker.emit({
      type: 'error',
      generation: inits[0].msg.generation,
      message: 'WASM OOM',
    });

    assert(
      elements.txStatusText.textContent === 'Encoder error: WASM OOM',
      `Expected clean encoder error message, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('index.html marks #txStatusText as a polite live status region', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert(
      /<p[^>]*id="txStatusText"[^>]*role="status"[^>]*aria-live="polite"/.test(html),
      'Expected #txStatusText in index.html to include role="status" and aria-live="polite"',
    );
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
