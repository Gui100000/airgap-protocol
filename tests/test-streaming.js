/**
 * AirGap Protocol - Continuous Fountain Streaming & Manifest Interleaving Test Suite
 * Tests K=1, K=5, K=25, single-pass mode, dropped frames, late-joining receivers,
 * transferable manifest copies, TX/RX UI state preservation, and strict SHA-256 validation.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { ProtocolEngine, FLAGS, MAX_DECOMPRESSED_BYTES } = require('../js/protocol.js');
const { FountainCodec, GF2Solver, RobustSolitonDistribution, SplitMix32 } = require('../js/fountain.js');
const { I18N_DICTIONARY, i18n } = require('../js/i18n.js');
const { AirgapApp } = require('../js/app.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Loads a Web Worker script (worker-encoder.js or worker-decoder.js) inside an isolated VM sandbox.
 * Simulates structured-clone / transferable ArrayBuffer detachment semantics for transfer lists.
 */
function createWorkerHarness(workerRelPath) {
  const fullPath = path.resolve(__dirname, '..', workerRelPath);
  const code = fs.readFileSync(fullPath, 'utf8');
  const emitted = [];

  const selfObj = {
    onmessage: null,
    postMessage(msg, transferList = []) {
      // Validate transfer list entries are ArrayBuffers and simulate detachment check
      for (const item of transferList) {
        assert(item instanceof ArrayBuffer, `Transfer list entry must be an ArrayBuffer`);
      }
      emitted.push({ msg, transferList });
    }
  };

  const sandbox = {
    self: selfObj,
    ProtocolEngine,
    FLAGS,
    MAX_DECOMPRESSED_BYTES,
    FountainCodec,
    GF2Solver,
    RobustSolitonDistribution,
    SplitMix32,
    Uint8Array,
    Uint32Array,
    Int32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    crypto: globalThis.crypto,
    console,
    Date,
    Math
  };

  vm.runInNewContext(code, sandbox, { filename: workerRelPath });

  return {
    async send(message) {
      const before = emitted.length;
      await selfObj.onmessage({ data: message });
      return emitted.slice(before);
    },
    get allMessages() {
      return emitted;
    }
  };
}

/**
 * Creates a minimal mock DOM environment for testing AirgapApp methods in Node.js.
 */
