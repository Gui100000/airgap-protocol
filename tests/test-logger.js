/**
 * AirGap Protocol - Logger Unit Tests
 * Verifies AirgapLogger._addEntry ID formatting and absence of deprecated substr calls.
 */

const fs = require('fs');
const path = require('path');
const { AirgapLogger } = require('../js/logger.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    failedTests++;
    throw new Error(message);
  }
}

function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - LOGGER UNIT TESTS');
  console.log('====================================================\n');

  const origDateNow = Date.now;
  const origMathRandom = Math.random;
  const origConsoleLog = console.log;
  const origConsoleWarn = console.warn;
  const origConsoleError = console.error;

  const suppressConsole = () => {
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};
  };

  const restoreConsole = () => {
    console.log = origConsoleLog;
    console.warn = origConsoleWarn;
    console.error = origConsoleError;
  };

  // TEST 1: Standard _addEntry ID formatting with typical Math.random() values
  process.stdout.write('• Testing: AirgapLogger._addEntry ID format (standard random values) ... ');
  try {
    const logger = new AirgapLogger(100);
    const fixedNow = 1700000001234;
    const sampleRandom = 0.123456789;
    const expectedSuffix = sampleRandom.toString(36).slice(2, 8);

    Date.now = () => fixedNow;
    Math.random = () => sampleRandom;
    suppressConsole();

    let entry;
    try {
      entry = logger._addEntry('INFO', 'TEST', 'Standard entry');
    } finally {
      Date.now = origDateNow;
      Math.random = origMathRandom;
      restoreConsole();
    }

    assert(expectedSuffix.length === 6, `Expected 6-char suffix, got '${expectedSuffix}'`);
    assert(entry.id === `${fixedNow}-${expectedSuffix}`, `Expected ID '${fixedNow}-${expectedSuffix}', got '${entry.id}'`);
    assert(entry.timestampMs === fixedNow, `Expected timestampMs ${fixedNow}, got ${entry.timestampMs}`);
    assert(/^\d+-[a-z0-9]{6}$/.test(entry.id), `ID '${entry.id}' did not match expected pattern`);

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Edge cases (Math.random() === 0 and short base-36 string)
  process.stdout.write('• Testing: AirgapLogger._addEntry ID format (0 and short base-36 edge cases) ... ');
  try {
    const logger = new AirgapLogger(100);
    const fixedNow = 1700000005678;

    Date.now = () => fixedNow;
    suppressConsole();

    let zeroEntry;
    let shortEntry;
    try {
      Math.random = () => 0; // '0'.slice(2, 8) === ''
      zeroEntry = logger._addEntry('DEBUG', 'EDGE', 'Zero random');

      Math.random = () => 0.5; // (0.5).toString(36) === '0.i' -> slice(2, 8) === 'i'
      shortEntry = logger._addEntry('WARN', 'EDGE', 'Short base-36 random');
    } finally {
      Date.now = origDateNow;
      Math.random = origMathRandom;
      restoreConsole();
    }

    assert(zeroEntry.id === `${fixedNow}-`, `Expected '${fixedNow}-' for Math.random() === 0, got '${zeroEntry.id}'`);
    assert(shortEntry.id === `${fixedNow}-i`, `Expected '${fixedNow}-i' for Math.random() === 0.5, got '${shortEntry.id}'`);

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Public methods and listeners receive formatted entries
  process.stdout.write('• Testing: AirgapLogger public methods and listener delivery ... ');
  try {
    const logger = new AirgapLogger(100);
    const received = [];
    logger.subscribe((entry) => received.push(entry));

    suppressConsole();
    try {
      logger.debug('DBG', 'd');
      logger.info('INF', 'i');
      logger.success('SUC', 's');
      logger.warn('WRN', 'w');
      logger.error('ERR', 'e');
    } finally {
      restoreConsole();
    }

    assert(received.length === 5, `Expected 5 listener notifications, got ${received.length}`);
    for (const entry of received) {
      assert(/^\d+-[a-z0-9]{0,6}$/.test(entry.id), `Unexpected entry ID format: '${entry.id}'`);
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Static check that deprecated String.prototype.substr is not used in logger.js or app.js
  process.stdout.write('• Testing: Zero deprecated substr calls in js/logger.js and js/app.js ... ');
  try {
    const deprecatedPattern = new RegExp('\\.sub' + 'str\\s*\\(');
    const filesToCheck = [
      path.join(__dirname, '..', 'js', 'logger.js'),
      path.join(__dirname, '..', 'js', 'app.js')
    ];

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert(!deprecatedPattern.test(content), `Found deprecated substr call in ${path.basename(filePath)}`);
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 SUMMARY: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests();
