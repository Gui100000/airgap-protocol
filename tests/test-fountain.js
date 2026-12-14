/**
 * AirGap Protocol - Mathematical Verification Suite v2.4.0
 * Comprehensive testing for OPTX-v2 wire framing, NIST Known Answer Tests (KAT),
 * Systematic Fountain Codes over GF(2), channel loss, burst loss, and stream compression.
 */

const { ProtocolEngine, FLAGS } = require('../js/protocol.js');
const { FountainCodec, GF2Solver, RobustSolitonDistribution, SplitMix32 } = require('../js/fountain.js');

const EXPECTED_TESTS = 13;

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - MATHEMATICAL VERIFICATION SUITE');
  console.log('====================================================\n');

  // TEST 1: NIST Known Answer Tests (KAT) for SHA-256
  process.stdout.write('• Testing: NIST Known Answer Tests (KAT) for SHA-256 (Native + JS Fallback) ... ');
  try {
    const katVectors = [
      { input: '', expected: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
      { input: 'abc', expected: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      { input: 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', expected: '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1' }
    ];

    for (const v of katVectors) {
      const data = new TextEncoder().encode(v.input);
      const hash1 = await ProtocolEngine.computeSHA256(data.buffer);
      assert(hash1 === v.expected, `computeSHA256 mismatch for '${v.input}'. Expected ${v.expected}, got ${hash1}`);

      const hash2 = ProtocolEngine._jsSHA256(data);
      assert(hash2 === v.expected, `_jsSHA256 fallback mismatch for '${v.input}'. Expected ${v.expected}, got ${hash2}`);
    }

    console.log('✅ PASSED (Bit-Exact Native & Pure JS Match)');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 2: OPTX-v2 20-Byte Wire Frame Serialize / Parse
  process.stdout.write('• Testing: OPTX-v2 20-Byte Wire Frame (Serialize / Parse) ... ');
  try {
    const payload = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50]);
    const frame = ProtocolEngine.serializePacket({
      fileId: 0x12345678,
      packetIndex: 42,
      totalBlocksK: 100,
      flags: FLAGS.SYSTEMATIC | FLAGS.COMPRESSED,
      payload
    });

    assert(frame.byteLength === 20 + 5, `Expected 25 bytes, got ${frame.byteLength}`);

    const parsed = ProtocolEngine.deserializePacket(frame);
    assert(parsed.magicValid === true, 'Magic invalid');
    assert(parsed.fileId === 0x12345678, 'FileId mismatch');
    assert(parsed.packetIndex === 42, 'PacketIndex mismatch');
    assert(parsed.totalBlocksK === 100, 'TotalBlocksK mismatch');
    assert(parsed.flags === (FLAGS.SYSTEMATIC | FLAGS.COMPRESSED), 'Flags mismatch');
    assert(parsed.payloadLen === 5, 'PayloadLength mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 3: Deflate-Raw Compression Round-Trip
  process.stdout.write('• Testing: Deflate Compression / Decompression Round-Trip ... ');
  try {
    const originalText = 'AIRGAP PROTOCOL '.repeat(500); // 8000 bytes of repetitive text
    const origBytes = new TextEncoder().encode(originalText);
    const compressed = await ProtocolEngine.compress(origBytes.buffer);
    assert(compressed.byteLength < origBytes.byteLength, 'Compression should reduce repetitive text size');

    const decompressed = await ProtocolEngine.decompress(compressed);
    const restoredText = new TextDecoder().decode(decompressed);
    assert(restoredText === originalText, 'Decompressed text must match original exactly');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 3B: Compression / Decompression Input Types, Error Handling, and Stream Fallbacks
  process.stdout.write('• Testing: Compression / Decompression Inputs, Error Paths & Fallbacks ... ');
  try {
    const origCompressionStream = globalThis.CompressionStream;
    const origDecompressionStream = globalThis.DecompressionStream;
    const origWarn = console.warn;
    const origError = console.error;

    const sampleText = 'OPTX-STREAM-HELPER '.repeat(200);
    const sampleBytes = new TextEncoder().encode(sampleText);

    try {
      // 1. Both Uint8Array and ArrayBuffer inputs for compress and decompress
      if (typeof origCompressionStream !== 'undefined' && typeof origDecompressionStream !== 'undefined') {
        const compFromUint8 = await ProtocolEngine.compress(sampleBytes);
        assert(compFromUint8 instanceof Uint8Array, 'compress(Uint8Array) must return Uint8Array');
        assert(compFromUint8.byteLength < sampleBytes.byteLength, 'compress(Uint8Array) should reduce repetitive payload size');

        const compArrayBuffer = compFromUint8.buffer.slice(
          compFromUint8.byteOffset,
          compFromUint8.byteOffset + compFromUint8.byteLength
        );
        const decompFromArrayBuffer = await ProtocolEngine.decompress(compArrayBuffer);
        assert(decompFromArrayBuffer instanceof Uint8Array, 'decompress(ArrayBuffer) must return Uint8Array');
        assert(new TextDecoder().decode(decompFromArrayBuffer) === sampleText, 'decompress(ArrayBuffer) must match original text');

        const compFromArrayBuffer = await ProtocolEngine.compress(sampleBytes.buffer);
        const decompFromUint8 = await ProtocolEngine.decompress(compFromArrayBuffer);
        assert(new TextDecoder().decode(decompFromUint8) === sampleText, 'compress(ArrayBuffer) -> decompress(Uint8Array) must match original text');
      }

      // 2. compress error fallback: logs warning and returns uncompressed Uint8Array
      const warnCalls = [];
      console.warn = (...args) => warnCalls.push(args);
      globalThis.CompressionStream = class FailingCompressionStream {
        constructor() {
          this.writable = {
            getWriter: () => ({
              write: () => {},
              close: () => {}
            })
          };
          this.readable = {
            getReader: () => ({
              read: async () => {
                throw new Error('Simulated CompressionStream failure');
              }
            })
          };
        }
      };

      const fallbackFromUint8 = await ProtocolEngine.compress(sampleBytes);
      assert(fallbackFromUint8 === sampleBytes, 'compress error fallback should return input Uint8Array');
      assert(warnCalls.length === 1, 'compress error fallback should log via console.warn');

      const fallbackFromBuf = await ProtocolEngine.compress(sampleBytes.buffer);
      assert(fallbackFromBuf instanceof Uint8Array, 'compress(ArrayBuffer) error fallback should return Uint8Array');
      assert(Buffer.compare(Buffer.from(fallbackFromBuf), Buffer.from(sampleBytes)) === 0, 'compress(ArrayBuffer) error fallback should preserve bytes');
      assert(warnCalls.length === 2, 'compress(ArrayBuffer) error fallback should log via console.warn');

      // 3. decompress error rethrow: logs error and rethrows
      const errorCalls = [];
      console.error = (...args) => errorCalls.push(args);
      const expectedDecompErr = new Error('Simulated DecompressionStream failure');
      globalThis.DecompressionStream = class FailingDecompressionStream {
        constructor() {
          this.writable = {
            getWriter: () => ({
              write: () => {},
              close: () => {}
            })
          };
          this.readable = {
            getReader: () => ({
              read: async () => {
                throw expectedDecompErr;
              }
            })
          };
        }
      };

      let caughtDecompErr = null;
      try {
        await ProtocolEngine.decompress(sampleBytes);
      } catch (err) {
        caughtDecompErr = err;
      }
      assert(caughtDecompErr === expectedDecompErr, 'decompress must rethrow stream errors');
      assert(errorCalls.length === 1, 'decompress error path must log via console.error');

      // 4. Unavailable stream globals fallback
      globalThis.CompressionStream = undefined;
      globalThis.DecompressionStream = undefined;

      const noStreamCompUint8 = await ProtocolEngine.compress(sampleBytes);
      assert(noStreamCompUint8 === sampleBytes, 'compress without CompressionStream should return input Uint8Array');

      const noStreamCompBuf = await ProtocolEngine.compress(sampleBytes.buffer);
      assert(noStreamCompBuf instanceof Uint8Array, 'compress(ArrayBuffer) without CompressionStream should return Uint8Array');
      assert(Buffer.compare(Buffer.from(noStreamCompBuf), Buffer.from(sampleBytes)) === 0, 'compress(ArrayBuffer) without CompressionStream should preserve bytes');

      const noStreamDecompUint8 = await ProtocolEngine.decompress(sampleBytes);
      assert(noStreamDecompUint8 instanceof Uint8Array, 'decompress(Uint8Array) without DecompressionStream should return Uint8Array');
      assert(Buffer.compare(Buffer.from(noStreamDecompUint8), Buffer.from(sampleBytes)) === 0, 'decompress(Uint8Array) without DecompressionStream should preserve bytes');

      const noStreamDecompBuf = await ProtocolEngine.decompress(sampleBytes.buffer);
      assert(noStreamDecompBuf instanceof Uint8Array, 'decompress(ArrayBuffer) without DecompressionStream should return Uint8Array');
      assert(Buffer.compare(Buffer.from(noStreamDecompBuf), Buffer.from(sampleBytes)) === 0, 'decompress(ArrayBuffer) without DecompressionStream should preserve bytes');
    } finally {
      globalThis.CompressionStream = origCompressionStream;
      globalThis.DecompressionStream = origDecompressionStream;
      console.warn = origWarn;
      console.error = origError;
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 4: Fountain Systematic Mode (0% loss, exactly K packets)
  process.stdout.write('• Testing: Fountain Systematic Mode (0% loss, K packets) ... ');
  try {
    const sourceData = new Uint8Array(2048);
    for (let i = 0; i < 2048; i++) sourceData[i] = (i * 17 + 3) & 0xFF;

    const chunkSize = 256;
    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    assert(K === 8, `Expected K=8, got ${K}`);

    const fileId = 0xAABBCCDD;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    for (let i = 0; i < K; i++) {
      const neighbors = FountainCodec.getPacketNeighbors(fileId, i, K, soliton);
      const payload = new Uint8Array(chunkSize);
      for (const n of neighbors) {
        FountainCodec.xorBuffers(payload, blocks[n]);
      }
      const res = solver.addPacket(i, payload, fileId);
      if (i === K - 1) {
        assert(res.isComplete === true, 'Should be 100% solved at exactly packet K-1 in systematic mode');
      }
    }

    const reconstructed = solver.reconstructBuffer(sourceData.byteLength);
    assert(Buffer.compare(Buffer.from(sourceData.buffer), Buffer.from(reconstructed)) === 0, 'Reconstruction mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 5: Channel Simulation (30% random loss + Fountain recovery)
  process.stdout.write('• Testing: Channel Simulation (30% random loss + Fountain recovery) ... ');
  try {
    const sourceData = new Uint8Array(4000);
    for (let i = 0; i < 4000; i++) sourceData[i] = (i ^ 0xAA) & 0xFF;

    const chunkSize = 200;
    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    const fileId = 0x11223344;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    let streamIndex = 0;
    let packetsReceived = 0;
    let isSolved = false;

    // Simulate 30% optical packet drop
    while (!isSolved && streamIndex < K * 6) {
      const isDropped = (Math.sin(streamIndex * 997) > 0.4); // ~30% deterministic drop
      if (!isDropped) {
        const neighbors = FountainCodec.getPacketNeighbors(fileId, streamIndex, K, soliton);
        const payload = new Uint8Array(chunkSize);
        for (const n of neighbors) {
          FountainCodec.xorBuffers(payload, blocks[n]);
        }
        const res = solver.addPacket(streamIndex, payload, fileId);
        isSolved = res.isComplete;
        packetsReceived++;
      }
      streamIndex++;
    }

    assert(isSolved === true, `Failed to solve. Received ${packetsReceived} packets, streamIndex=${streamIndex}`);
    const reconstructed = solver.reconstructBuffer(sourceData.byteLength);
    assert(Buffer.compare(Buffer.from(sourceData.buffer), Buffer.from(reconstructed)) === 0, 'Reconstruction mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 6: Extreme Burst Loss (70% early drop + Pure Fountain Repair)
  process.stdout.write('• Testing: Extreme Burst Loss (70% early drop + Fountain Repair) ... ');
  try {
    const sourceData = new Uint8Array(5000);
    for (let i = 0; i < 5000; i++) sourceData[i] = (i * 31) & 0xFF;

    const chunkSize = 250;
    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    const fileId = 0x99887766;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    let streamIndex = 0;
    let isSolved = false;

    while (!isSolved && streamIndex < K * 8) {
      // Drop first 70% of systematic packets
      const isBurstDrop = (streamIndex < Math.floor(K * 0.7));
      if (!isBurstDrop) {
        const neighbors = FountainCodec.getPacketNeighbors(fileId, streamIndex, K, soliton);
        const payload = new Uint8Array(chunkSize);
        for (const n of neighbors) {
          FountainCodec.xorBuffers(payload, blocks[n]);
        }
        const res = solver.addPacket(streamIndex, payload, fileId);
        isSolved = res.isComplete;
      }
      streamIndex++;
    }

    assert(isSolved === true, 'Failed to recover from extreme burst loss');
    const reconstructed = solver.reconstructBuffer(sourceData.byteLength);
    assert(Buffer.compare(Buffer.from(sourceData.buffer), Buffer.from(reconstructed)) === 0, 'Reconstruction mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 7: Large File 1.5MB Ingestion & Chunking Integrity
  process.stdout.write('• Testing: Large File 1.5MB Ingestion & Chunking Integrity ... ');
  try {
    const largeSize = 1.5 * 1024 * 1024; // 1.5 MB
    const largeBuffer = new Uint8Array(largeSize);
    for (let i = 0; i < largeSize; i += 1024) {
      largeBuffer[i] = (i & 0xFF);
    }

    const chunkSize = 380;
    const { K } = FountainCodec.chunkBuffer(largeBuffer.buffer, chunkSize);
    assert(K === Math.ceil(largeSize / chunkSize), 'K calculation mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 8: Per-Block Resolution Provenance (Systematic vs Fountain-Repaired)
  process.stdout.write('• Testing: GF2Solver Per-Block Provenance (blockStates: 0/1/2) ... ');
  try {
    const sourceData = new Uint8Array(3200);
    for (let i = 0; i < sourceData.length; i++) sourceData[i] = (i * 13 + 7) & 0xFF;

    const chunkSize = 200;
    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    assert(K === 16, `Expected K=16, got ${K}`);

    const fileId = 0xCAFEBABE;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    // Feed only even systematic packets (0, 2, 4, ..., 14)
    for (let i = 0; i < K; i += 2) {
      const neighbors = FountainCodec.getPacketNeighbors(fileId, i, K, soliton);
      const payload = new Uint8Array(chunkSize);
      for (const n of neighbors) FountainCodec.xorBuffers(payload, blocks[n]);
      const res = solver.addPacket(i, payload, fileId);
      assert(res.blockStates[i] === 1, `Expected blockStates[${i}] === 1 (systematic), got ${res.blockStates[i]}`);
    }

    // Odd indices must still be pending (0)
    for (let i = 1; i < K; i += 2) {
      assert(solver.blockStates[i] === 0, `Expected blockStates[${i}] === 0 (pending), got ${solver.blockStates[i]}`);
    }

    // Feed fountain repair packets (index >= K) until solved
    let idx = K;
    let solved = false;
    while (!solved && idx < K * 8) {
      const neighbors = FountainCodec.getPacketNeighbors(fileId, idx, K, soliton);
      const payload = new Uint8Array(chunkSize);
      for (const n of neighbors) FountainCodec.xorBuffers(payload, blocks[n]);
      const res = solver.addPacket(idx, payload, fileId);
      solved = res.isComplete;
      idx++;
    }

    assert(solved === true, 'Failed to solve mixed systematic + fountain stream');
    for (let i = 0; i < K; i++) {
      const expectedState = (i % 2 === 0) ? 1 : 2;
      assert(
        solver.blockStates[i] === expectedState,
        `Expected blockStates[${i}] === ${expectedState}, got ${solver.blockStates[i]}`
      );
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 9: Sparse Fisher-Yates Wire-Compatibility & Boundary Verification
  process.stdout.write('• Testing: Sparse Fisher-Yates Wire-Compatibility & Boundaries ... ');
  try {
    function referenceGetPacketNeighbors(fileId, packetIndex, totalBlocksK, soliton) {
      if (totalBlocksK <= 1) return [0];
      if (packetIndex < totalBlocksK) return [packetIndex];

      const seed = (fileId ^ Math.imul(packetIndex >>> 0, 0x9e3779b9)) >>> 0;
      const prng = new SplitMix32(seed);
      const degree = soliton ? soliton.sampleDegree(prng) : 2;

      const neighbors = [];
      const available = new Uint32Array(totalBlocksK);
      for (let i = 0; i < totalBlocksK; i++) available[i] = i;

      let remaining = totalBlocksK;
      for (let i = 0; i < degree; i++) {
        const idx = prng.nextInt(remaining);
        neighbors.push(available[idx]);
        available[idx] = available[remaining - 1];
        remaining--;
      }
      return neighbors;
    }

    function assertArraysEqual(actual, expected, label) {
      assert(
        actual.length === expected.length,
        `${label}: length mismatch (got ${actual.length}, expected ${expected.length})`
      );
      for (let i = 0; i < expected.length; i++) {
        assert(
          actual[i] === expected[i],
          `${label}: element[${i}] mismatch (got ${actual[i]}, expected ${expected[i]})`
        );
      }
    }

    const fileId = 0x12345678;
    const kValues = [1, 2, 8, 500, 4000, 16000];

    for (const K of kValues) {
      const soliton = new RobustSolitonDistribution(K);

      // Systematic indices (start, middle, end)
      const sysIndices = K === 1 ? [0] : [0, Math.floor(K / 2), K - 1];
      for (const idx of sysIndices) {
        assertArraysEqual(
          FountainCodec.getPacketNeighbors(fileId, idx, K, soliton),
          referenceGetPacketNeighbors(fileId, idx, K, soliton),
          `K=${K} systematic pkt=${idx}`
        );
      }

      // Repair indices with RobustSolitonDistribution
      const repairCount = K >= 4000 ? 40 : 100;
      for (let p = 0; p < repairCount; p++) {
        const pkt = K + p;
        assertArraysEqual(
          FountainCodec.getPacketNeighbors(fileId, pkt, K, soliton),
          referenceGetPacketNeighbors(fileId, pkt, K, soliton),
          `K=${K} repair pkt=${pkt}`
        );
      }

      // Boundary: degree === 1
      const deg1Soliton = { sampleDegree: () => 1 };
      for (let p = 0; p < 10; p++) {
        const pkt = K + p;
        assertArraysEqual(
          FountainCodec.getPacketNeighbors(fileId, pkt, K, deg1Soliton),
          referenceGetPacketNeighbors(fileId, pkt, K, deg1Soliton),
          `K=${K} degree=1 pkt=${pkt}`
        );
      }

      // Boundary: degree === K (full permutation)
      const degKSoliton = { sampleDegree: () => K };
      const fullPermCount = K >= 4000 ? 2 : 5;
      for (let p = 0; p < fullPermCount; p++) {
        const pkt = K + p;
        const actual = FountainCodec.getPacketNeighbors(fileId, pkt, K, degKSoliton);
        const expected = referenceGetPacketNeighbors(fileId, pkt, K, degKSoliton);
        assertArraysEqual(actual, expected, `K=${K} degree=K pkt=${pkt}`);
        assert(new Set(actual).size === K, `K=${K} degree=K pkt=${pkt}: expected ${K} distinct neighbors`);
      }

      // Boundary: soliton = null (defaults to degree 2)
      for (let p = 0; p < 10; p++) {
        const pkt = K + p;
        assertArraysEqual(
          FountainCodec.getPacketNeighbors(fileId, pkt, K, null),
          referenceGetPacketNeighbors(fileId, pkt, K, null),
          `K=${K} soliton=null pkt=${pkt}`
        );
      }
    }

    // Boundary: totalBlocksK === 0
    assertArraysEqual(
      FountainCodec.getPacketNeighbors(fileId, 5, 0, null),
      [0],
      'K=0 boundary'
    );

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 10: True Per-Block Constellation State Tracking (Systematic=1 vs Fountain Repaired=2)
  process.stdout.write('• Testing: Per-Block State Tracking (Systematic=1 vs Fountain Repaired=2) ... ');
  try {
    const sourceData = new Uint8Array(2560);
    for (let i = 0; i < sourceData.length; i++) sourceData[i] = (i * 13 + 7) & 0xFF;

    const chunkSize = 256;
    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    assert(K === 10, `Expected K=10, got ${K}`);

    const fileId = 0x55667788;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);
    const dropped = new Set([0, 3, 7]);

    // Deliver out-of-order systematic packets, skipping dropped indices
    for (let i = K - 1; i >= 0; i--) {
      if (dropped.has(i)) continue;
      const neighbors = FountainCodec.getPacketNeighbors(fileId, i, K, soliton);
      const payload = new Uint8Array(chunkSize);
      for (const n of neighbors) FountainCodec.xorBuffers(payload, blocks[n]);
      solver.addPacket(i, payload, fileId);
      assert(solver.blockStates[i] === 1, `Systematic block ${i} must have state 1`);
      for (const d of dropped) {
        assert(solver.blockStates[d] === 0, `Missing block ${d} must remain state 0`);
      }
    }
    assert(!solver.isComplete(), 'Should not be complete with 3 dropped systematic blocks');

    // Deliver fountain repair packets until complete
    let idx = K;
    while (!solver.isComplete() && idx < K * 8) {
      const neighbors = FountainCodec.getPacketNeighbors(fileId, idx, K, soliton);
      const payload = new Uint8Array(chunkSize);
      for (const n of neighbors) FountainCodec.xorBuffers(payload, blocks[n]);
      solver.addPacket(idx, payload, fileId);
      idx++;
    }

    assert(solver.isComplete(), 'Solver should complete with fountain repair packets');
    for (let i = 0; i < K; i++) {
      const expectedState = dropped.has(i) ? 2 : 1;
      assert(
        solver.blockStates[i] === expectedState,
        `Block ${i} expected state ${expectedState}, got ${solver.blockStates[i]}`
      );
    }

    const reconstructed = solver.reconstructBuffer(sourceData.byteLength);
    assert(Buffer.compare(Buffer.from(sourceData.buffer), Buffer.from(reconstructed)) === 0, 'Reconstruction mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 11: Large-K Decode (K=500, 30% random loss, byte-exact reconstruction)
  process.stdout.write('• Testing: Large-K Decode (K=500, 30% loss + Gaussian elimination) ... ');
  try {
    const KTarget = 500;
    const chunkSize = 256;
    const sourceData = new Uint8Array(KTarget * chunkSize);
    for (let i = 0; i < sourceData.length; i++) sourceData[i] = ((i * 29 + 13) ^ (i >>> 8)) & 0xFF;

    const { blocks, K } = FountainCodec.chunkBuffer(sourceData.buffer, chunkSize);
    assert(K === KTarget, `Expected K=${KTarget}, got ${K}`);

    const fileId = 0x55667788;
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    let streamIndex = 0;
    let isSolved = false;
    while (!isSolved && streamIndex < K * 4) {
      const isDropped = (Math.sin(streamIndex * 997) > 0.4); // ~30% deterministic drop
      if (!isDropped) {
        const neighbors = FountainCodec.getPacketNeighbors(fileId, streamIndex, K, soliton);
        const payload = new Uint8Array(chunkSize);
        for (const n of neighbors) {
          FountainCodec.xorBuffers(payload, blocks[n]);
        }
        const res = solver.addPacket(streamIndex, payload, fileId);
        isSolved = res.isComplete;
      }
      streamIndex++;
    }

    assert(isSolved === true, `Failed to solve K=${K} within stream limit`);
    assert(solver.rank === 0, `Expected rank=0 after full resolution, got ${solver.rank}`);
    for (let c = 0; c < K; c++) {
      assert(solver.colToPivots[c].size === 0, `Stale colToPivots entry at column ${c}`);
    }
    const reconstructed = solver.reconstructBuffer(sourceData.byteLength);
    assert(Buffer.compare(Buffer.from(sourceData.buffer), Buffer.from(reconstructed)) === 0, 'Large-K reconstruction mismatch');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }

  // TEST 12: Edge Cases (K=1, non-32-aligned K, and full-rank back-substitution)
  process.stdout.write('• Testing: GF2Solver Edge Cases (K=1, K=33/63, Back-Substitution) ... ');
  try {
    // 12a: K = 1
    const singleData = new Uint8Array(100);
    for (let i = 0; i < 100; i++) singleData[i] = (i * 7 + 1) & 0xFF;
    const solver1 = new GF2Solver(1, 100);
    const res1 = solver1.addPacket(0, singleData, 0x01020304);
    assert(res1.isComplete === true, 'K=1 should complete on first packet');
    assert(Buffer.compare(Buffer.from(singleData), Buffer.from(solver1.reconstructBuffer(100))) === 0, 'K=1 mismatch');

    // 12b: Non-32-aligned K values (33, 63) with loss
    for (const nonAlignedK of [33, 63]) {
      const chunkSize = 64;
      const data = new Uint8Array(nonAlignedK * chunkSize);
      for (let i = 0; i < data.length; i++) data[i] = (i * 19 + nonAlignedK) & 0xFF;
      const { blocks, K } = FountainCodec.chunkBuffer(data.buffer, chunkSize);
      const fileId = 0xCAFE0000 | K;
      const soliton = new RobustSolitonDistribution(K);
      const solver = new GF2Solver(K, chunkSize);

      let streamIndex = 0;
      let isSolved = false;
      while (!isSolved && streamIndex < K * 6) {
        if (streamIndex >= Math.floor(K * 0.5)) {
          const neighbors = FountainCodec.getPacketNeighbors(fileId, streamIndex, K, soliton);
          const payload = new Uint8Array(chunkSize);
          for (const n of neighbors) FountainCodec.xorBuffers(payload, blocks[n]);
          isSolved = solver.addPacket(streamIndex, payload, fileId).isComplete;
        }
        streamIndex++;
      }
      assert(isSolved === true, `Failed to solve K=${K}`);
      assert(Buffer.compare(Buffer.from(data), Buffer.from(solver.reconstructBuffer(data.byteLength))) === 0, `K=${K} mismatch`);
      for (let c = 0; c < K; c++) {
        assert(solver.colToPivots[c].size === 0, `Stale colToPivots entry for K=${K} col=${c}`);
      }
    }

    // 12c: Direct _solveFullSystem back-substitution with synchronized degree & colToPivots
    const bsK = 4;
    const bsChunk = 16;
    const bsBlocks = Array.from({ length: bsK }, (_, b) => {
      const arr = new Uint8Array(bsChunk);
      for (let j = 0; j < bsChunk; j++) arr[j] = ((b + 1) * 37 + j) & 0xFF;
      return arr;
    });
    const bsSolver = new GF2Solver(bsK, bsChunk);
    // Construct upper-triangular system:
    // row 0: b0 ^ b1 ^ b2
    // row 1: b1 ^ b3
    // row 2: b2 ^ b3
    // row 3: b3
    const rows = [
      [0, 1, 2],
      [1, 3],
      [2, 3],
      [3]
    ];
    for (let r = 0; r < rows.length; r++) {
      const mask = new Uint32Array(bsSolver.wordsPerEquation);
      const payload = new Uint8Array(bsChunk);
      for (const col of rows[r]) {
        mask[col >>> 5] |= (1 << (col & 31));
        FountainCodec.xorBuffers(payload, bsBlocks[col]);
      }
      bsSolver.pivotRows[r] = { mask, payload, degree: rows[r].length };
      bsSolver.rank++;
      bsSolver._indexPivotColumns(r, mask, r >>> 5);
    }
    bsSolver._solveFullSystem();
    assert(bsSolver.isComplete() === true, 'Back-substitution should resolve all blocks');
    assert(bsSolver.rank === 0, `Back-substitution expected rank=0, got ${bsSolver.rank}`);
    for (let b = 0; b < bsK; b++) {
      assert(bsSolver.colToPivots[b].size === 0, `Stale colToPivots at col ${b} after back-substitution`);
      assert(Buffer.compare(Buffer.from(bsBlocks[b]), Buffer.from(bsSolver.resolvedBlocks[b])) === 0, `Back-substitution block ${b} mismatch`);
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e && e.message ? e.message : e);
    failedTests++;
  }


  // TEST 8: File Manifest Serialization & Deserialization Coverage
  process.stdout.write("• Testing: File Manifest (Serialize / Deserialize / Defaults / Edge Cases) ... ");
  try {
    // 8a. Happy path with all explicit parameters
    const manifestInput = {
      fileName: "document_2026.pdf",
      fileSize: 1048576,
      mimeType: "application/pdf",
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      chunkSize: 512,
      totalBlocksK: 2048,
      isCompressed: true,
      origSize: 2097152
    };

    const serialized = ProtocolEngine.serializeManifest(manifestInput);
    assert(serialized instanceof Uint8Array, "Serialized output must be Uint8Array");

    const jsonString = new TextDecoder().decode(serialized);
    const rawObj = JSON.parse(jsonString);
    assert(rawObj.n === "document_2026.pdf", "Key n mismatch");
    assert(rawObj.s === 1048576, "Key s mismatch");
    assert(rawObj.m === "application/pdf", "Key m mismatch");
    assert(rawObj.h === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "Key h mismatch");
    assert(rawObj.c === 512, "Key c mismatch");
    assert(rawObj.k === 2048, "Key k mismatch");
    assert(rawObj.z === 1, "Key z mismatch for isCompressed=true");
    assert(rawObj.o === 2097152, "Key o mismatch");

    // Deserialization round-trip
    const deserialized = ProtocolEngine.deserializeManifest(serialized);
    assert(deserialized.fileName === manifestInput.fileName, "fileName roundtrip mismatch");
    assert(deserialized.fileSize === manifestInput.fileSize, "fileSize roundtrip mismatch");
    assert(deserialized.mimeType === manifestInput.mimeType, "mimeType roundtrip mismatch");
    assert(deserialized.sha256 === manifestInput.sha256, "sha256 roundtrip mismatch");
    assert(deserialized.chunkSize === manifestInput.chunkSize, "chunkSize roundtrip mismatch");
    assert(deserialized.totalBlocksK === manifestInput.totalBlocksK, "totalBlocksK roundtrip mismatch");
    assert(deserialized.isCompressed === true, "isCompressed roundtrip mismatch");
    assert(deserialized.origSize === manifestInput.origSize, "origSize roundtrip mismatch");

    // 8b. Default parameters
    const defaultManifestInput = {
      fileName: "test.txt",
      fileSize: 100,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      chunkSize: 100,
      totalBlocksK: 1
    };

    const defaultSerialized = ProtocolEngine.serializeManifest(defaultManifestInput);
    const defaultDeserialized = ProtocolEngine.deserializeManifest(defaultSerialized);

    assert(defaultDeserialized.mimeType === "application/octet-stream", "mimeType default fallback mismatch");
    assert(defaultDeserialized.isCompressed === false, "isCompressed default fallback mismatch");
    assert(defaultDeserialized.origSize === 100, "origSize default fallback to fileSize mismatch");

    // 8c. Edge cases: unicode/special characters, 0-byte file size
    const edgeManifestInput = {
      fileName: "🚀_special-chars_&_symbols.bin",
      fileSize: 0,
      mimeType: "custom/x-test",
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      chunkSize: 0,
      totalBlocksK: 0,
      isCompressed: false,
      origSize: 0
    };

    const edgeSerialized = ProtocolEngine.serializeManifest(edgeManifestInput);
    const edgeDeserialized = ProtocolEngine.deserializeManifest(edgeSerialized);

    assert(edgeDeserialized.fileName === "🚀_special-chars_&_symbols.bin", "Unicode fileName mismatch");
    assert(edgeDeserialized.fileSize === 0, "0-byte fileSize mismatch");
    assert(edgeDeserialized.mimeType === "custom/x-test", "Custom mimeType mismatch");

    // Invalid payload deserialization fallback
    const invalidDeserialized = ProtocolEngine.deserializeManifest(new Uint8Array([0xFF, 0xFF, 0xFF]));
    assert(invalidDeserialized === null, "Invalid binary payload should deserialize to null");

    console.log("✅ PASSED");
    passedTests++;
  } catch (e) {
    console.log("❌ FAILED:", e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================\n');

  if (failedTests > 0 || passedTests + failedTests !== EXPECTED_TESTS) {
    process.exitCode = 1;
  }
}

runTests().catch(err => {
  console.error('Test Suite Error:', err);
  process.exitCode = 1;
});
