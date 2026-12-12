/**
 * AirGap Protocol - RX Protocol Bounds & Constellation Downsampling Verification Suite
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  ProtocolEngine,
  FLAGS,
  MIN_BLOCKS_K,
  MAX_BLOCKS_K,
  MIN_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  MAX_TRANSFER_BYTES
} = require('../js/protocol.js');
const { GF2Solver, RobustSolitonDistribution } = require('../js/fountain.js');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passed++;
  } catch (err) {
    console.log(`❌ FAILED: ${err.message}`);
    failed++;
  }
}

function createWorkerHarness() {
  const messages = [];
  const context = {
    console,
    Date,
    Math,
    Uint8Array,
    Uint32Array,
    Float64Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    JSON,
    Number,
    Error,
    RangeError,
    TypeError,
    setTimeout,
    clearTimeout,
    self: null
  };
  context.self = context;
  context.postMessage = (msg) => {
    messages.push(msg);
  };

  vm.createContext(context);

  const root = path.resolve(__dirname, '..');
  for (const rel of ['js/protocol.js', 'js/fountain.js', 'js/worker-decoder.js']) {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(code, context, { filename: rel });
  }

  return {
    context,
    messages,
    clearMessages() {
      messages.length = 0;
    },
    async send(data) {
      await context.self.onmessage({ data });
    }
  };
}

function createAppHarness() {
  const root = path.resolve(__dirname, '..');
  const protocolCode = fs.readFileSync(path.join(root, 'js/protocol.js'), 'utf8');
  const appCode = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');

  const elements = {};
  const getEl = (id) => {
    if (!elements[id]) {
      elements[id] = { textContent: '', classList: { add() {}, remove() {} } };
    }
    return elements[id];
  };

  const fillRectCalls = [];
  const fillStyles = [];
  const canvasCtx = {
    fillStyle: '',
    clearRect() {},
    fillRect(x, y, w, h) {
      fillRectCalls.push({ x, y, w, h, fillStyle: this.fillStyle });
      fillStyles.push(this.fillStyle);
    }
  };
  const canvasEl = {
    clientWidth: 640,
    clientHeight: 240,
    width: 640,
    height: 240,
    getContext() {
      return canvasCtx;
    }
  };
  elements.rxConstellationCanvas = canvasEl;

  const warnings = [];
  const context = {
    console,
    Date,
    Math,
    Uint8Array,
    Uint32Array,
    Float64Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    JSON,
    Number,
    Error,
    addEventListener() {},
    window: null,
    document: {
      addEventListener() {},
      getElementById: getEl,
      querySelectorAll() { return []; }
    },
    Logger: {
      warn(tag, msg) { warnings.push({ tag, msg }); },
      success() {},
      error() {},
      info() {}
    },
    AirgapUtilities: {
      formatBytes(n) { return `${n} B`; }
    }
  };
  context.window = context;

  vm.createContext(context);
  vm.runInContext(protocolCode, context, { filename: 'js/protocol.js' });
  vm.runInContext(appCode, context, { filename: 'js/app.js' });

  const AirgapApp = vm.runInContext('AirgapApp', context);
  const app = Object.create(AirgapApp.prototype);
  app.rxMeta = null;
  app.rxBlockMap = null;
  app.rxDroppedCount = 0;
  app.rxStartTime = Date.now() - 1000;
  app.rxPacketsHistory = [];

  return { app, fillRectCalls, fillStyles, warnings, elements, canvasEl };
}

async function main() {
  console.log('====================================================');
  console.log('🛡️  AIRGAP PROTOCOL - RX BOUNDS & RENDERING SUITE');
  console.log('====================================================\n');

  await runTest('Shared protocol limit constants are exported', () => {
    assert(MIN_BLOCKS_K === 1, `Expected MIN_BLOCKS_K=1, got ${MIN_BLOCKS_K}`);
    assert(MAX_BLOCKS_K === 65536, `Expected MAX_BLOCKS_K=65536, got ${MAX_BLOCKS_K}`);
    assert(MIN_CHUNK_SIZE === 1, `Expected MIN_CHUNK_SIZE=1, got ${MIN_CHUNK_SIZE}`);
    assert(MAX_CHUNK_SIZE === 4096, `Expected MAX_CHUNK_SIZE=4096, got ${MAX_CHUNK_SIZE}`);
    assert(MAX_TRANSFER_BYTES === 64 * 1024 * 1024, `Expected MAX_TRANSFER_BYTES=64MB, got ${MAX_TRANSFER_BYTES}`);
  });

  await runTest('deserializePacket rejects totalBlocksK = 0, 2000000, 0x7fffffff and oversized/zero payloads', () => {
    const samplePayload = new Uint8Array([0x41, 0x42, 0x43, 0x44]);

    for (const badK of [0, MAX_BLOCKS_K + 1, 2000000, 0x7fffffff]) {
      const pkt = ProtocolEngine.serializePacket({
        fileId: 0x11111111,
        packetIndex: 0,
        totalBlocksK: badK,
        flags: FLAGS.SYSTEMATIC,
        payload: samplePayload
      });
      assert(ProtocolEngine.deserializePacket(pkt) === null, `Expected null for totalBlocksK=${badK}`);
    }

    const emptyDataPkt = ProtocolEngine.serializePacket({
      fileId: 0x11111111,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array(0)
    });
    assert(ProtocolEngine.deserializePacket(emptyDataPkt) === null, 'Expected null for zero-length data payload');

    const oversizedChunkPkt = ProtocolEngine.serializePacket({
      fileId: 0x11111111,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array(MAX_CHUNK_SIZE + 1)
    });
    assert(ProtocolEngine.deserializePacket(oversizedChunkPkt) === null, 'Expected null for chunk > MAX_CHUNK_SIZE');

    // totalBlocksK * payloadLen > MAX_TRANSFER_BYTES (65536 * 2048 = 128 MB > 64 MB)
    const oversizedTransferPkt = ProtocolEngine.serializePacket({
      fileId: 0x11111111,
      packetIndex: 0,
      totalBlocksK: MAX_BLOCKS_K,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array(2048)
    });
    assert(ProtocolEngine.deserializePacket(oversizedTransferPkt) === null, 'Expected null for total transfer > MAX_TRANSFER_BYTES');

    // Valid packet still parses
    const validPkt = ProtocolEngine.serializePacket({
      fileId: 0x11111111,
      packetIndex: 0,
      totalBlocksK: 10,
      flags: FLAGS.SYSTEMATIC,
      payload: samplePayload
    });
    const parsed = ProtocolEngine.deserializePacket(validPkt);
    assert(parsed !== null && parsed.totalBlocksK === 10 && parsed.payloadLen === 4, 'Expected valid packet to deserialize');
  });

  await runTest('deserializeManifest rejects invalid k, c, s, o fields and oversized transfers', () => {
    const base = {
      n: 'test.bin',
      s: 1024,
      m: 'application/octet-stream',
      h: 'a'.repeat(64),
      c: 256,
      k: 4,
      z: 0,
      o: 1024
    };
    const encode = (obj) => new TextEncoder().encode(JSON.stringify(obj));

    assert(ProtocolEngine.deserializeManifest(encode(base)) !== null, 'Valid manifest should deserialize');

    const invalidCases = [
      { ...base, k: 0 },
      { ...base, k: -5 },
      { ...base, k: 1.5 },
      { ...base, k: '4' },
      { ...base, k: MAX_BLOCKS_K + 1 },
      { ...base, k: 2000000 },
      { ...base, c: 0 },
      { ...base, c: -10 },
      { ...base, c: 12.3 },
      { ...base, c: MAX_CHUNK_SIZE + 1 },
      { ...base, c: 100000000 },
      { ...base, k: MAX_BLOCKS_K, c: 2048 }, // 128 MB > 64 MB
      { ...base, s: 0 },
      { ...base, s: -1 },
      { ...base, s: 1.2 },
      { ...base, s: MAX_TRANSFER_BYTES + 1 },
      { ...base, o: 0 },
      { ...base, o: -1 },
      { ...base, o: 2.5 },
      { ...base, o: MAX_TRANSFER_BYTES + 1 }
    ];

    for (const bad of invalidCases) {
      assert(
        ProtocolEngine.deserializeManifest(encode(bad)) === null,
        `Expected null for invalid manifest: ${JSON.stringify(bad)}`
      );
    }

    assert(ProtocolEngine.deserializeManifest(encode(null)) === null, 'Expected null for JSON null');
    assert(ProtocolEngine.deserializeManifest(encode([])) === null, 'Expected null for JSON array');
  });

  await runTest('GF2Solver rejects out-of-bounds dimensions with validation Error and guards isComplete()', () => {
    const badArgs = [
      [0, 256],
      [-1, 256],
      [1.5, 256],
      [MAX_BLOCKS_K + 1, 256],
      [2000000, 4],
      [10, 0],
      [10, -4],
      [10, 4.5],
      [10, MAX_CHUNK_SIZE + 1],
      [MAX_BLOCKS_K, 2048]
    ];

    for (const [k, c] of badArgs) {
      let threw = false;
      try {
        new GF2Solver(k, c);
      } catch (err) {
        threw = true;
        assert(!(err instanceof RangeError), `Expected validation Error (not RangeError) for K=${k}, c=${c}`);
      }
      assert(threw, `Expected GF2Solver(${k}, ${c}) to throw`);
    }

    // RobustSolitonDistribution guard against extreme K
    let solitonThrew = false;
    try {
      new RobustSolitonDistribution(MAX_BLOCKS_K + 1);
    } catch (err) {
      solitonThrew = true;
      assert(!(err instanceof RangeError), 'Expected validation Error for RobustSolitonDistribution');
    }
    assert(solitonThrew, 'Expected RobustSolitonDistribution(MAX_BLOCKS_K + 1) to throw');

    // isComplete() must return false if K < 1
    const solver = new GF2Solver(2, 16);
    solver.K = 0;
    solver.resolvedCount = 0;
    assert(solver.isComplete() === false, 'Expected isComplete() to return false when K < 1');
  });

  await runTest('Worker VM harness rejects all 4 untrusted packet/manifest cases cleanly', async () => {
    const worker = createWorkerHarness();

    const forbiddenTypes = new Set(['DECODER_PROGRESS', 'MANIFEST_ACQUIRED', 'DECODING_COMPLETE']);

    const checkRejected = async (label, packetBytes) => {
      worker.clearMessages();
      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: packetBytes.buffer } });
      assert(worker.messages.length >= 1, `${label}: expected rejection message`);
      for (const m of worker.messages) {
        assert(!forbiddenTypes.has(m.type), `${label}: must not emit ${m.type}`);
        assert(
          m.type === 'PACKET_CORRUPTED' || m.type === 'DECODER_ERROR',
          `${label}: unexpected message type ${m.type}`
        );
        if (m.type === 'DECODER_ERROR') {
          assert(!/RangeError|Invalid array length/i.test(m.payload.error), `${label}: got allocator RangeError`);
        }
      }
    };

    // Case 1: Oversized data packet (K = 2000000)
    const pkt1 = ProtocolEngine.serializePacket({
      fileId: 0x11111111,
      packetIndex: 0,
      totalBlocksK: 2000000,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array([0x41, 0x42, 0x43, 0x44])
    });
    await checkRejected('Oversized K=2000000', pkt1);

    // Case 2: Extreme K = 0x7fffffff
    const pkt2 = ProtocolEngine.serializePacket({
      fileId: 0x22222222,
      packetIndex: 0,
      totalBlocksK: 0x7fffffff,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array([0x41, 0x42, 0x43, 0x44])
    });
    await checkRejected('Extreme K=0x7fffffff', pkt2);

    // Case 3: Oversized manifest (k = 2000000, c = 100000000) inside valid outer header
    const badManifestPayload = new TextEncoder().encode(JSON.stringify({
      n: 'evil.bin',
      s: 1024,
      m: 'application/octet-stream',
      h: '0'.repeat(64),
      c: 100000000,
      k: 2000000,
      z: 0,
      o: 1024
    }));
    const pkt3 = ProtocolEngine.serializePacket({
      fileId: 0x33333333,
      packetIndex: 0xffffffff,
      totalBlocksK: 1,
      flags: FLAGS.MANIFEST,
      payload: badManifestPayload
    });
    await checkRejected('Oversized manifest k=2000000, c=100000000', pkt3);

    // Case 4: Degenerate K = 0
    const pkt4 = ProtocolEngine.serializePacket({
      fileId: 0x44444444,
      packetIndex: 0,
      totalBlocksK: 0,
      flags: FLAGS.SYSTEMATIC,
      payload: new Uint8Array([0x41, 0x42, 0x43, 0x44])
    });
    await checkRejected('Degenerate K=0', pkt4);

    // Verify receiver remains healthy and completes a valid transfer afterwards
    worker.clearMessages();
    const validData = new TextEncoder().encode('Hello AirGap!');
    const sha = await ProtocolEngine.computeSHA256(validData.buffer);
    const manifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'hello.txt',
      fileSize: validData.byteLength,
      mimeType: 'text/plain',
      sha256: sha,
      chunkSize: validData.byteLength,
      totalBlocksK: 1,
      isCompressed: false,
      origSize: validData.byteLength
    });
    const mPkt = ProtocolEngine.serializePacket({
      fileId: 0x55555555,
      packetIndex: 0xffffffff,
      totalBlocksK: 1,
      flags: FLAGS.MANIFEST,
      payload: manifestBytes
    });
    const dPkt = ProtocolEngine.serializePacket({
      fileId: 0x55555555,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: validData
    });

    await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: mPkt.buffer } });
    await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: dPkt.buffer } });

    const types = worker.messages.map((m) => m.type);
    assert(types.includes('MANIFEST_ACQUIRED'), 'Valid transfer should emit MANIFEST_ACQUIRED');
    assert(types.includes('DECODER_PROGRESS'), 'Valid transfer should emit DECODER_PROGRESS');
    const completeMsg = worker.messages.find((m) => m.type === 'DECODING_COMPLETE');
    assert(completeMsg && completeMsg.payload.hashMatched === true, 'Valid transfer should complete with matching SHA-256');
  });

  await runTest('AirgapApp guards invalid totalBlocksK and downsamples constellation rendering to <= 4096 cells', () => {
    const { app, fillRectCalls, fillStyles, warnings } = createAppHarness();

    // Reject invalid totalBlocksK in _handleRxWorkerMessage
    for (const badK of [0, -1, 1.5, NaN, MAX_BLOCKS_K + 1, 2000000]) {
      app._handleRxWorkerMessage({
        type: 'MANIFEST_ACQUIRED',
        payload: { fileName: 'bad.bin', fileSize: 100, totalBlocksK: badK }
      });
      assert(app.rxBlockMap === null, `rxBlockMap should remain null for manifest totalBlocksK=${badK}`);
    }

    // Reject invalid totalBlocksK in _updateRxTelemetry
    for (const badK of [0, -1, 2.5, NaN, MAX_BLOCKS_K + 1, 2000000]) {
      app._updateRxTelemetry({ resolvedCount: 1, totalBlocksK: badK, rank: 1 });
      assert(app.rxBlockMap === null, `rxBlockMap should remain null for telemetry totalBlocksK=${badK}`);
    }
    assert(warnings.length > 0, 'Expected warnings logged for invalid totalBlocksK');

    // Valid large K (65536) must be downsampled to <= 4096 ctx.fillRect calls
    app._handleRxWorkerMessage({
      type: 'MANIFEST_ACQUIRED',
      payload: { fileName: 'large.bin', fileSize: 10 * 1024 * 1024, totalBlocksK: MAX_BLOCKS_K }
    });
    assert(app.rxBlockMap && app.rxBlockMap.length === MAX_BLOCKS_K, 'rxBlockMap should allocate for valid MAX_BLOCKS_K');
    assert(fillRectCalls.length === 4096, `Expected 4096 fillRect calls for K=${MAX_BLOCKS_K}, got ${fillRectCalls.length}`);

    // Mark half of the blocks resolved: incremental delta update draws only the 2048 newly resolved buckets
    fillRectCalls.length = 0;
    fillStyles.length = 0;
    app._updateRxTelemetry({ resolvedCount: MAX_BLOCKS_K / 2, totalBlocksK: MAX_BLOCKS_K, rank: MAX_BLOCKS_K / 2 });
    assert(fillRectCalls.length === 2048, `Expected 2048 incremental fillRect calls on half-resolved update, got ${fillRectCalls.length}`);
    assert(fillStyles.every((s) => s === '#39ff14'), 'Expected incremental delta buckets to be resolved green');

    // Full redraw renders all 4096 downsampled buckets with both resolved green and unresolved dark cells
    fillRectCalls.length = 0;
    fillStyles.length = 0;
    app._renderConstellation(true);
    assert(fillRectCalls.length === 4096, `Expected 4096 fillRect calls on full redraw, got ${fillRectCalls.length}`);
    assert(fillStyles.includes('#39ff14'), 'Expected resolved green buckets');
    assert(fillStyles.includes('#1c2128'), 'Expected unresolved dark buckets');

    // Small K (e.g. 100) renders exact 1:1 cells
    fillRectCalls.length = 0;
    app._handleRxWorkerMessage({
      type: 'MANIFEST_ACQUIRED',
      payload: { fileName: 'small.bin', fileSize: 4096, totalBlocksK: 100 }
    });
    assert(fillRectCalls.length === 100, `Expected 100 fillRect calls for K=100, got ${fillRectCalls.length}`);
  });

  console.log('\n====================================================');
  console.log(`📊 RX BOUNDS RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('====================================================\n');

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
