/**
 * AirGap Protocol - Bounded Decompression Regression Test Suite
 * Verifies streaming byte limits in ProtocolEngine.decompress and
 * manifest/decompression enforcement in js/worker-decoder.js.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { ProtocolEngine, FLAGS, MAX_DECOMPRESSED_BYTES } = require('../js/protocol.js');
const { FountainCodec, GF2Solver } = require('../js/fountain.js');

let passedTests = 0;
let failedTests = 0;
let unhandledRejections = [];

process.on('unhandledRejection', (reason) => {
  unhandledRejections.push(reason);
});

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Loads js/worker-decoder.js in an isolated VM context mimicking a Web Worker.
 */
function createDecoderWorkerHarness() {
  const messages = [];
  const selfObj = {
    postMessage(msg) {
      messages.push(msg);
    },
    onmessage: null
  };

  const sandbox = {
    self: selfObj,
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Error,
    Promise,
    Uint8Array,
    Uint32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    CompressionStream,
    DecompressionStream,
    crypto: globalThis.crypto,
    importScripts: (...scripts) => {
      for (const relPath of scripts) {
        const fullPath = path.resolve(__dirname, '../js', relPath);
        const code = fs.readFileSync(fullPath, 'utf8');
        vm.runInContext(code, context, { filename: fullPath });
      }
    }
  };

  const context = vm.createContext(sandbox);
  const workerPath = path.resolve(__dirname, '../js/worker-decoder.js');
  const workerCode = fs.readFileSync(workerPath, 'utf8');
  vm.runInContext(workerCode, context, { filename: workerPath });

  return {
    self: selfObj,
    messages,
    async send(data) {
      await selfObj.onmessage({ data });
    }
  };
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - DECOMPRESSION LIMIT TEST SUITE');
  console.log('====================================================\n');

  await runTest('MAX_DECOMPRESSED_BYTES equals 100 MB', async () => {
    assert(
      MAX_DECOMPRESSED_BYTES === 100 * 1024 * 1024,
      `Expected MAX_DECOMPRESSED_BYTES to be 104857600, got ${MAX_DECOMPRESSED_BYTES}`
    );
  });

  await runTest('Normal compressed round-trip within maxBytes succeeds', async () => {
    const originalText = 'AIRGAP BOUNDED DECOMPRESS '.repeat(400); // 10,400 bytes
    const origBytes = new TextEncoder().encode(originalText);
    const compressed = await ProtocolEngine.compress(origBytes);
    assert(compressed.byteLength < origBytes.byteLength, 'Expected compressed payload to be smaller');

    const restored = await ProtocolEngine.decompress(compressed, origBytes.byteLength);
    assert(restored.byteLength === origBytes.byteLength, `Expected ${origBytes.byteLength} bytes, got ${restored.byteLength}`);
    assert(new TextDecoder().decode(restored) === originalText, 'Restored text mismatch');
  });

  await runTest('ProtocolEngine.decompress rejects stream exceeding explicit maxBytes', async () => {
    const rawSize = 10 * 1024 * 1024; // 10 MB of zeros
    const compressed = await ProtocolEngine.compress(new Uint8Array(rawSize));
    assert(compressed.byteLength < 64 * 1024, `Expected high compression ratio, got ${compressed.byteLength} bytes`);

    let threw = false;
    try {
      await ProtocolEngine.decompress(compressed, 1024);
    } catch (err) {
      threw = true;
      assert(
        /exceeds maximum allowed size/i.test(err.message),
        `Unexpected error message: ${err.message}`
      );
    }
    assert(threw, 'Expected ProtocolEngine.decompress to throw when output exceeds maxBytes');
  });

  await runTest('ProtocolEngine.decompress rejects invalid maxBytes values', async () => {
    const compressed = await ProtocolEngine.compress(new Uint8Array([1, 2, 3, 4]));
    for (const invalidLimit of [-1, Number.NaN, '1024']) {
      let threw = false;
      try {
        await ProtocolEngine.decompress(compressed, invalidLimit);
      } catch (err) {
        threw = true;
      }
      assert(threw, `Expected error for invalid maxBytes=${String(invalidLimit)}`);
    }
  });

  await runTest('worker-decoder decodes normal compressed transfer with accurate origSize', async () => {
    const worker = createDecoderWorkerHarness();
    const originalText = 'AIRGAP VALID COMPRESSED STREAM '.repeat(300); // 9,300 bytes
    const origBytes = new TextEncoder().encode(originalText);
    const sha256 = await ProtocolEngine.computeSHA256(origBytes);
    const compressed = await ProtocolEngine.compress(origBytes);

    const chunkSize = 256;
    const { blocks, K } = FountainCodec.chunkBuffer(compressed, chunkSize);
    const fileId = 0x12340001;

    const manifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'valid.txt',
      fileSize: compressed.byteLength,
      mimeType: 'text/plain',
      sha256,
      chunkSize,
      totalBlocksK: K,
      isCompressed: true,
      origSize: origBytes.byteLength
    });

    const manifestPacket = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: K,
      flags: FLAGS.MANIFEST,
      payload: manifestBytes
    });

    await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.buffer } });
    assert(worker.messages.some(m => m.type === 'MANIFEST_ACQUIRED'), 'Expected MANIFEST_ACQUIRED');

    for (let i = 0; i < K; i++) {
      const pkt = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: i,
        totalBlocksK: K,
        flags: FLAGS.SYSTEMATIC | FLAGS.COMPRESSED,
        payload: blocks[i]
      });
      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.buffer } });
    }

    const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
    assert(!errorMsg, `Unexpected DECODER_ERROR: ${errorMsg && errorMsg.payload.error}`);
    assert(completeMsg, 'Expected DECODING_COMPLETE message');
    assert(completeMsg.payload.hashMatched === true, 'Expected SHA-256 hashMatched to be true');
    assert(completeMsg.payload.fileSize === origBytes.byteLength, 'Expected restored fileSize to match original');
    assert(
      new TextDecoder().decode(new Uint8Array(completeMsg.payload.reconstructedBuffer)) === originalText,
      'Restored content mismatch'
    );
  });

  await runTest('worker-decoder decodes compressed transfer when manifest.fileSize equals origSize (trailing padding)', async () => {
    const worker = createDecoderWorkerHarness();
    const originalText = 'AIRGAP WORKER ENCODER COMPAT '.repeat(300); // 8,700 bytes
    const origBytes = new TextEncoder().encode(originalText);
    const sha256 = await ProtocolEngine.computeSHA256(origBytes);
    const compressed = await ProtocolEngine.compress(origBytes);

    const chunkSize = 256;
    const { blocks, K } = FountainCodec.chunkBuffer(compressed, chunkSize);
    const fileId = 0x12340002;

    // Matches js/worker-encoder.js where fileSize and origSize are both uncompressed length
    const manifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'encoder-compat.txt',
      fileSize: origBytes.byteLength,
      mimeType: 'text/plain',
      sha256,
      chunkSize,
      totalBlocksK: K,
      isCompressed: true,
      origSize: origBytes.byteLength
    });

    const manifestPacket = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: K,
      flags: FLAGS.MANIFEST,
      payload: manifestBytes
    });

    await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.buffer } });
    for (let i = 0; i < K; i++) {
      const pkt = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: i,
        totalBlocksK: K,
        flags: FLAGS.SYSTEMATIC | FLAGS.COMPRESSED,
        payload: blocks[i]
      });
      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.buffer } });
    }

    const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
    assert(!errorMsg, `Unexpected DECODER_ERROR: ${errorMsg && errorMsg.payload.error}`);
    assert(completeMsg && completeMsg.payload.hashMatched === true, 'Expected valid SHA-256 match');
    assert(
      new TextDecoder().decode(new Uint8Array(completeMsg.payload.reconstructedBuffer)) === originalText,
      'Restored content mismatch'
    );
  });

  await runTest('worker-decoder emits DECODER_ERROR when decompressed stream exceeds manifest.origSize', async () => {
    const worker = createDecoderWorkerHarness();
    const rawSize = 10 * 1024 * 1024; // 10 MB
    const compressed = await ProtocolEngine.compress(new Uint8Array(rawSize)); // ~10203 bytes

    const chunkSize = 512;
    const { blocks, K } = FountainCodec.chunkBuffer(compressed, chunkSize);
    const fileId = 0xDEADBEEF;

    const manifestBytes = ProtocolEngine.serializeManifest({
      fileName: 'bomb.bin',
      fileSize: compressed.byteLength,
      mimeType: 'application/octet-stream',
      sha256: '0'.repeat(64),
      chunkSize,
      totalBlocksK: K,
      isCompressed: true,
      origSize: 1024
    });

    const manifestPacket = ProtocolEngine.serializePacket({
      fileId,
      packetIndex: 0xFFFFFFFF,
      totalBlocksK: K,
      flags: FLAGS.MANIFEST,
      payload: manifestBytes
    });

    await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.buffer } });

    for (let i = 0; i < K; i++) {
      const pkt = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: i,
        totalBlocksK: K,
        flags: FLAGS.SYSTEMATIC | FLAGS.COMPRESSED,
        payload: blocks[i]
      });
      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.buffer } });
    }

    const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
    const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
    assert(!completeMsg, 'Worker must NOT emit DECODING_COMPLETE when origSize is exceeded');
    assert(errorMsg, 'Worker must emit DECODER_ERROR when decompressed output exceeds manifest.origSize');
    assert(
      /exceeds maximum allowed size/i.test(errorMsg.payload.error),
      `Unexpected DECODER_ERROR message: ${errorMsg.payload.error}`
    );
  });

  await runTest('worker-decoder rejects invalid manifest.origSize values with DECODER_ERROR', async () => {
    const invalidOrigSizes = [
      MAX_DECOMPRESSED_BYTES + 1,
      -100,
      12.5,
      '1024'
    ];

    for (const badOrigSize of invalidOrigSizes) {
      const worker = createDecoderWorkerHarness();
      const manifestBytes = ProtocolEngine.serializeManifest({
        fileName: 'bad.bin',
        fileSize: 100,
        mimeType: 'application/octet-stream',
        sha256: '0'.repeat(64),
        chunkSize: 100,
        totalBlocksK: 1,
        isCompressed: true,
        origSize: badOrigSize
      });

      const manifestPacket = ProtocolEngine.serializePacket({
        fileId: 0x22223333,
        packetIndex: 0xFFFFFFFF,
        totalBlocksK: 1,
        flags: FLAGS.MANIFEST,
        payload: manifestBytes
      });

      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.buffer } });

      const acquiredMsg = worker.messages.find(m => m.type === 'MANIFEST_ACQUIRED');
      const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
      assert(!acquiredMsg, `Should not emit MANIFEST_ACQUIRED for invalid origSize=${String(badOrigSize)}`);
      assert(errorMsg, `Should emit DECODER_ERROR for invalid origSize=${String(badOrigSize)}`);
    }
  });

  await runTest('worker-decoder accepts legacy manifests with missing or zero origSize', async () => {
    for (const legacyOrigSize of [undefined, 0]) {
      const worker = createDecoderWorkerHarness();
      const originalText = 'LEGACY COMPRESSED STREAM '.repeat(200);
      const origBytes = new TextEncoder().encode(originalText);
      const sha256 = await ProtocolEngine.computeSHA256(origBytes);
      const compressed = await ProtocolEngine.compress(origBytes);

      const chunkSize = 256;
      const { blocks, K } = FountainCodec.chunkBuffer(compressed, chunkSize);
      const fileId = 0x55556666;

      // Construct raw manifest JSON manually to test missing or zero `o` field
      const rawManifestObj = {
        n: 'legacy.txt',
        s: compressed.byteLength,
        m: 'text/plain',
        h: sha256,
        c: chunkSize,
        k: K,
        z: 1
      };
      if (legacyOrigSize !== undefined) {
        rawManifestObj.o = legacyOrigSize;
      }
      const manifestBytes = new TextEncoder().encode(JSON.stringify(rawManifestObj));

      const manifestPacket = ProtocolEngine.serializePacket({
        fileId,
        packetIndex: 0xFFFFFFFF,
        totalBlocksK: K,
        flags: FLAGS.MANIFEST,
        payload: manifestBytes
      });

      await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: manifestPacket.buffer } });
      assert(worker.messages.some(m => m.type === 'MANIFEST_ACQUIRED'), `Expected MANIFEST_ACQUIRED for origSize=${legacyOrigSize}`);

      for (let i = 0; i < K; i++) {
        const pkt = ProtocolEngine.serializePacket({
          fileId,
          packetIndex: i,
          totalBlocksK: K,
          flags: FLAGS.SYSTEMATIC | FLAGS.COMPRESSED,
          payload: blocks[i]
        });
        await worker.send({ type: 'PROCESS_PACKET', payload: { rawBuffer: pkt.buffer } });
      }

      const completeMsg = worker.messages.find(m => m.type === 'DECODING_COMPLETE');
      const errorMsg = worker.messages.find(m => m.type === 'DECODER_ERROR');
      assert(!errorMsg, `Unexpected DECODER_ERROR for legacy origSize=${legacyOrigSize}: ${errorMsg && errorMsg.payload.error}`);
      assert(completeMsg && completeMsg.payload.hashMatched, `Expected successful decode for legacy origSize=${legacyOrigSize}`);
    }
  });

  // Give microtasks a tick to surface any stray unhandled rejections
  await new Promise(resolve => setTimeout(resolve, 25));
  assert(
    unhandledRejections.length === 0,
    `Detected ${unhandledRejections.length} unhandled promise rejection(s): ${unhandledRejections[0]}`
  );

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================\n');

  if (failedTests > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('Test Suite Error:', err);
  process.exit(1);
});
