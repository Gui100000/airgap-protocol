/**
 * AirGap Protocol - i18n Translation Manager Test Suite
 * Unit tests for I18nManager.t, dictionary fallbacks, parameter substitution,
 * language switching, and edge cases.
 */

const { I18N_DICTIONARY, I18nManager, i18n } = require('../js/i18n.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    failedTests++;
    throw new Error(message);
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - I18N MANAGER TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Default language and basic dictionary translation lookup
  process.stdout.write('• Testing: Basic translation lookup in current language ... ');
  try {
    const manager = new I18nManager();
    assert(manager.currentLang === 'en', `Expected default lang 'en', got ${manager.currentLang}`);
    assert(manager.t('appTitle') === 'AirGap Protocol', `Expected 'AirGap Protocol', got '${manager.t('appTitle')}'`);

    manager.setLanguage('it');
    assert(manager.currentLang === 'it', `Expected lang 'it', got ${manager.currentLang}`);
    assert(manager.t('tabReceiver') === 'Ricevitore (RX)', `Expected 'Ricevitore (RX)', got '${manager.t('tabReceiver')}'`);

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Fallback behavior for missing keys
  process.stdout.write('• Testing: Key fallbacks (Missing in active lang -> Default EN -> Raw key) ... ');
  try {
    const manager = new I18nManager();

    // Inject mock dictionary entries to test fallback hierarchy cleanly
    I18N_DICTIONARY.en['onlyInEnKey'] = 'English Only Text';
    I18N_DICTIONARY.en['onlyInEnParamKey'] = 'Hello {name} in English';

    manager.setLanguage('it');
    // Key present in EN but missing in IT -> fallback to EN
    assert(manager.t('onlyInEnKey') === 'English Only Text', `Expected fallback to EN 'English Only Text', got '${manager.t('onlyInEnKey')}'`);
    assert(manager.t('onlyInEnParamKey', { name: 'Alice' }) === 'Hello Alice in English', `Expected parameter substitution on EN fallback, got '${manager.t('onlyInEnParamKey', { name: 'Alice' })}'`);

    // Key missing in both IT and EN -> fallback to raw key
    assert(manager.t('completelyMissingKey') === 'completelyMissingKey', `Expected raw key fallback, got '${manager.t('completelyMissingKey')}'`);
    assert(manager.t('missingWithParam_{count}', { count: 5 }) === 'missingWithParam_5', `Expected parameter substitution on raw key fallback, got '${manager.t('missingWithParam_{count}', { count: 5 })}'`);

    // Cleanup mock keys
    delete I18N_DICTIONARY.en['onlyInEnKey'];
    delete I18N_DICTIONARY.en['onlyInEnParamKey'];

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Parameter substitution
  process.stdout.write('• Testing: Parameter substitution (single, multiple, repeated, numbers, strings) ... ');
  try {
    const manager = new I18nManager();
    manager.setLanguage('en');

    // Single parameter substitution
    const countResult = manager.t('filesSelectedCount', { count: 3 });
    assert(countResult === '3 file(s) selected', `Expected '3 file(s) selected', got '${countResult}'`);

    // Multiple parameter substitution
    const exportResult = manager.t('exportLogSuccess', { lines: 150, sizeKB: 12.5, format: 'LOG' });
    assert(exportResult === 'Log exported: 150 entries (12.5 KB) in LOG format.', `Expected 'Log exported: 150 entries (12.5 KB) in LOG format.', got '${exportResult}'`);

    // Multiple occurrences of same parameter placeholder in text
    I18N_DICTIONARY.en['repeatedParamTest'] = 'Start {val} middle {val} end {val}';
    const repeatedResult = manager.t('repeatedParamTest', { val: 'X' });
    assert(repeatedResult === 'Start X middle X end X', `Expected 'Start X middle X end X', got '${repeatedResult}'`);
    delete I18N_DICTIONARY.en['repeatedParamTest'];

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Edge cases in parameter substitution & special characters
  process.stdout.write('• Testing: Edge cases (special regex characters, empty/undefined params) ... ');
  try {
    const manager = new I18nManager();
    manager.setLanguage('en');

    // Special regex characters in parameter values (e.g., $1, *, +, ?, ^, (), [])
    I18N_DICTIONARY.en['specialCharTest'] = 'Price is {price} and formula is {formula}';
    const specialValResult = manager.t('specialCharTest', { price: '$100.00', formula: '(a+b)*c?' });
    assert(specialValResult === 'Price is $100.00 and formula is (a+b)*c?', `Got '${specialValResult}'`);

    // Special regex characters in parameter key names (e.g. if key contains regex chars, though uncommon)
    I18N_DICTIONARY.en['regexKeyTest'] = 'Value is {item.name}';
    const specialKeyResult = manager.t('regexKeyTest', { 'item.name': 'Widget' });
    assert(specialKeyResult === 'Value is Widget', `Got '${specialKeyResult}'`);

    // Unmatched/extra parameters passed into t()
    const extraParamsResult = manager.t('filesSelectedCount', { count: 5, unused: 'test', another: 123 });
    assert(extraParamsResult === '5 file(s) selected', `Got '${extraParamsResult}'`);

    // Parameter value as 0 or false
    I18N_DICTIONARY.en['zeroFalseTest'] = 'Count: {count}, Active: {active}';
    const zeroFalseResult = manager.t('zeroFalseTest', { count: 0, active: false });
    assert(zeroFalseResult === 'Count: 0, Active: false', `Got '${zeroFalseResult}'`);

    // Cleanup
    delete I18N_DICTIONARY.en['specialCharTest'];
    delete I18N_DICTIONARY.en['regexKeyTest'];
    delete I18N_DICTIONARY.en['zeroFalseTest'];

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Language listener notifications & subscribe
  process.stdout.write('• Testing: Listener subscriptions and setLanguage invalid values ... ');
  try {
    const manager = new I18nManager();
    let notifiedLang = null;
    const unsubscribe = manager.subscribe(lang => {
      notifiedLang = lang;
    });

    manager.setLanguage('it');
    assert(notifiedLang === 'it', `Expected notification with 'it', got '${notifiedLang}'`);

    // Test invalid language code rejected
    manager.setLanguage('fr');
    assert(manager.currentLang === 'it', `Expected lang to remain 'it', got '${manager.currentLang}'`);

    // Test unsubscribe
    unsubscribe();
    manager.setLanguage('en');
    assert(manager.currentLang === 'en', `Expected lang 'en', got '${manager.currentLang}'`);
    assert(notifiedLang === 'it', `Listener should not have been called after unsubscribe`);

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

runTests().catch(err => {
  console.error('Test Suite Error:', err);
  process.exit(1);
});
