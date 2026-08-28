/**
 * AirGap Protocol - AirgapUtilities Test Suite
 * Unit tests for AirgapUtilities methods including formatBytes
 */

const { AirgapUtilities } = require('../js/utilities.js');

let passedTests = 0;
let failedTests = 0;

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    console.error(`❌ FAILED: ${message}. Expected '${expected}', got '${actual}'`);
    failedTests++;
    throw new Error(`${message}: Expected '${expected}', got '${actual}'`);
  }
}

function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - UTILITIES TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Zero Bytes Handling
  process.stdout.write('• Testing: formatBytes with 0 bytes ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(0), '0 B', '0 bytes should return "0 B"');
    assertEqual(AirgapUtilities.formatBytes('0'), '0 B', 'String "0" should return "0 B"');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Byte Values (< 1024 B)
  process.stdout.write('• Testing: formatBytes for values < 1024 B ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(1), '1 B', '1 byte');
    assertEqual(AirgapUtilities.formatBytes(500), '500 B', '500 bytes');
    assertEqual(AirgapUtilities.formatBytes(1023), '1023 B', '1023 bytes');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Kilobyte Values (KB) & Default Decimal Precision (2 places)
  process.stdout.write('• Testing: formatBytes for Kilobytes (KB) ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(1024), '1.00 KB', '1024 B should be 1.00 KB');
    assertEqual(AirgapUtilities.formatBytes(1536), '1.50 KB', '1536 B should be 1.50 KB');
    assertEqual(AirgapUtilities.formatBytes(1024 * 500), '500.00 KB', '500 KB');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Megabyte Values (MB)
  process.stdout.write('• Testing: formatBytes for Megabytes (MB) ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(1024 * 1024), '1.00 MB', '1 MB');
    assertEqual(AirgapUtilities.formatBytes(1024 * 1024 * 2.5), '2.50 MB', '2.5 MB');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Gigabyte Values (GB)
  process.stdout.write('• Testing: formatBytes for Gigabytes (GB) ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(1024 * 1024 * 1024), '1.00 GB', '1 GB');
    assertEqual(AirgapUtilities.formatBytes(1024 * 1024 * 1024 * 3.75), '3.75 GB', '3.75 GB');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 6: Terabyte Values (TB) and Petabyte Values (PB)
  process.stdout.write('• Testing: formatBytes for Terabytes (TB) and Petabytes (PB) ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(Math.pow(1024, 4)), '1.00 TB', '1 TB');
    assertEqual(AirgapUtilities.formatBytes(Math.pow(1024, 5)), '1.00 PB', '1 PB');
    assertEqual(AirgapUtilities.formatBytes(Math.pow(1024, 4) * 1024), '1.00 PB', '1024 TB should format as 1.00 PB');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 7: Customizable Decimal Precision (0, 1, 2, 3 decimal places)
  process.stdout.write('• Testing: formatBytes customizable decimal precision ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(1536, 0), '2 KB', '1536 B with 0 decimals rounded to 2 KB');
    assertEqual(AirgapUtilities.formatBytes(1536, 1), '1.5 KB', '1536 B with 1 decimal');
    assertEqual(AirgapUtilities.formatBytes(1536, 2), '1.50 KB', '1536 B with 2 decimals');
    assertEqual(AirgapUtilities.formatBytes(1536, 3), '1.500 KB', '1536 B with 3 decimals');
    assertEqual(AirgapUtilities.formatBytes(1024 * 1024 * 1.23456, 3), '1.235 MB', '1.23456 MB with 3 decimals');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 8: Edge Cases & Invalid Inputs
  process.stdout.write('• Testing: formatBytes edge cases & invalid inputs ... ');
  try {
    assertEqual(AirgapUtilities.formatBytes(-100), '0 B', 'Negative numbers should return 0 B');
    assertEqual(AirgapUtilities.formatBytes('invalid'), '0 B', 'Non-numeric string should return 0 B');
    assertEqual(AirgapUtilities.formatBytes(NaN), '0 B', 'NaN should return 0 B');
    assertEqual(AirgapUtilities.formatBytes(null), '0 B', 'null should return 0 B');
    assertEqual(AirgapUtilities.formatBytes(undefined), '0 B', 'undefined should return 0 B');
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
