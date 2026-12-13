/**
 * AirGap Protocol - Continuous Fountain, Manifest Interleaving & Gated Decoding Tests
 * Verifies worker-encoder.js, worker-decoder.js, app.js scheduling/RX gating, and i18n.js.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { ProtocolEngine, FLAGS, MAX_DECOMPRESSED_BYTES } = require('../js/protocol.js');
const { FountainCodec, GF2Solver, RobustSolitonDistribution } = require('../js/fountain.js');
const { I18N_DICTIONARY, I18nManager } = require('../js/i18n.js');
const { AirgapApp } = require('../js/app.js');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Loads a Web Worker script (worker-encoder.js or worker-decoder.js) inside a Node VM
 * with realistic transfer-list detachment checking.
 */
function createWorkerHarness(workerFileName) {
  const scriptPath = path.join(__dirname, '..', 'js', workerFileName);
  const code = fs.readFileSync(scriptPath, 'utf8');
  const messages = [];
  const detachedBuffers = new WeakSet();

  const sandbox = {
    console,
    Date,
    Math,
    Uint8Array,
    Uint32Array,
    Int32Array,
    Float64Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    CompressionStream: global.CompressionStream,
    DecompressionStream: global.DecompressionStream,
    crypto: global.crypto,
    ProtocolEngine,
    FLAGS,
    MAX_DECOMPRESSED_BYTES,
    FountainCodec,
    GF2Solver,
    RobustSolitonDistribution,
    self: {
      onmessage: null,
      postMessage(msg, transferList = []) {
        // Simulate structured clone + transfer detachment check
        for (const buf of transferList) {
          if (detachedBuffers.has(buf)) {
            throw new Error('DataCloneError: ArrayBuffer is already detached');
          }
          detachedBuffers.add(buf);
        }
        // Snapshot any ArrayBuffer payload before marking detached so receiver gets owned copy
        const cloned = { type: msg.type, payload: msg.payload ? { ...msg.payload } : undefined };
        if (cloned.payload && cloned.payload.packetData instanceof ArrayBuffer) {
          cloned.payload.packetData = cloned.payload.packetData.slice(0);
        }
        if (cloned.payload && cloned.payload.reconstructedBuffer instanceof ArrayBuffer) {
          cloned.payload.reconstructedBuffer = cloned.payload.reconstructedBuffer.slice(0);
        }
        messages.push(cloned);
      }
    }
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(code, sandbox, { filename: workerFileName });

  return {
    messages,
    clearMessages() {
      messages.length = 0;
    },
    async send(data) {
      await sandbox.self.onmessage({ data });
    }
  };
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passed++;
  } catch (err) {
    console.log('❌ FAILED:', err.message);
    failed++;
  }
}