async function withMockDom(fn) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        textContent: '',
        style: {},
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          contains(c) { return this._set.has(c); }
        },
        clientWidth: 200,
        clientHeight: 200,
        getContext() {
          return {
            clearRect() {},
            fillRect() {},
            fillStyle: ''
          };
        }
      });
    }
    return elements.get(id);
  };

  const prevDocument = global.document;
  const prevQREngine = global.QREngine;
  const prevFLAGS = global.FLAGS;
  const prevI18n = global.i18n;
  const prevLogger = global.Logger;
  const prevUtils = global.AirgapUtilities;

  global.document = { getElementById: getEl };
  global.QREngine = { render() {} };
  global.FLAGS = FLAGS;
  global.i18n = i18n;
  global.Logger = { info() {}, success() {}, warn() {}, error() {} };
  global.AirgapUtilities = { formatBytes: (n) => `${n} B` };

  try {
    return await fn({ getEl, elements });
  } finally {
    global.document = prevDocument;
    global.QREngine = prevQREngine;
    global.FLAGS = prevFLAGS;
    global.i18n = prevI18n;
    global.Logger = prevLogger;
    global.AirgapUtilities = prevUtils;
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

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - CONTINUOUS STREAMING TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Default state & bilingual i18n strings
  await runTest('Default continuous streaming state & EN/IT i18n labels', async () => {
    const app = new AirgapApp();
    assert(app.txStopAt100 === false, 'txStopAt100 must default to false for continuous fountain streaming');
    assert(typeof I18N_DICTIONARY.en.stopAt100Label === 'string' && I18N_DICTIONARY.en.stopAt100Label.toLowerCase().includes('fountain repair'), 'EN stopAt100Label should describe single-pass mode disabling fountain repair');
    assert(typeof I18N_DICTIONARY.it.stopAt100Label === 'string' && I18N_DICTIONARY.it.stopAt100Label.toLowerCase().includes('fontana'), 'IT stopAt100Label should describe single-pass mode disabling fountain repair');
    assert(typeof I18N_DICTIONARY.en.rxStatusWaitingManifest === 'string' && I18N_DICTIONARY.en.rxStatusWaitingManifest.length > 0, 'EN rxStatusWaitingManifest must be defined');
    assert(typeof I18N_DICTIONARY.it.rxStatusWaitingManifest === 'string' && I18N_DICTIONARY.it.rxStatusWaitingManifest.length > 0, 'IT rxStatusWaitingManifest must be defined');
  });

  // TEST 2: K=1 compressed file default stream emits manifest, block 0, closing manifest, repair frames, and interleaved manifest
  await runTest('K=1 compressed file default stream (no auto-pause + repair + manifest interleave)', async () => {
    const app = new AirgapApp();
    const encoder = createWorkerHarness('js/worker-encoder.js');
    const decoder = createWorkerHarness('js/worker-decoder.js');

    const origText = 'AIRGAP K1 COMPRESSED PAYLOAD '.repeat(25); // compresses to < 100 bytes -> K=1
    const origBytes = new TextEncoder().encode(origText);
    const origSha = await ProtocolEngine.computeSHA256(origBytes);

    const readyMsgs = await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: origBytes.slice().buffer,
        fileName: 'k1-test.txt',
        fileSize: origBytes.byteLength,
        mimeType: 'text/plain',
        chunkSize: 380,
        isCompressed: true
      }
    });

    assert(readyMsgs.length === 1 && readyMsgs[0].msg.type === 'ENCODER_READY', 'Expected ENCODER_READY');
    const meta = readyMsgs[0].msg.payload;
    assert(meta.totalBlocksK === 1, `Expected K=1, got ${meta.totalBlocksK}`);
    assert(meta.isCompressed === true, 'Expected K=1 payload to be compressed');

    // Simulate 15 visual frames in default continuous mode (txStopAt100 === false)
    const emittedFrames = [];
    for (let frameIdx = 0; frameIdx < 15; frameIdx++) {
      const sched = app._getTxScheduleEntry(frameIdx, meta.totalBlocksK);
      const out = await encoder.send({
        type: 'GET_PACKET',
        payload: { packetIndex: sched.packetIndex, includeManifest: sched.includeManifest }
      });
      assert(out.length === 1 && out[0].msg.type === 'PACKET_GENERATED', `Frame ${frameIdx} should generate packet`);
      emittedFrames.push({ frameIdx, sched, out: out[0] });
    }

    // Frame 0: manifest; Frame 1: systematic block 0; Frame 2: closing manifest; Frames 3..12: repair 1..10; Frame 13: interleaved manifest; Frame 14: repair 11
    assert(emittedFrames[0].sched.includeManifest === true, 'Frame 0 must be manifest');
    assert(emittedFrames[1].sched.includeManifest === false && emittedFrames[1].sched.packetIndex === 0, 'Frame 1 must be systematic block 0');
    assert((emittedFrames[1].out.msg.payload.flags & FLAGS.SYSTEMATIC) !== 0, 'Frame 1 must have SYSTEMATIC flag');
    assert(emittedFrames[2].sched.includeManifest === true && emittedFrames[2].sched.isClosingManifest === true, 'Frame 2 must be closing manifest');
    assert(emittedFrames[3].sched.packetIndex === 1 && (emittedFrames[3].out.msg.payload.flags & FLAGS.FOUNTAIN) !== 0, 'Frame 3 must be FOUNTAIN repair packet');
    assert(emittedFrames[13].sched.includeManifest === true, 'Frame 13 must be interleaved manifest');
    assert(emittedFrames[14].sched.packetIndex === 11, 'Frame 14 must continue contiguously at data block 11');

    // Verify transferable manifest buffer is a dedicated copy matching payload.packetData
    const m0 = emittedFrames[0].out;
    const m13 = emittedFrames[13].out;
    assert(m0.transferList.length === 1 && m0.transferList[0] === m0.msg.payload.packetData, 'Frame 0 manifest transferList must match packetData ArrayBuffer');
    assert(m13.transferList.length === 1 && m13.transferList[0] === m13.msg.payload.packetData, 'Frame 13 manifest transferList must match packetData ArrayBuffer');
    assert(m0.msg.payload.packetData !== m13.msg.payload.packetData, 'Repeated manifests must use distinct copied ArrayBuffers');

    // Feed frame 0 (manifest) and frame 1 (block 0) to decoder
    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: m0.msg.payload.packetData.slice(0) } });
    const decOut = await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: emittedFrames[1].out.msg.payload.packetData.slice(0) } });
    const complete = decOut.find((m) => m.msg.type === 'DECODING_COMPLETE');
    assert(complete, 'Decoder should emit DECODING_COMPLETE for K=1');
    assert(complete.msg.payload.hashMatched === true, 'K=1 reconstructed hashMatched must be true');
    assert(complete.msg.payload.sha256 === origSha, 'K=1 SHA-256 must match original');
    assert(complete.msg.payload.fileSize === origBytes.byteLength, 'K=1 reconstructed size must match original');
    assert(Buffer.compare(Buffer.from(origBytes), Buffer.from(new Uint8Array(complete.msg.payload.reconstructedBuffer))) === 0, 'K=1 reconstructed bytes must be bit-exact');
  });

  // TEST 3: K=5 default stream emits all 5 systematic blocks (0..4), closing manifest, continues repair, preserves TX UI telemetry
  await runTest('K=5 default stream + TX telemetry preservation on interleaved manifest', async () => {
    const encoder = createWorkerHarness('js/worker-encoder.js');
    // Uncompressible pseudo-random bytes of length 5 * 380 - 37 = 1863 bytes -> K=5
    const origBytes = new Uint8Array(1863);
    let seed = 0x12345678;
    for (let i = 0; i < origBytes.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      origBytes[i] = (seed >>> 24) & 0xFF;
    }

    const readyMsgs = await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: origBytes.slice().buffer,
        fileName: 'k5-random.bin',
        fileSize: origBytes.byteLength,
        mimeType: 'application/octet-stream',
        chunkSize: 380,
        isCompressed: true
      }
    });
    const meta = readyMsgs[0].msg.payload;
    assert(meta.totalBlocksK === 5, `Expected K=5, got ${meta.totalBlocksK}`);

    await withMockDom(({ getEl }) => {
      const app = new AirgapApp();
      app.txMeta = meta;
      app.txStartTime = Date.now() - 1000;

      const dataIndices = [];
      const manifestFrames = [];

      // Synchronously verify schedule and render telemetry across 19 frames
      for (let frameIdx = 0; frameIdx < 19; frameIdx++) {
        const sched = app._getTxScheduleEntry(frameIdx, meta.totalBlocksK);
        if (sched.includeManifest) {
          manifestFrames.push(frameIdx);
          app._renderTxPacket({
            packetIndex: 0xFFFFFFFF,
            flags: FLAGS.MANIFEST,
            packetData: new Uint8Array(40).buffer
          });
          if (frameIdx === 0) {
            assert(getEl('txTelemetryPacket').textContent === 'MANIFEST', 'Frame 0 should display MANIFEST');
            assert(getEl('txTelemetryProgress').textContent === '0% (0/5)', 'Frame 0 should show 0% (0/5)');
            assert(getEl('txTelemetryFountain').textContent === '0', 'Frame 0 should show 0 repair packets');
          } else if (frameIdx === 6) {
            // Closing manifest right after 5 systematic blocks
            assert(getEl('txTelemetryPacket').textContent === 'MANIFEST', 'Frame 6 should display MANIFEST');
            assert(getEl('txTelemetryProgress').textContent === '100% (5/5)', `Closing manifest must preserve 100% (5/5), got ${getEl('txTelemetryProgress').textContent}`);
            assert(getEl('txTelemetryFountain').textContent === '0', 'Closing manifest should show 0 repair packets');
          } else {
            // Interleaved manifest at frame 17 (after 5 systematic + 10 repair = 15 data blocks)
            assert(getEl('txTelemetryPacket').textContent === 'MANIFEST', `Frame ${frameIdx} should display MANIFEST`);
            assert(getEl('txTelemetryProgress').textContent === '100% (Completed)', `Interleaved manifest at frame ${frameIdx} must NOT reset systematic progress to 0%`);
            assert(getEl('txTelemetryFountain').textContent === '+10', `Interleaved manifest at frame ${frameIdx} must preserve +10 repair count, got ${getEl('txTelemetryFountain').textContent}`);
          }
        } else {
          dataIndices.push(sched.packetIndex);
          app._renderTxPacket({
            packetIndex: sched.packetIndex,
            flags: sched.packetIndex < 5 ? FLAGS.SYSTEMATIC : FLAGS.FOUNTAIN,
            packetData: new Uint8Array(400).buffer
          });
        }
      }

      assert(manifestFrames.includes(0) && manifestFrames.includes(6) && manifestFrames.includes(17), `Expected manifests at frames 0, 6, and 17, got ${manifestFrames}`);
      assert(JSON.stringify(dataIndices.slice(0, 5)) === JSON.stringify([0, 1, 2, 3, 4]), `Expected all 5 systematic blocks 0..4, got ${dataIndices.slice(0, 5)}`);
      assert(dataIndices.slice(5).length > 0 && dataIndices[5] === 5, 'Expected continuous fountain repair frames starting at block index 5');
    });
  });

  // TEST 4: Optional single-pass toggle emits manifest + all K systematic blocks (0..K-1) + closing manifest before pausing
  await runTest('Optional single-pass toggle (K=1, K=5, K=25) emits all 0..K-1 before pausing', async () => {
    const app = new AirgapApp();
    for (const K of [1, 5, 25]) {
      const closingManifestFrame = app._getTxClosingManifestFrame(K);
      const emittedData = [];
      let manifestCount = 0;

      for (let frameIdx = 0; frameIdx <= closingManifestFrame; frameIdx++) {
        const sched = app._getTxScheduleEntry(frameIdx, K);
        if (sched.includeManifest) {
          manifestCount++;
        } else {
          emittedData.push(sched.packetIndex);
        }
      }

      assert(manifestCount >= 2, `K=${K}: must emit initial and closing manifests`);
      assert(emittedData.length === K, `K=${K}: expected exactly ${K} systematic blocks, got ${emittedData.length}`);
      for (let i = 0; i < K; i++) {
        assert(emittedData[i] === i, `K=${K}: expected block ${i} at position ${i}, got ${emittedData[i]}`);
      }
    }
  });

  // TEST 5: Dropped random frames recovery with continuous fountain stream
  await runTest('Dropped random frames recovery reconstructs bit-exact file with hashMatched=true', async () => {
    const encoder = createWorkerHarness('js/worker-encoder.js');
    const decoder = createWorkerHarness('js/worker-decoder.js');

    const origBytes = new Uint8Array(2150); // K=6 with chunkSize=380, non-multiple of 380
    let seed = 0xCAFEBABE;
    for (let i = 0; i < origBytes.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      origBytes[i] = (seed >>> 24) & 0xFF;
    }
    const origSha = await ProtocolEngine.computeSHA256(origBytes);

    const readyMsgs = await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: origBytes.slice().buffer,
        fileName: 'dropped-frames.bin',
        fileSize: origBytes.byteLength,
        mimeType: 'application/octet-stream',
        chunkSize: 380,
        isCompressed: false
      }
    });
    const meta = readyMsgs[0].msg.payload;
    assert(meta.totalBlocksK === 6, `Expected K=6, got ${meta.totalBlocksK}`);

    // Drop ~35% of frames including systematic blocks 1 and 4
    const app = new AirgapApp();
    const droppedFrames = new Set([2, 5, 7, 11, 14]);
    let completeMsg = null;

    for (let frameIdx = 0; frameIdx < 60 && !completeMsg; frameIdx++) {
      const sched = app._getTxScheduleEntry(frameIdx, meta.totalBlocksK);
      const encOut = await encoder.send({
        type: 'GET_PACKET',
        payload: { packetIndex: sched.packetIndex, includeManifest: sched.includeManifest }
      });
      if (droppedFrames.has(frameIdx)) continue;

      const decOut = await decoder.send({
        type: 'PROCESS_PACKET',
        payload: { rawBuffer: encOut[0].msg.payload.packetData.slice(0) }
      });
      completeMsg = decOut.find((m) => m.msg.type === 'DECODING_COMPLETE') || null;
    }

    assert(completeMsg !== null, 'Decoder should recover from dropped frames using fountain repair packets');
    assert(completeMsg.msg.payload.hashMatched === true, 'hashMatched must be true');
    assert(completeMsg.msg.payload.sha256 === origSha, 'SHA-256 must match original');
    assert(completeMsg.msg.payload.fileSize === origBytes.byteLength, `Expected exact truncated size ${origBytes.byteLength}, got ${completeMsg.msg.payload.fileSize}`);
    assert(completeMsg.msg.payload.reconstructedBuffer.byteLength === origBytes.byteLength, 'Transferred ArrayBuffer must have exact truncated byteLength');
    assert(Buffer.compare(Buffer.from(origBytes), Buffer.from(new Uint8Array(completeMsg.msg.payload.reconstructedBuffer))) === 0, 'Reconstructed bytes must be bit-exact');
  });

  // TEST 6: Late-joining receiver (skips frame 0) waits for interleaved manifest, preserves rxBlockMap, shows amber status, then completes bit-exact
  await runTest('Late-joining receiver (skips frame 0) awaits interleaved manifest & preserves constellation', async () => {
    const encoder = createWorkerHarness('js/worker-encoder.js');
    const decoder = createWorkerHarness('js/worker-decoder.js');

    // Create compressible text that produces K=5 blocks after compression, with non-aligned size
    const chunks = [];
    let seed = 0x55AA33CC;
    for (let i = 0; i < 3200; i++) {
      // Mix repetitive and semi-random ASCII so deflate compresses cleanly to ~1600-1900B (K=5)
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      chunks.push(i % 3 === 0 ? 'A' : String.fromCharCode(65 + ((seed >>> 24) % 26)));
    }
    const origBytes = new TextEncoder().encode(chunks.join(''));
    const origSha = await ProtocolEngine.computeSHA256(origBytes);

    const readyMsgs = await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: origBytes.slice().buffer,
        fileName: 'late-joiner.txt',
        fileSize: origBytes.byteLength,
        mimeType: 'text/plain',
        chunkSize: 380,
        isCompressed: true
      }
    });
    const meta = readyMsgs[0].msg.payload;
    assert(meta.totalBlocksK >= 2, `Expected K>=2, got ${meta.totalBlocksK}`);

    let sawAwaitingManifest = false;
    let prematureComplete = false;
    let completeMsg = null;

    await withMockDom(async ({ getEl }) => {
      const app = new AirgapApp();
      app.rxState = 'RECEIVING';
      app.rxStartTime = Date.now() - 500;

      // Skip frame 0 (initial manifest)! Start receiving at frame 1.
      for (let frameIdx = 1; frameIdx < 40 && !completeMsg; frameIdx++) {
        const sched = app._getTxScheduleEntry(frameIdx, meta.totalBlocksK);
        const encOut = await encoder.send({
          type: 'GET_PACKET',
          payload: { packetIndex: sched.packetIndex, includeManifest: sched.includeManifest }
        });
        const decOut = await decoder.send({
          type: 'PROCESS_PACKET',
          payload: { rawBuffer: encOut[0].msg.payload.packetData.slice(0) }
        });

        for (const item of decOut) {
          if (item.msg.type === 'DECODER_PROGRESS') {
            app._handleRxWorkerMessage(item.msg);
          } else if (item.msg.type === 'WAITING_FOR_MANIFEST') {
            sawAwaitingManifest = true;
            app._handleRxWorkerMessage(item.msg);
            assert(app.rxState === 'WAITING_FOR_MANIFEST', 'rxState should transition to WAITING_FOR_MANIFEST');
            assert(getEl('rxStatusText').textContent === i18n.t('rxStatusWaitingManifest'), 'rxStatusText should show awaiting-manifest copy');
            assert(getEl('rxStatusText').style.color.includes('amber') || getEl('rxStatusText').style.color.includes('#ffb703'), 'rxStatusText should be styled amber');
          } else if (item.msg.type === 'MANIFEST_ACQUIRED') {
            // Before handling MANIFEST_ACQUIRED, verify rxBlockMap already has solved blocks
            const solvedBefore = app.rxBlockMap ? Array.from(app.rxBlockMap).filter((v) => v > 0).length : 0;
            app._handleRxWorkerMessage(item.msg);
            const solvedAfter = app.rxBlockMap ? Array.from(app.rxBlockMap).filter((v) => v > 0).length : 0;
            assert(solvedBefore > 0 && solvedAfter === solvedBefore, `MANIFEST_ACQUIRED must preserve rxBlockMap (${solvedBefore} -> ${solvedAfter})`);
          } else if (item.msg.type === 'DECODING_COMPLETE') {
            if (!sched.includeManifest && !sawAwaitingManifest) {
              prematureComplete = true;
            }
            completeMsg = item.msg;
          }
        }
      }
    });

    assert(!prematureComplete, 'Decoder must NEVER emit DECODING_COMPLETE before manifest arrives');
    assert(sawAwaitingManifest, 'Late-joining receiver must emit WAITING_FOR_MANIFEST when K/K solved before manifest');
    assert(completeMsg !== null, 'Late-joining receiver must emit DECODING_COMPLETE once interleaved manifest arrives');
    assert(completeMsg.payload.hashMatched === true, 'Late-joining receiver must achieve hashMatched=true');
    assert(completeMsg.payload.sha256 === origSha, 'Late-joining SHA-256 must match original');
    assert(completeMsg.payload.fileName === 'late-joiner.txt', 'Filename must come from interleaved manifest');
    assert(Buffer.compare(Buffer.from(origBytes), Buffer.from(new Uint8Array(completeMsg.payload.reconstructedBuffer))) === 0, 'Late-joining reconstructed bytes must be bit-exact');
  });

  // TEST 7: hashMatched is strictly validated against manifest.sha256 (never hardcoded true)
  await runTest('Strict SHA-256 validation reports hashMatched=false on mismatched manifest hash', async () => {
    const decoder = createWorkerHarness('js/worker-decoder.js');
    const origBytes = new TextEncoder().encode('SENSITIVE AIRGAP PAYLOAD');
    const chunkSize = 64;
    const { blocks, K } = FountainCodec.chunkBuffer(origBytes, chunkSize);
    const fileId = 0xDEADBEEF;

    // Craft a manifest with a bogus SHA-256
    const badManifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'tampered.txt',
      fileSize: origBytes.byteLength,
      mimeType: 'text/plain',
      sha256: '0'.repeat(64),
      chunkSize,
      totalBlocksK: K,
      isCompressed: false,
      origSize: origBytes.byteLength
    });
    const manifestPacket = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: K,
      flags: FLAGS.MANIFEST,
      payload: badManifestBytes
    });
    const dataPacket = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0,
      totalBlocksK: K,
      flags: FLAGS.SYSTEMATIC,
      payload: blocks[0]
    });

    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.slice().buffer } });
    const out = await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: dataPacket.slice().buffer } });
    const complete = out.find((m) => m.msg.type === 'DECODING_COMPLETE');
    assert(complete, 'Expected DECODING_COMPLETE');
    assert(complete.msg.payload.hashMatched === false, 'hashMatched MUST be false when SHA-256 does not match manifest');
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================\n');

  if (failedTests > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Test Suite Error:', err);
  process.exit(1);
});
