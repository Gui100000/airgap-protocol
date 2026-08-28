/**
 * AirGap Protocol - AirgapLogger Unit & Integration Test Suite
 * Comprehensive testing for AirgapLogger._formatSessionTime edge cases,
 * privacy session timer formatting, public logging methods, and clear resets.
 */

const { AirgapLogger } = require('../js/logger.js');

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
  console.log('🧪 AIRGAP PROTOCOL - AIRGAPLOGGER TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Baseline T+00:00.0 formatting when timestamp equals sessionStartTime
  process.stdout.write('• Testing: _formatSessionTime baseline (timestamp == sessionStartTime) ... ');
  try {
    const logger = new AirgapLogger();
    const startTime = 1000000;
    logger.sessionStartTime = startTime;
    const formatted = logger._formatSessionTime(startTime);
    assert(formatted === 'T+00:00.0', `Expected T+00:00.0, got '${formatted}'`);
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Negative delta handling (timestamp < sessionStartTime)
  process.stdout.write('• Testing: _formatSessionTime negative delta (timestamp < sessionStartTime) ... ');
  try {
    const logger = new AirgapLogger();
    const startTime = 1000000;
    logger.sessionStartTime = startTime;
    const formatted = logger._formatSessionTime(startTime - 5000);
    assert(formatted === 'T+00:00.0', `Expected T+00:00.0, got '${formatted}'`);
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Sub-second / fractional tenths calculation
  process.stdout.write('• Testing: _formatSessionTime fractional tenths calculation ... ');
  try {
    const logger = new AirgapLogger();
    const startTime = 1000000;
    logger.sessionStartTime = startTime;

    assert(logger._formatSessionTime(startTime + 150) === 'T+00:00.1', '150ms should format to T+00:00.1');
    assert(logger._formatSessionTime(startTime + 999) === 'T+00:00.9', '999ms should format to T+00:00.9');
    assert(logger._formatSessionTime(startTime + 50) === 'T+00:00.0', '50ms should format to T+00:00.0');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Minute & second boundary transitions and zero-padding
  process.stdout.write('• Testing: _formatSessionTime minute/second boundaries & padding ... ');
  try {
    const logger = new AirgapLogger();
    const startTime = 1000000;
    logger.sessionStartTime = startTime;

    assert(logger._formatSessionTime(startTime + 59900) === 'T+00:59.9', '59.9s should format to T+00:59.9');
    assert(logger._formatSessionTime(startTime + 60000) === 'T+01:00.0', '60.0s should format to T+01:00.0');
    assert(logger._formatSessionTime(startTime + 65432) === 'T+01:05.4', '65.432s should format to T+01:05.4');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Large session durations (multi-digit minutes)
  process.stdout.write('• Testing: _formatSessionTime large session durations (100+ minutes) ... ');
  try {
    const logger = new AirgapLogger();
    const startTime = 1000000;
    logger.sessionStartTime = startTime;

    const deltaMs = (125 * 60 + 45) * 1000 + 700; // 125 mins, 45 secs, 700 ms
    assert(logger._formatSessionTime(startTime + deltaMs) === 'T+125:45.7', '125m 45.7s should format to T+125:45.7');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 6: Public logging API integration & formatted sessionTime insertion
  process.stdout.write('• Testing: Logger public API integration (_addEntry, info, exportAsText) ... ');
  try {
    const logger = new AirgapLogger();
    const entry = logger.info('TEST', 'Sample info message', { key: 'value' });
    assert(entry.tag === 'TEST', 'Tag mismatch');
    assert(entry.level === 'INFO', 'Level mismatch');
    assert(entry.message === 'Sample info message', 'Message mismatch');
    assert(typeof entry.sessionTime === 'string', 'sessionTime should be string');
    assert(entry.sessionTime.startsWith('T+'), 'sessionTime should start with T+');

    const exported = logger.exportAsText();
    assert(exported.includes(`[${entry.sessionTime}]`), 'Exported text should contain formatted session time');
    assert(exported.includes('Sample info message'), 'Exported text should contain message');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 7: Reset behavior on clear()
  process.stdout.write('• Testing: Logger clear() session timer reset ... ');
  try {
    const logger = new AirgapLogger();
    logger.sessionStartTime = Date.now() - 50000; // 50 seconds in past
    logger.info('TEST', 'Pre-clear entry');
    assert(logger.entries.length === 1, 'Should have 1 entry before clear');

    const oldStartTime = logger.sessionStartTime;
    // Wait slightly or force clear
    logger.clear();

    assert(logger.sessionStartTime >= oldStartTime, 'clear() should update sessionStartTime to now');
    assert(logger.entries.length === 1, 'clear() logs system info after resetting entries');
    assert(logger.entries[0].sessionTime === 'T+00:00.0', 'Post-clear entry sessionTime should be T+00:00.0');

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
