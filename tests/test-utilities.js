/**
 * AirGap Protocol - Utilities Verification & Benchmark Suite
 * Verifies IEEE 802.3 CRC-32 lookup table correctness, table caching,
 * ZIP bundle binary structure (including empty and non-ASCII entries),
 * and 10 MB / 100 MB throughput against the bit-by-bit baseline.
 */

const { performance } = require('perf_hooks');
const { AirgapUtilities } = require('../js/utilities.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * Original bit-by-bit IEEE 802.3 CRC-32 reference implementation.
 */
function referenceCrc32(uint8Array) {
  let crc = ~0;
  for (let i = 0; i < uint8Array.length; i++) {
    crc ^= uint8Array[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
  }
  return (crc ^ ~0) >>> 0;
}

/**
 * Deterministic PRNG (xorshift32) for reproducible random buffers.
 */
function makeRandomBuffer(length, seed) {
  const buf = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = x & 0xFF;
  }
  return buf;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - UTILITIES & CRC-32 TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Known IEEE 802.3 CRC-32 Test Vectors & Empty Input
  process.stdout.write('• Testing: IEEE 802.3 CRC-32 vectors ("123456789" and empty input) ... ');
  try {
    const checkBytes = new TextEncoder().encode('123456789');
    const checkCrc = AirgapUtilities._crc32(checkBytes);
    assert(
      checkCrc === 0xCBF43926,
      `Expected 0xCBF43926 for "123456789", got 0x${checkCrc.toString(16).toUpperCase()}`
    );

    const emptyCrc = AirgapUtilities._crc32(new Uint8Array(0));
    assert(
      emptyCrc === 0x00000000,
      `Expected 0x00000000 for empty input, got 0x${emptyCrc.toString(16).toUpperCase()}`
    );

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }

  // TEST 2: Cached 256-entry Uint32Array Lookup Table
  process.stdout.write('• Testing: Cached CRC-32 lookup table reuse ... ');
  try {
    const table1 = AirgapUtilities._crc32Table;
    assert(table1 instanceof Uint32Array, 'AirgapUtilities._crc32Table must be a Uint32Array');
    assert(table1.length === 256, `Expected 256-entry table, got ${table1.length}`);

    AirgapUtilities._crc32(new Uint8Array([1, 2, 3]));
    const table2 = AirgapUtilities._crc32Table;
    assert(table1 === table2, 'Expected _crc32Table to be reused without reallocation');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }

  // TEST 3: Bit-by-Bit Reference Parity on Random Buffers
  process.stdout.write('• Testing: Bit-by-bit reference parity across random buffers ... ');
  try {
    const sizes = [1, 2, 7, 16, 255, 256, 1024, 16384, 65536];
    for (let idx = 0; idx < sizes.length; idx++) {
      const buf = makeRandomBuffer(sizes[idx], 0x9E3779B9 + idx * 1013);
      const actual = AirgapUtilities._crc32(buf);
      const expected = referenceCrc32(buf);
      assert(
        actual === expected,
        `CRC-32 mismatch for size ${sizes[idx]}: expected 0x${expected.toString(16)}, got 0x${actual.toString(16)}`
      );
      assert(
        actual >= 0 && actual <= 0xFFFFFFFF && Number.isInteger(actual),
        `CRC-32 must be an unsigned 32-bit integer, got ${actual}`
      );
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }

  // TEST 4: createZipBundle ZIP Headers, Empty Files, and Non-ASCII Filenames
  process.stdout.write('• Testing: createZipBundle ZIP headers (standard, empty, non-ASCII) ... ');
  try {
    const payload1 = new TextEncoder().encode('123456789');
    const payload2 = new Uint8Array(0);
    const payload3 = makeRandomBuffer(4096, 0xCAFEBABE);

    const inputFiles = [
      { name: 'sample.txt.part1', blob: new Blob([payload1]) },
      { name: 'empty.bin.part2', blob: new Blob([payload2]) },
      { name: '日本語-café-🚀.part3', blob: new Blob([payload3]) }
    ];

    const zipBlob = await AirgapUtilities.createZipBundle(inputFiles);
    assert(zipBlob instanceof Blob, 'createZipBundle must return a Blob');
    assert(zipBlob.type === 'application/zip', `Expected MIME type application/zip, got ${zipBlob.type}`);

    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

    const expectedPayloads = [payload1, payload2, payload3];
    const decoder = new TextDecoder();
    const localOffsets = [];
    let offset = 0;

    // 1. Validate Local File Headers and payloads
    for (let i = 0; i < inputFiles.length; i++) {
      localOffsets.push(offset);
      const sig = view.getUint32(offset, true);
      assert(sig === 0x04034b50, `Invalid local file header signature at entry ${i}: 0x${sig.toString(16)}`);

      const compression = view.getUint16(offset + 8, true);
      assert(compression === 0, `Expected Store compression (0), got ${compression}`);

      const crc = view.getUint32(offset + 14, true);
      const compSize = view.getUint32(offset + 18, true);
      const uncompSize = view.getUint32(offset + 22, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);

      const expectedCrc = referenceCrc32(expectedPayloads[i]);
      assert(crc === expectedCrc, `Local header CRC mismatch for entry ${i}`);
      assert(compSize === expectedPayloads[i].length, `Compressed size mismatch for entry ${i}`);
      assert(uncompSize === expectedPayloads[i].length, `Uncompressed size mismatch for entry ${i}`);
      assert(extraLen === 0, `Unexpected extra field length ${extraLen}`);

      const nameBytes = zipBytes.subarray(offset + 30, offset + 30 + nameLen);
      const decodedName = decoder.decode(nameBytes);
      assert(decodedName === inputFiles[i].name, `Filename mismatch: expected ${inputFiles[i].name}, got ${decodedName}`);

      const dataStart = offset + 30 + nameLen;
      const storedData = zipBytes.subarray(dataStart, dataStart + compSize);
      for (let b = 0; b < expectedPayloads[i].length; b++) {
        if (storedData[b] !== expectedPayloads[i][b]) {
          throw new Error(`Payload byte mismatch in entry ${i} at byte ${b}`);
        }
      }

      offset = dataStart + compSize;
    }

    // 2. Validate Central Directory Headers
    const cdStart = offset;
    for (let i = 0; i < inputFiles.length; i++) {
      const sig = view.getUint32(offset, true);
      assert(sig === 0x02014b50, `Invalid central directory signature at entry ${i}: 0x${sig.toString(16)}`);

      const crc = view.getUint32(offset + 16, true);
      const compSize = view.getUint32(offset + 20, true);
      const uncompSize = view.getUint32(offset + 24, true);
      const nameLen = view.getUint16(offset + 28, true);
      const relOffset = view.getUint32(offset + 42, true);

      assert(crc === referenceCrc32(expectedPayloads[i]), `CD header CRC mismatch for entry ${i}`);
      assert(compSize === expectedPayloads[i].length, `CD compressed size mismatch for entry ${i}`);
      assert(uncompSize === expectedPayloads[i].length, `CD uncompressed size mismatch for entry ${i}`);
      assert(relOffset === localOffsets[i], `CD local header offset mismatch for entry ${i}`);

      const cdName = decoder.decode(zipBytes.subarray(offset + 46, offset + 46 + nameLen));
      assert(cdName === inputFiles[i].name, `CD filename mismatch for entry ${i}`);

      offset += 46 + nameLen;
    }
    const cdSize = offset - cdStart;

    // 3. Validate End of Central Directory Record
    const eocdSig = view.getUint32(offset, true);
    assert(eocdSig === 0x06054b50, `Invalid EOCD signature: 0x${eocdSig.toString(16)}`);
    assert(view.getUint16(offset + 8, true) === inputFiles.length, 'EOCD disk record count mismatch');
    assert(view.getUint16(offset + 10, true) === inputFiles.length, 'EOCD total record count mismatch');
    assert(view.getUint32(offset + 12, true) === cdSize, 'EOCD central directory size mismatch');
    assert(view.getUint32(offset + 16, true) === cdStart, 'EOCD central directory offset mismatch');
    assert(offset + 22 === zipBytes.length, 'Trailing bytes found after EOCD');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }

  // TEST 5: Throughput Benchmark (10 MB and 100 MB vs bit-by-bit baseline)
  process.stdout.write('• Testing: CRC-32 throughput benchmark (10 MB & 100 MB vs baseline) ... ');
  try {
    const BASELINE_10MB_MS = 138.62;
    const BASELINE_100MB_MS = 1611.43;

    const buf10MB = makeRandomBuffer(10 * 1024 * 1024, 0x12345678);
    const buf100MB = makeRandomBuffer(100 * 1024 * 1024, 0x87654321);

    // Warmup JIT
    AirgapUtilities._crc32(buf10MB.subarray(0, 65536));

    const times10MB = [];
    let crc10 = 0;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      crc10 = AirgapUtilities._crc32(buf10MB);
      times10MB.push(performance.now() - t0);
    }
    const median10MB = median(times10MB);

    const times100MB = [];
    let crc100 = 0;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      crc100 = AirgapUtilities._crc32(buf100MB);
      times100MB.push(performance.now() - t0);
    }
    const median100MB = median(times100MB);

    // Sanity check results are valid uint32
    assert(crc10 >= 0 && crc10 <= 0xFFFFFFFF, '10 MB CRC out of uint32 range');
    assert(crc100 >= 0 && crc100 <= 0xFFFFFFFF, '100 MB CRC out of uint32 range');

    const speedup10MB = BASELINE_10MB_MS / median10MB;
    const speedup100MB = BASELINE_100MB_MS / median100MB;

    // Expect comfortably faster than the bit-by-bit baseline
    assert(
      median10MB < BASELINE_10MB_MS * 0.5,
      `10 MB CRC-32 too slow: ${median10MB.toFixed(2)} ms (baseline ${BASELINE_10MB_MS} ms)`
    );
    assert(
      median100MB < BASELINE_100MB_MS * 0.5,
      `100 MB CRC-32 too slow: ${median100MB.toFixed(2)} ms (baseline ${BASELINE_100MB_MS} ms)`
    );

    console.log(
      `✅ PASSED (10 MB: ${median10MB.toFixed(2)} ms [${speedup10MB.toFixed(2)}x vs ${BASELINE_10MB_MS} ms], ` +
      `100 MB: ${median100MB.toFixed(2)} ms [${speedup100MB.toFixed(2)}x vs ${BASELINE_100MB_MS} ms])`
    );
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');
  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
