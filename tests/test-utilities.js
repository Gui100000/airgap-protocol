/**
 * AirGap Protocol - Utilities Verification Suite
 * Unit tests for AirgapUtilities helper functions including CRC-32 KAT vectors and edge cases.
 */

const { AirgapUtilities } = require('../js/utilities.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    failedTests++;
    throw new Error(message);
  }
}

function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP UTILITIES - CRC32 VERIFICATION SUITE');
  console.log('====================================================\n');

  // TEST 1: Standard Known Answer Tests (KAT) for CRC-32
  process.stdout.write('• Testing: Standard Known Answer Tests (KAT) for CRC-32 ... ');
  try {
    const katVectors = [
      { input: '', expected: 0x00000000 },
      { input: 'a', expected: 0xE8B7BE43 },
      { input: 'abc', expected: 0x352441C2 },
      { input: '123456789', expected: 0xCBF43926 },
      { input: 'The quick brown fox jumps over the lazy dog', expected: 0x414FA339 }
    ];

    for (const v of katVectors) {
      const data = new TextEncoder().encode(v.input);
      const crc = AirgapUtilities._crc32(data);
      assert(
        crc === v.expected,
        `CRC32 mismatch for '${v.input}'. Expected 0x${v.expected.toString(16).toUpperCase().padStart(8, '0')}, got 0x${crc.toString(16).toUpperCase().padStart(8, '0')}`
      );
    }

    console.log('✅ PASSED (Bit-Exact KAT Match)');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Binary and Edge Case Data Sets
  process.stdout.write('• Testing: CRC-32 Binary Byte Sequences and Edge Cases ... ');
  try {
    const binaryCases = [
      { input: new Uint8Array([0x00]), expected: 0xD202EF8D },
      { input: new Uint8Array([0x00, 0xFF, 0x55, 0xAA]), expected: 0x6E130816 },
      { input: new Uint8Array(256).fill(0), expected: 0x0D968558 },
      { input: new Uint8Array(256).map((_, i) => i), expected: 0x29058C73 }
    ];

    for (const v of binaryCases) {
      const crc = AirgapUtilities._crc32(v.input);
      assert(
        crc === v.expected,
        `CRC32 mismatch for binary input length ${v.input.length}. Expected 0x${v.expected.toString(16).toUpperCase().padStart(8, '0')}, got 0x${crc.toString(16).toUpperCase().padStart(8, '0')}`
      );
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Return Type and Range Validation (Unsigned 32-bit Integer)
  process.stdout.write('• Testing: CRC-32 Unsigned 32-bit Integer Range ... ');
  try {
    const sample = new Uint8Array([1, 2, 3, 4, 5]);
    const crc = AirgapUtilities._crc32(sample);
    assert(Number.isInteger(crc), 'CRC-32 result must be an integer');
    assert(crc >= 0 && crc <= 0xFFFFFFFF, `CRC-32 result 0x${crc.toString(16)} out of range [0, 0xFFFFFFFF]`);

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================\n');

  if (failedTests > 0) process.exit(1);
}

runTests();
