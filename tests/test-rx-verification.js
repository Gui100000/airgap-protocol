/**
 * AirGap Protocol - Receiver Manifest & SHA-256 Verification Regression Suite
 * Verifies fail-closed behavior for missing, malformed, and mismatched manifests,
 * valid completion behavior, and out-of-order (data-before-manifest) verification.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { ProtocolEngine, FLAGS } = require('../js/protocol.js');
const { GF2Solver } = require('../js/fountain.js');
const { i18n } = require('../js/i18n.js');
const { AirgapApp } = require('../js/app.js');

const workerCode = fs.readFileSync(path.join(__dirname, '..', 'js', 'worker-decoder.js'), 'utf8');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    failedTests++;
    throw new Error(message);
  }
}

function createWorkerHarness() {
  const messages = [];
  const selfObj = {
    postMessage(msg) {
      messages.push(msg);
    },
    onmessage: null
  };

  const sandbox = {
    self: selfObj,
    ProtocolEngine,
    FLAGS,
    GF2Solver,
    Uint8Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    Date,
    Number,
    Boolean,
    String,
    RegExp,
    Error,
    console
  };

  vm.runInNewContext(workerCode, sandbox, { filename: 'js/worker-decoder.js' });

  return {
    messages,
    async sendPacket(packetBytes) {
      const copy = packetBytes.slice();
      await selfObj.onmessage({
        data: {
          type: 'PROCESS_PACKET',
          payload: { rawBuffer: copy.buffer }
        }
      });
    },
    async reset() {
      await selfObj.onmessage({ data: { type: 'RESET_DECODER' } });
    }
  };
}

function createMockElement() {
  const classes = new Set();
  return {
    textContent: '',
    disabled: false,
    style: { display: '' },
    classList: {
      add(...cls) { cls.forEach(c => classes.add(c)); },
      remove(...cls) { cls.forEach(c => classes.delete(c)); },
      contains(c) { return classes.has(c); }
    }
  };
}

function createAppHarness() {
  const elements = {
    rxCompletionBanner: createMockElement(),
    rxCompletionTitle: createMockElement(),
    rxCompletionSha: createMockElement(),
    rxStatusText: createMockElement(),
    btnDownloadReconstructed: createMockElement()
  };

  const logs = [];
  const mockLogger = {
    success(tag, msg) { logs.push({ level: 'SUCCESS', tag, msg }); },
    error(tag, msg) { logs.push({ level: 'ERROR', tag, msg }); },
    warn(tag, msg) { logs.push({ level: 'WARN', tag, msg }); },
    info(tag, msg) { logs.push({ level: 'INFO', tag, msg }); }
  };

  global.document = {
    getElementById(id) {
      return elements[id] || null;
    }
  };
  global.i18n = i18n;
  global.Logger = mockLogger;

  const app = new AirgapApp();
  let chimePlayed = 0;
  let wakeLockReleased = 0;
  app._playChimeSuccess = () => { chimePlayed++; };
  app._releaseWakeLock = () => { wakeLockReleased++; };

  return {
    app,
    elements,
    logs,
    getChimePlayed: () => chimePlayed,
    getWakeLockReleased: () => wakeLockReleased
  };
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (err) {
    console.log('❌ FAILED:', err.message);
  }
}

async function runTests() {
  console.log('==========================================================');
  console.log('🧪 AIRGAP PROTOCOL - RX MANIFEST & SHA-256 VERIFICATION');
  console.log('==========================================================\n');

  const helloBytes = new TextEncoder().encode('hello');
  const helloSha256 = await ProtocolEngine.computeSHA256(helloBytes);

  // Case A: Single systematic packet (K=1, payload="hello") with NO manifest
  await runTest('Case A: Missing manifest fails closed in worker and AirgapApp', async () => {
    const worker = createWorkerHarness();
    const pktA = ProtocolEngine.serializePacket({
      fileId: 0x11223344,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: helloBytes
    });

    await worker.sendPacket(pktA);

    const waitingMsg = worker.messages.find(m => m.type === 'WAITING_FOR_MANIFEST');
    const prematureComplete = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(Boolean(waitingMsg), 'Expected WAITING_FOR_MANIFEST when manifest is missing');
    assert(!prematureComplete, 'Worker must not emit DECODING_COMPLETE before manifest arrives');

    const harness = createAppHarness();
    harness.app._onDecodingComplete({
      reconstructedBuffer: helloBytes.buffer.slice(0),
      fileName: 'airgap-received-11223344.bin',
      fileSize: helloBytes.byteLength,
      mimeType: 'application/octet-stream',
      sha256: helloSha256,
      expectedSha256: null,
      hashMatched: false,
      manifestPresent: false,
      manifestHashValid: false,
      durationMs: 10
    });

    assert(harness.app.rxState === 'VERIFICATION_FAILED', `Expected rxState VERIFICATION_FAILED, got ${harness.app.rxState}`);
    assert(harness.app.rxCompletedBlob === null, 'rxCompletedBlob must remain null');
    assert(harness.elements.rxCompletionTitle.textContent === i18n.t('rxVerificationFailed'), 'rxCompletionTitle must show rxVerificationFailed');
    assert(harness.elements.rxCompletionTitle.textContent !== i18n.t('rxStatusComplete'), 'rxCompletionTitle must not show rxStatusComplete');
    assert(harness.elements.rxStatusText.textContent === i18n.t('rxStatusHashMismatch'), 'rxStatusText must show rxStatusHashMismatch');
    assert(harness.elements.btnDownloadReconstructed.disabled === true, 'Download button must be disabled');
    assert(harness.elements.btnDownloadReconstructed.style.display === 'none', 'Download button must be hidden');
    assert(harness.elements.rxCompletionBanner.classList.contains('verification-failed'), 'Banner should have verification-failed class');
    assert(harness.getChimePlayed() === 0, 'Success chime must not play');
    assert(harness.logs.some(l => l.level === 'ERROR' && l.tag === 'RX'), 'Logger.error must be called for RX');
    assert(!harness.logs.some(l => l.level === 'SUCCESS'), 'Logger.success must not be called');
  });

  // Case B: Manifest with mismatched SHA-256 + systematic packet
  await runTest('Case B: Mismatched manifest SHA-256 fails closed in worker and AirgapApp', async () => {
    const worker = createWorkerHarness();
    const fileId = 0x22334455;
    const manifestPayload = ProtocolEngine.serializeManifest({
      fileName: 'hello.txt',
      fileSize: helloBytes.byteLength,
      mimeType: 'text/plain',
      sha256: '0'.repeat(64),
      chunkSize: helloBytes.byteLength,
      totalBlocksK: 1,
      isCompressed: false
    });

    const manifestPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: 1,
      flags: FLAGS.MANIFEST,
      payload: manifestPayload
    });
    const dataPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: helloBytes
    });

    await worker.sendPacket(manifestPkt);
    await worker.sendPacket(dataPkt);

    const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(Boolean(completeMsg), 'Expected DECODING_COMPLETE message');
    assert(completeMsg.payload.hashMatched === false, 'hashMatched must be false on SHA-256 mismatch');
    assert(completeMsg.payload.manifestPresent === true, 'manifestPresent must be true');
    assert(completeMsg.payload.expectedSha256 === '0'.repeat(64), 'expectedSha256 should match manifest hash');

    const harness = createAppHarness();
    harness.app._onDecodingComplete(completeMsg.payload);

    assert(harness.app.rxState === 'VERIFICATION_FAILED', `Expected rxState VERIFICATION_FAILED, got ${harness.app.rxState}`);
    assert(harness.app.rxCompletedBlob === null, 'rxCompletedBlob must remain null on mismatch');
    assert(harness.elements.rxCompletionTitle.textContent === i18n.t('rxVerificationFailed'), 'rxCompletionTitle must show rxVerificationFailed');
    assert(harness.elements.rxCompletionTitle.textContent !== i18n.t('rxStatusComplete'), 'rxCompletionTitle must not show rxStatusComplete');
    assert(harness.elements.rxStatusText.textContent === i18n.t('rxStatusHashMismatch'), 'rxStatusText must show rxStatusHashMismatch');
    assert(harness.elements.btnDownloadReconstructed.disabled === true, 'Download button must be disabled');
    assert(harness.elements.btnDownloadReconstructed.style.display === 'none', 'Download button must be hidden');
    assert(harness.getChimePlayed() === 0, 'Success chime must not play on mismatch');
    assert(harness.logs.some(l => l.level === 'ERROR' && l.tag === 'RX'), 'Logger.error must be called');
  });

  // Case C: Malformed manifest hashes (missing, non-string, wrong length, non-hex)
  await runTest('Case C: Malformed manifest hashes fail safely without TypeError', async () => {
    const malformedHashes = [undefined, null, 12345, { hash: helloSha256 }, '', 'deadbeef', 'z'.repeat(64)];

    for (let idx = 0; idx < malformedHashes.length; idx++) {
      const worker = createWorkerHarness();
      const fileId = 0x33445500 + idx;
      const manifestObj = {
        n: 'bad.bin',
        s: helloBytes.byteLength,
        m: 'application/octet-stream',
        c: helloBytes.byteLength,
        k: 1,
        z: 0,
        o: helloBytes.byteLength
      };
      if (malformedHashes[idx] !== undefined) {
        manifestObj.h = malformedHashes[idx];
      }

      const manifestPkt = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: 0xFFFFFFFF,
        totalBlocksK: 1,
        flags: FLAGS.MANIFEST,
        payload: new TextEncoder().encode(JSON.stringify(manifestObj))
      });
      const dataPkt = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: 0,
        totalBlocksK: 1,
        flags: FLAGS.SYSTEMATIC,
        payload: helloBytes
      });

      await worker.sendPacket(manifestPkt);
      await worker.sendPacket(dataPkt);

      const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
      assert(!errorMsg, `Unexpected DECODER_ERROR for malformed hash #${idx}: ${errorMsg ? errorMsg.payload.error : ''}`);

      const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
      assert(Boolean(completeMsg), `Expected DECODING_COMPLETE for malformed hash #${idx}`);
      assert(completeMsg.payload.hashMatched === false, `hashMatched must be false for malformed hash #${idx}`);
      assert(completeMsg.payload.expectedSha256 === null, `expectedSha256 must be null for malformed hash #${idx}`);
      assert(completeMsg.payload.manifestHashValid === false, `manifestHashValid must be false for malformed hash #${idx}`);

      const harness = createAppHarness();
      harness.app._onDecodingComplete(completeMsg.payload);
      assert(harness.app.rxCompletedBlob === null, `rxCompletedBlob must be null for malformed hash #${idx}`);
      assert(harness.app.rxState === 'VERIFICATION_FAILED', `rxState must be VERIFICATION_FAILED for malformed hash #${idx}`);
    }
  });

  // Case D: Valid transfer with matching manifest SHA-256
  await runTest('Case D: Valid manifest with matching SHA-256 succeeds and enables download', async () => {
    const worker = createWorkerHarness();
    const fileId = 0x44556677;
    const manifestPayload = ProtocolEngine.serializeManifest({
      fileName: 'hello.txt',
      fileSize: helloBytes.byteLength,
      mimeType: 'text/plain',
      sha256: helloSha256.toUpperCase(), // Verify case-insensitive hex comparison
      chunkSize: helloBytes.byteLength,
      totalBlocksK: 1,
      isCompressed: false
    });

    const manifestPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: 1,
      flags: FLAGS.MANIFEST,
      payload: manifestPayload
    });
    const dataPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: helloBytes
    });

    await worker.sendPacket(manifestPkt);
    await worker.sendPacket(dataPkt);

    const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    assert(Boolean(completeMsg), 'Expected DECODING_COMPLETE message');
    assert(completeMsg.payload.hashMatched === true, 'hashMatched must be true for matching SHA-256');
    assert(completeMsg.payload.expectedSha256 === helloSha256, 'expectedSha256 should be normalized lowercase');
    assert(completeMsg.payload.manifestPresent === true, 'manifestPresent must be true');

    const harness = createAppHarness();
    harness.app._onDecodingComplete(completeMsg.payload);

    assert(harness.app.rxState === 'COMPLETED', `Expected rxState COMPLETED, got ${harness.app.rxState}`);
    assert(harness.app.rxCompletedBlob !== null, 'rxCompletedBlob must be populated');
    assert(harness.app.rxCompletedName === 'hello.txt', 'rxCompletedName must match manifest');
    assert(harness.elements.rxCompletionTitle.textContent === i18n.t('rxStatusComplete'), 'rxCompletionTitle must show rxStatusComplete');
    assert(harness.elements.rxStatusText.textContent === i18n.t('rxStatusComplete'), 'rxStatusText must show rxStatusComplete');
    assert(harness.elements.btnDownloadReconstructed.disabled === false, 'Download button must be enabled');
    assert(harness.elements.btnDownloadReconstructed.style.display === '', 'Download button must be visible');
    assert(!harness.elements.rxCompletionBanner.classList.contains('verification-failed'), 'Banner should not have verification-failed class');
    assert(harness.getChimePlayed() === 1, 'Success chime must play once');
    assert(harness.logs.some(l => l.level === 'SUCCESS' && l.tag === 'RX'), 'Logger.success must be called');
  });

  // Case E: Data arrives before manifest for the same fileId
  await runTest('Case E: Out-of-order stream (data before manifest) stays unverified until late manifest verifies', async () => {
    const worker = createWorkerHarness();
    const fileId = 0x55667788;
    const dataPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0,
      totalBlocksK: 1,
      flags: FLAGS.SYSTEMATIC,
      payload: helloBytes
    });
    const manifestPkt = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: 1,
      flags: FLAGS.MANIFEST,
      payload: ProtocolEngine.serializeManifest({
        fileName: 'late-manifest.txt',
        fileSize: helloBytes.byteLength,
        mimeType: 'text/plain',
        sha256: helloSha256,
        chunkSize: helloBytes.byteLength,
        totalBlocksK: 1,
        isCompressed: false
      })
    });

    // Step 1: Data arrives first without manifest -> worker waits for manifest
    await worker.sendPacket(dataPkt);
    const waitingMsg = worker.messages.find(m => m.type === 'WAITING_FOR_MANIFEST');
    assert(Boolean(waitingMsg), 'Expected WAITING_FOR_MANIFEST when data arrives before manifest');
    assert(!worker.messages.some(m => m.type === 'DECODING_COMPLETE'), 'Must not emit DECODING_COMPLETE before manifest arrives');

    const harness = createAppHarness();
    harness.app._handleRxWorkerMessage(waitingMsg);
    assert(harness.app.rxState === 'WAITING_FOR_MANIFEST', 'App should enter WAITING_FOR_MANIFEST before manifest arrives');
    assert(harness.app.rxCompletedBlob === null, 'rxCompletedBlob must be null before manifest arrives');

    // Step 2: Matching manifest arrives later for the same fileId
    await worker.sendPacket(manifestPkt);
    const completions = worker.messages.filter(m => m.type === 'DECODING_COMPLETE');
    assert(completions.length === 1, `Expected 1 DECODING_COMPLETE event after manifest arrives, got ${completions.length}`);

    const verifiedComplete = completions[0];
    assert(verifiedComplete.payload.hashMatched === true, 'Late manifest should verify buffered payload');
    assert(verifiedComplete.payload.expectedSha256 === helloSha256, 'expectedSha256 should match late manifest');

    harness.app._onDecodingComplete(verifiedComplete.payload);
    assert(harness.app.rxState === 'COMPLETED', 'App should transition to COMPLETED after late manifest verification');
    assert(harness.app.rxCompletedBlob !== null, 'rxCompletedBlob should now be populated');
    assert(harness.elements.btnDownloadReconstructed.disabled === false, 'Download button should now be enabled');
    assert(harness.elements.btnDownloadReconstructed.style.display === '', 'Download button should now be visible');
    assert(!harness.elements.rxCompletionBanner.classList.contains('verification-failed'), 'Error banner class should be cleared');
    assert(harness.getChimePlayed() === 1, 'Success chime should play once after verified completion');
  });

  // Case F: Failed verification clears any previously verified rxCompletedBlob
  await runTest('Case F: Failed verification clears stale rxCompletedBlob from earlier transfer', async () => {
    const harness = createAppHarness();

    // First: valid completion
    harness.app._onDecodingComplete({
      reconstructedBuffer: helloBytes.buffer.slice(0),
      fileName: 'good.txt',
      fileSize: helloBytes.byteLength,
      mimeType: 'text/plain',
      sha256: helloSha256,
      expectedSha256: helloSha256,
      hashMatched: true,
      manifestPresent: true,
      durationMs: 100
    });
    assert(harness.app.rxCompletedBlob !== null, 'Expected rxCompletedBlob to be set on valid transfer');

    // Second: unverified completion (e.g. missing expectedSha256 even if hashMatched were spoofed)
    harness.app._onDecodingComplete({
      reconstructedBuffer: helloBytes.buffer.slice(0),
      fileName: 'spoof.bin',
      fileSize: helloBytes.byteLength,
      mimeType: 'application/octet-stream',
      sha256: helloSha256,
      expectedSha256: null,
      hashMatched: true,
      manifestPresent: false,
      durationMs: 100
    });

    assert(harness.app.rxState === 'VERIFICATION_FAILED', 'Spoofed hashMatched without expectedSha256 must fail');
    assert(harness.app.rxCompletedBlob === null, 'Stale rxCompletedBlob must be cleared');
    assert(harness.app.rxCompletedName === '', 'Stale rxCompletedName must be cleared');
    assert(harness.elements.btnDownloadReconstructed.disabled === true, 'Download button must be disabled');
  });

  console.log('\n==========================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('==========================================================\n');

  if (failedTests > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('Test Suite Error:', err);
  process.exit(1);
});