async function main() {
  console.log('===================================================================');
  console.log('🧪 AIRGAP PROTOCOL - CONTINUOUS FOUNTAIN & MANIFEST GATING SUITE');
  console.log('===================================================================\n');

  // TEST 1: Defaults & EN/IT i18n copy
  await runTest('Default txStopAt100=false & bilingual EN/IT copy', async () => {
    const app = new AirgapApp();
    assert(app.txStopAt100 === false, 'txStopAt100 must default to false');

    assert(
      I18N_DICTIONARY.en.stopAt100Label.toLowerCase().includes('fountain repair'),
      `EN stopAt100Label should mention disabling fountain repair: "${I18N_DICTIONARY.en.stopAt100Label}"`
    );
    assert(
      I18N_DICTIONARY.it.stopAt100Label.toLowerCase().includes('fontana'),
      `IT stopAt100Label should mention disabling fountain repair: "${I18N_DICTIONARY.it.stopAt100Label}"`
    );
    assert(
      typeof I18N_DICTIONARY.en.rxStatusWaitingManifest === 'string' && I18N_DICTIONARY.en.rxStatusWaitingManifest.length > 0,
      'EN rxStatusWaitingManifest missing'
    );
    assert(
      typeof I18N_DICTIONARY.it.rxStatusWaitingManifest === 'string' && I18N_DICTIONARY.it.rxStatusWaitingManifest.length > 0,
      'IT rxStatusWaitingManifest missing'
    );
    assert(
      typeof I18N_DICTIONARY.en.rxStatusHashMismatch === 'string' && I18N_DICTIONARY.en.rxStatusHashMismatch.length > 0,
      'EN rxStatusHashMismatch missing'
    );
    assert(
      typeof I18N_DICTIONARY.it.rxStatusHashMismatch === 'string' && I18N_DICTIONARY.it.rxStatusHashMismatch.length > 0,
      'IT rxStatusHashMismatch missing'
    );
  });

  // TEST 2: Decoupled manifest interleaving schedule for K=1, 5, 10, 12, 20
  await runTest('Decoupled manifest interleaving & continuous fountain schedule (K=1,5,10,12,20)', async () => {
    const app = new AirgapApp();

    for (const K of [1, 5, 10, 12, 20]) {
      const closingFrame = app._getTxClosingManifestFrame(K);
      const emitted = [];
      for (let f = 0; f <= closingFrame + 25; f++) {
        emitted.push({ frame: f, ...app._getTxScheduleEntry(f, K) });
      }

      // Frame 0 must be manifest
      assert(emitted[0].includeManifest === true, `K=${K}: Frame 0 must be manifest`);

      // Closing frame must be manifest
      assert(
        emitted[closingFrame].includeManifest === true && emitted[closingFrame].isClosingManifest === true,
        `K=${K}: Closing frame ${closingFrame} must be closing manifest`
      );

      // All systematic blocks 0..K-1 must appear strictly before closingFrame, in order, with no gaps
      const sysDataIndices = emitted
        .slice(0, closingFrame)
        .filter(e => !e.includeManifest)
        .map(e => e.packetIndex);
      assert(sysDataIndices.length === K, `K=${K}: Expected ${K} systematic blocks before closing manifest, got ${sysDataIndices.length}`);
      for (let i = 0; i < K; i++) {
        assert(sysDataIndices[i] === i, `K=${K}: Systematic block at position ${i} should have packetIndex=${i}, got ${sysDataIndices[i]}`);
      }

      // Fountain repair packets start at K right after closingFrame and interleave manifest every 10 data frames
      const repairPhase = emitted.slice(closingFrame + 1);
      const repairDataIndices = repairPhase.filter(e => !e.includeManifest).map(e => e.packetIndex);
      assert(repairDataIndices[0] === K, `K=${K}: First fountain packet must be K=${K}, got ${repairDataIndices[0]}`);
      for (let i = 0; i < repairDataIndices.length; i++) {
        assert(repairDataIndices[i] === K + i, `K=${K}: Repair packet ${i} should be ${K + i}, got ${repairDataIndices[i]}`);
      }

      // Verify periodic manifests appear during repair phase (at offset 11, 22)
      assert(repairPhase[10].includeManifest === true, `K=${K}: Expected periodic manifest after 10 repair packets`);
      assert(repairPhase[21].includeManifest === true, `K=${K}: Expected second periodic manifest after 20 repair packets`);
    }
  });

  // TEST 3: Opt-in txStopAt100 pauses only after manifest + all K systematic blocks + closing manifest
  await runTest('Opt-in txStopAt100 single-pass pause (K=1, K=4, K=12)', async () => {
    for (const K of [1, 4, 12]) {
      const app = new AirgapApp();
      app.txStopAt100 = true;
      app.txMeta = { totalBlocksK: K };
      app.txState = 'STREAMING';
      app.txPacketIndex = 0;

      const requested = [];
      app.txWorker = {
        postMessage(msg) {
          requested.push(msg.payload);
        }
      };

      let paused = false;
      app._pauseTxStreaming = () => {
        paused = true;
        app.txState = 'PAUSED';
        if (app.txTimer) {
          clearInterval(app.txTimer);
          app.txTimer = null;
        }
      };

      // Stub globals used by _restartTxTimer
      const prevDoc = global.document;
      const prevI18n = global.i18n;
      const statusEl = { textContent: '' };
      global.document = { getElementById: (id) => (id === 'txStatusText' ? statusEl : null) };
      global.i18n = new I18nManager();

      let tickFn = null;
      const origSetInterval = global.setInterval;
      const origClearInterval = global.clearInterval;
      global.setInterval = (fn) => { tickFn = fn; return 123; };
      global.clearInterval = () => {};

      try {
        app._restartTxTimer();
        let safety = 0;
        while (!paused && safety < 50) {
          tickFn();
          safety++;
        }
        assert(paused === true, `K=${K}: Stream should pause when txStopAt100=true`);

        assert(requested[0].includeManifest === true, `K=${K}: First emitted frame must be initial manifest`);
        assert(requested[requested.length - 1].includeManifest === true, `K=${K}: Last emitted frame before pause must be closing manifest`);

        const dataIndices = requested.filter(r => !r.includeManifest).map(r => r.packetIndex);
        assert(dataIndices.length === K, `K=${K}: Expected exactly ${K} systematic blocks, got ${dataIndices.length}`);
        for (let i = 0; i < K; i++) {
          assert(dataIndices[i] === i, `K=${K}: Expected block ${i}, got ${dataIndices[i]}`);
        }
        assert(statusEl.textContent === I18N_DICTIONARY.en.txStatusComplete100, `K=${K}: Status text should show txStatusComplete100`);
      } finally {
        global.setInterval = origSetInterval;
        global.clearInterval = origClearInterval;
        global.document = prevDoc;
        global.i18n = prevI18n;
      }
    }
  });

  // TEST 4: Encoder worker repeated includeManifest never detaches manifest buffer
  await runTest('Encoder worker repeated includeManifest does not detach manifestPacket', async () => {
    const encoder = createWorkerHarness('worker-encoder.js');
    const source = new Uint8Array(1000);
    for (let i = 0; i < source.length; i++) source[i] = (i * 13 + 7) & 0xFF;

    await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: source.buffer.slice(0),
        fileName: 'secret.bin',
        fileSize: source.byteLength,
        mimeType: 'application/octet-stream',
        chunkSize: 256,
        isCompressed: false
      }
    });

    const ready = encoder.messages.find(m => m.type === 'ENCODER_READY');
    assert(ready, 'ENCODER_READY not emitted');
    encoder.clearMessages();

    // Request manifest 5 times interleaved with data packets
    for (let repeat = 0; repeat < 5; repeat++) {
      await encoder.send({
        type: 'GET_PACKET',
        payload: { packetIndex: 0xFFFFFFFF, includeManifest: true }
      });
      const pktMsg = encoder.messages.pop();
      assert(pktMsg && pktMsg.type === 'PACKET_GENERATED', `Manifest repeat #${repeat} failed`);
      const parsed = ProtocolEngine.deserializePacket(new Uint8Array(pktMsg.payload.packetData));
      assert(parsed && (parsed.flags & FLAGS.MANIFEST) !== 0, `Manifest repeat #${repeat} invalid packet`);
      const manifest = ProtocolEngine.deserializeManifest(parsed.payload);
      assert(manifest && manifest.fileName === 'secret.bin' && manifest.fileSize === 1000, `Manifest repeat #${repeat} corrupted`);
    }
  });

  // TEST 5: Late-joining receiver (uncompressed, padded last block) waits for manifest then verifies & trims
  await runTest('Late-joining receiver gates on manifest, trims padding to exact fileSize, verifies SHA-256 (uncompressed)', async () => {
    const encoder = createWorkerHarness('worker-encoder.js');
    const decoder = createWorkerHarness('worker-decoder.js');

    // 700 bytes with chunkSize 256 -> K = 3, padded to 768 bytes (68 bytes trailing padding)
    const source = new Uint8Array(700);
    for (let i = 0; i < source.length; i++) source[i] = (i * 29 + 11) & 0xFF;

    await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: source.buffer.slice(0),
        fileName: 'report.dat',
        fileSize: source.byteLength,
        mimeType: 'application/octet-stream',
        chunkSize: 256,
        isCompressed: false
      }
    });
    const ready = encoder.messages.find(m => m.type === 'ENCODER_READY');
    assert(ready && ready.payload.totalBlocksK === 3, 'Expected K=3');
    encoder.clearMessages();

    // Feed all K=3 systematic blocks WITHOUT frame 0 manifest
    for (let idx = 0; idx < 3; idx++) {
      await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: idx, includeManifest: false } });
      const pkt = encoder.messages.pop();
      await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.payload.packetData } });
    }

    const waitingMsg = decoder.messages.find(m => m.type === 'WAITING_FOR_MANIFEST');
    const prematureComplete = decoder.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(waitingMsg, 'Decoder must emit WAITING_FOR_MANIFEST when all K blocks solve without manifest');
    assert(!prematureComplete, 'Decoder must NOT emit DECODING_COMPLETE before manifest arrives');

    // Feed an extra fountain packet while waiting -> still no DECODING_COMPLETE
    decoder.clearMessages();
    await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: 3, includeManifest: false } });
    const extraPkt = encoder.messages.pop();
    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: extraPkt.payload.packetData } });
    assert(decoder.messages.length === 0, 'Extra data packets while awaiting manifest should be ignored cleanly');

    // Now deliver an interleaved manifest packet
    await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: 0xFFFFFFFF, includeManifest: true } });
    const manifestPkt = encoder.messages.pop();
    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPkt.payload.packetData } });

    const manifestAcquired = decoder.messages.find(m => m.type === 'MANIFEST_ACQUIRED');
    const completeMsg = decoder.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(manifestAcquired, 'Expected MANIFEST_ACQUIRED');
    assert(completeMsg, 'Expected DECODING_COMPLETE immediately upon manifest arrival');
    assert(completeMsg.payload.fileName === 'report.dat', `Expected fileName report.dat, got ${completeMsg.payload.fileName}`);
    assert(completeMsg.payload.fileSize === 700, `Expected trimmed fileSize 700, got ${completeMsg.payload.fileSize}`);
    assert(completeMsg.payload.reconstructedBuffer.byteLength === 700, `Expected buffer byteLength 700, got ${completeMsg.payload.reconstructedBuffer.byteLength}`);
    assert(completeMsg.payload.hashMatched === true, 'Expected hashMatched === true');
    assert(
      Buffer.compare(Buffer.from(source), Buffer.from(completeMsg.payload.reconstructedBuffer)) === 0,
      'Reconstructed bytes must be bit-exact'
    );
  });

  // TEST 6: Late-joining receiver with Deflate compression + dropped systematic block recovered via fountain repair
  await runTest('Late-joining receiver with Deflate compression + fountain repair + interleaved manifest', async () => {
    const encoder = createWorkerHarness('worker-encoder.js');
    const decoder = createWorkerHarness('worker-decoder.js');

    const text = 'AIRGAP-PROTOCOL-RELIABLE-FOUNTAIN-TRANSFER-'.repeat(120); // ~5160 bytes, highly compressible
    const source = new TextEncoder().encode(text);

    await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: source.buffer.slice(0),
        fileName: 'notes.txt',
        fileSize: source.byteLength,
        mimeType: 'text/plain',
        chunkSize: 128,
        isCompressed: true
      }
    });
    const ready = encoder.messages.find(m => m.type === 'ENCODER_READY');
    assert(ready && ready.payload.isCompressed === true, 'Expected payload to be compressed');
    const K = ready.payload.totalBlocksK;
    encoder.clearMessages();

    // Skip frame 0 manifest AND drop systematic block 0; feed blocks 1..K-1 plus fountain repair packets until solved
    let waiting = false;
    for (let idx = 1; idx < K + 20 && !waiting; idx++) {
      await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: idx, includeManifest: false } });
      const pkt = encoder.messages.pop();
      await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.payload.packetData } });
      if (decoder.messages.some(m => m.type === 'WAITING_FOR_MANIFEST')) {
        waiting = true;
      }
    }
    assert(waiting, 'Expected decoder to solve via fountain repair and enter WAITING_FOR_MANIFEST');
    assert(!decoder.messages.some(m => m.type === 'DECODING_COMPLETE'), 'Must not complete before manifest');

    // Deliver interleaved manifest
    decoder.clearMessages();
    await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: 0xFFFFFFFF, includeManifest: true } });
    const manifestPkt = encoder.messages.pop();
    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPkt.payload.packetData } });

    const completeMsg = decoder.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(completeMsg, 'Expected DECODING_COMPLETE after interleaved manifest');
    assert(completeMsg.payload.hashMatched === true, 'Expected SHA-256 hashMatched === true after decompression');
    assert(completeMsg.payload.fileName === 'notes.txt', 'Expected original filename notes.txt');
    assert(completeMsg.payload.fileSize === source.byteLength, `Expected exact original size ${source.byteLength}, got ${completeMsg.payload.fileSize}`);
    assert(
      Buffer.compare(Buffer.from(source), Buffer.from(completeMsg.payload.reconstructedBuffer)) === 0,
      'Decompressed payload must match original bit-for-bit'
    );
  });

  // TEST 7: Hash mismatch never shows Bit-Exact and blocks download in UI controller
  await runTest('SHA-256 mismatch sets hashMatched=false and UI shows verification failure warning', async () => {
    const encoder = createWorkerHarness('worker-encoder.js');
    const decoder = createWorkerHarness('worker-decoder.js');

    const source = new Uint8Array(300);
    for (let i = 0; i < source.length; i++) source[i] = i & 0xFF;

    await encoder.send({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: source.buffer.slice(0),
        fileName: 'tampered.bin',
        fileSize: source.byteLength,
        mimeType: 'application/octet-stream',
        chunkSize: 150,
        isCompressed: false
      }
    });
    const ready = encoder.messages.find(m => m.type === 'ENCODER_READY');
    encoder.clearMessages();

    // Feed both systematic blocks
    for (let idx = 0; idx < 2; idx++) {
      await encoder.send({ type: 'GET_PACKET', payload: { packetIndex: idx, includeManifest: false } });
      const pkt = encoder.messages.pop();
      await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.payload.packetData } });
    }

    // Craft a manifest with a mismatched SHA-256
    const badManifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'tampered.bin',
      fileSize: source.byteLength,
      mimeType: 'application/octet-stream',
      sha256: '0'.repeat(64),
      chunkSize: 150,
      totalBlocksK: 2,
      isCompressed: false,
      origSize: source.byteLength
    });
    const badManifestPacket = ProtocolEngine.serializePacket({
      fileId: ready.payload.fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: 2,
      flags: FLAGS.MANIFEST,
      payload: badManifestBytes
    });

    decoder.clearMessages();
    await decoder.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: badManifestPacket.buffer } });

    const completeMsg = decoder.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(completeMsg, 'Expected DECODING_COMPLETE');
    assert(completeMsg.payload.hashMatched === false, 'Expected hashMatched === false on SHA-256 mismatch');

    // Verify AirgapApp UI handling
    const prevDoc = global.document;
    const prevI18n = global.i18n;
    const prevLogger = global.Logger;
    const prevBlob = global.Blob;

    const elements = {
      rxStatusText: { textContent: '' },
      rxCompletionTitle: { textContent: '' },
      rxCompletionSha: { textContent: '' },
      btnDownloadReconstructed: { disabled: false },
      rxCompletionBanner: {
        classes: new Set(),
        classList: {
          add(...cls) { cls.forEach(c => elements.rxCompletionBanner.classes.add(c)); },
          remove(...cls) { cls.forEach(c => elements.rxCompletionBanner.classes.delete(c)); }
        }
      }
    };

    global.document = { getElementById: (id) => elements[id] || null };
    global.i18n = new I18nManager();
    global.Logger = { info() {}, success() {}, warn() {}, error() {} };
    global.Blob = class MockBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts; } };

    try {
      const app = new AirgapApp();

      // Test WAITING_FOR_MANIFEST UI transition
      app._handleRxWorkerMessage({ type: 'WAITING_FOR_MANIFEST', payload: { totalBlocksK: 2 } });
      assert(app.rxState === 'WAITING_FOR_MANIFEST', 'rxState should be WAITING_FOR_MANIFEST');
      assert(
        elements.rxStatusText.textContent === I18N_DICTIONARY.en.rxStatusWaitingManifest,
        'rxStatusText should show localized waiting-for-manifest copy'
      );

      // Test hash mismatch UI transition
      app._handleRxWorkerMessage({ type: 'DECODING_COMPLETE', payload: completeMsg.payload });
      assert(app.rxState === 'VERIFICATION_FAILED', 'rxState should be VERIFICATION_FAILED');
      assert(app.rxCompletedBlob === null, 'rxCompletedBlob must be null when hash fails');
      assert(elements.btnDownloadReconstructed.disabled === true, 'Download button must be disabled on hash mismatch');
      assert(!elements.rxCompletionSha.textContent.includes('Bit-Exact'), 'Must never display Bit-Exact on hash mismatch');
      assert(
        elements.rxStatusText.textContent === I18N_DICTIONARY.en.rxStatusHashMismatch,
        'rxStatusText should show localized verification failure warning'
      );
    } finally {
      global.document = prevDoc;
      global.i18n = prevI18n;
      global.Logger = prevLogger;
      global.Blob = prevBlob;
    }
  });

  console.log('\n===================================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('===================================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
