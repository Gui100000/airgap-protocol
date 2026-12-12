/**
 * AirGap Protocol - Transmitter Input Handler & Notice Test Suite
 * Verifies:
 * 1. Same-file reselection resets fileInput.value on change and reloads the file
 * 2. Multi-file drop loads the first file and preserves the multi-file notice after encoder init
 * 3. Empty drop (0 files) shows an inline notice in #txStatusText
 * 4. Active-stream paste guard blocks overwrites, keeps playback running, and shows a pause-first notice
 * 5. Inactive TX panel ignores paste events
 * 6. Multi-file paste loads the first file and preserves the multi-file notice
 * 7. Unsupported clipboard paste (no file and empty text/plain) shows an inline notice
 * 8. Encoder error path shows "Encoder error: ..." cleanly without appending statusNote
 * 9. index.html clarifies single-file limit in #txDropzone and marks #txStatusText as a polite live region
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function createMockFile(name, content, type = 'text/plain') {
  const bytes = new TextEncoder().encode(content);
  return {
    name,
    type,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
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
  };
}

function createMockElement(extra = {}) {
  const listeners = new Map();
  return {
    textContent: '',
    value: '',
    disabled: false,
    style: {},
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
    ...extra,
  };
}

function loadTransmitterModule(wasmMock) {
  const srcPath = path.join(__dirname, '../src/transmitter.ts');
  const source = fs.readFileSync(srcPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: srcPath,
  });

  const moduleObj = { exports: {} };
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

  const mockDocument = {
    getElementById(id) {
      return elements[id] || null;
    },
  };

  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require(specifier) {
      if (specifier === './wasm-bridge.ts') {
        return wasmMock;
      }
      throw new Error(`Unexpected import: ${specifier}`);
    },
    document: mockDocument,
    window: mockWindow,
    navigator: {},
    TextEncoder,
    Uint8Array,
    Promise,
    Error,
    Number,
    String,
    Math,
    console,
  };

  vm.runInNewContext(transpiled.outputText, sandbox, { filename: srcPath });

  return {
    TransmitterController: moduleObj.exports.TransmitterController,
    elements,
    mockWindow,
    intervals,
  };
}

function createWasmMock({ shouldThrow = null } = {}) {
  const constructed = [];
  let freedCount = 0;

  class MockWasmTransmitter {
    constructor(bytes, name, mime, chunkSize, ecc) {
      if (shouldThrow) {
        throw shouldThrow;
      }
      this.bytes = bytes;
      this.name = name;
      this.mime = mime;
      this.chunkSize = chunkSize;
      this.ecc = ecc;
      constructed.push({
        bytes: new Uint8Array(bytes),
        name,
        mime,
        chunkSize,
        ecc,
      });
    }

    metadata() {
      return {
        filename: this.name,
        mimeType: this.mime,
        originalSize: this.bytes.length,
        compressedSize: this.bytes.length,
        compressed: false,
        totalSourcePackets: 4,
        symbolSize: this.chunkSize,
        sessionId: 0x1a2b,
        sha256: 'a'.repeat(64),
      };
    }

    frame_at(index) {
      return {
        packetIndex: index,
        isRepair: index >= 4,
        width: 21,
        wireBytes: 128,
        modules: new Uint8Array(21 * 21),
      };
    }

    free() {
      freedCount++;
    }
  }

  return {
    constructed,
    getFreedCount: () => freedCount,
    ensureWasmReady: async () => undefined,
    WasmTransmitter: MockWasmTransmitter,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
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

  await runTest('same-file reselection resets fileInput.value and reloads', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements } = loadTransmitterModule(wasm);
    new TransmitterController();

    const fileV1 = createMockFile('report.txt', 'version 1');
    elements.txFileInput.value = 'C:\\fakepath\\report.txt';
    elements.txFileInput.files = [fileV1];
    elements.txFileInput.dispatch('change');
    assert(elements.txFileInput.value === '', 'fileInput.value must be cleared synchronously on change');
    await flushMicrotasks();

    assert(wasm.constructed.length === 1, 'Expected first load to initialize encoder');
    assert(wasm.constructed[0].name === 'report.txt', 'Expected report.txt to load');

    // Reselecting a modified file at the same path
    const fileV2 = createMockFile('report.txt', 'version 2 updated');
    elements.txFileInput.value = 'C:\\fakepath\\report.txt';
    elements.txFileInput.files = [fileV2];
    elements.txFileInput.dispatch('change');
    assert(elements.txFileInput.value === '', 'fileInput.value must be cleared again on second change');
    await flushMicrotasks();

    assert(wasm.constructed.length === 2, 'Expected second load at same path to initialize encoder');
    assert(
      new TextDecoder().decode(wasm.constructed[1].bytes) === 'version 2 updated',
      'Expected updated file bytes to be encoded',
    );
  });

  await runTest('multi-file drop loads first file and preserves notice after encoder init', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements } = loadTransmitterModule(wasm);
    new TransmitterController();

    const f1 = createMockFile('alpha.bin', 'first');
    const f2 = createMockFile('beta.bin', 'second');
    const f3 = createMockFile('gamma.bin', 'third');

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: { files: [f1, f2, f3] },
    });
    await flushMicrotasks();

    assert(wasm.constructed.length === 1, 'Expected only one file to be encoded');
    assert(wasm.constructed[0].name === 'alpha.bin', 'Expected first dropped file to be loaded');
    assert(
      elements.txStatusText.textContent.includes('Ready to stream 4 source blocks'),
      `Expected ready message in status text, got: ${elements.txStatusText.textContent}`,
    );
    assert(
      elements.txStatusText.textContent.includes('Only one file is supported at a time') &&
        elements.txStatusText.textContent.includes('alpha.bin') &&
        elements.txStatusText.textContent.includes('2 other files'),
      `Expected multi-file notice preserved in status text, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('empty drop (0 files) shows inline notice without crashing', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements } = loadTransmitterModule(wasm);
    new TransmitterController();

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: { files: [] },
    });
    await flushMicrotasks();

    assert(wasm.constructed.length === 0, 'Empty drop must not initialize encoder');
    assert(
      elements.txStatusText.textContent.includes('No file detected in drop'),
      `Expected empty-drop notice, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('active-stream paste guard blocks overwrite and shows pause-first notice', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements, mockWindow } = loadTransmitterModule(wasm);
    const tx = new TransmitterController();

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
    await flushMicrotasks();

    assert(wasm.constructed.length === 1, 'Active stream must not be overwritten by paste');
    assert(tx.getMetadata().filename === 'active.txt', 'Active metadata must remain unchanged');
    assert(
      elements.txStatusText.textContent.includes('pause the QR stream before pasting'),
      `Expected pause-first notice, got: ${elements.txStatusText.textContent}`,
    );

    // Ensure renderFrameAt during active playback does not erase the status notice
    tx.renderFrameAt(1);
    assert(
      elements.txStatusText.textContent.includes('pause the QR stream before pasting'),
      'renderFrameAt must not overwrite active-stream paste notice',
    );
    tx.pause();
  });

  await runTest('inactive TX panel ignores paste events', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements, mockWindow } = loadTransmitterModule(wasm);
    new TransmitterController();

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
    await flushMicrotasks();

    assert(wasm.constructed.length === 0, 'Inactive TX panel must ignore paste');
    assert(
      elements.txStatusText.textContent === initialStatus,
      'Inactive TX panel must not mutate txStatusText on paste',
    );
  });

  await runTest('multi-file paste loads first file and preserves notice', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements, mockWindow } = loadTransmitterModule(wasm);
    new TransmitterController();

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
    await flushMicrotasks();

    assert(wasm.constructed.length === 1, 'Expected only first pasted file to load');
    assert(wasm.constructed[0].name === 'clip1.png', 'Expected clip1.png to load');
    assert(
      elements.txStatusText.textContent.includes('Ready to stream 4 source blocks') &&
        elements.txStatusText.textContent.includes('1 other file'),
      `Expected singular multi-file notice preserved on paste, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('unsupported clipboard paste shows inline notice', async () => {
    const wasm = createWasmMock();
    const { TransmitterController, elements, mockWindow } = loadTransmitterModule(wasm);
    new TransmitterController();

    mockWindow.dispatch('paste', {
      clipboardData: {
        files: [],
        getData() {
          return '';
        },
      },
    });
    await flushMicrotasks();

    assert(wasm.constructed.length === 0, 'Unsupported paste must not initialize encoder');
    assert(
      elements.txStatusText.textContent.includes('Clipboard does not contain a supported file or plain text'),
      `Expected unsupported-clipboard notice, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('encoder error path stays clear when WasmTransmitter throws', async () => {
    const wasm = createWasmMock({ shouldThrow: new Error('WASM OOM') });
    const { TransmitterController, elements } = loadTransmitterModule(wasm);
    new TransmitterController();

    elements.txDropzone.dispatch('drop', {
      preventDefault() {},
      dataTransfer: {
        files: [createMockFile('a.bin', 'a'), createMockFile('b.bin', 'b')],
      },
    });
    await flushMicrotasks();

    assert(
      elements.txStatusText.textContent === 'Encoder error: WASM OOM',
      `Expected clean encoder error message, got: ${elements.txStatusText.textContent}`,
    );
  });

  await runTest('index.html clarifies single-file limit and marks #txStatusText as live status', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert(
      html.includes('Drop a single file here') && html.includes('One file at a time'),
      'Expected #txDropzone in index.html to state the single-file limit',
    );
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
