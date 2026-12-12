/**
 * AirGap Protocol - Localization Parity & Usage Verification Suite
 * Zero-dependency Node test verifying en/it dictionary parity, key usage,
 * removed dead keys, and I18nManager runtime behavior.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { I18N_DICTIONARY, I18nManager, i18n } = require('../js/i18n.js');

const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_HTML_PATH = path.join(ROOT_DIR, 'index.html');
const APP_JS_PATH = path.join(ROOT_DIR, 'js', 'app.js');

const REMOVED_UNUSED_KEYS = [
  'appSubtitle',
  'browseFiles',
  'noFileSelected',
  'filesSelectedCount',
  'fileDetails',
  'chunkSizeHelp',
  'eccHelp',
  'btnResumeTx',
  'rxTargetHint',
  'rxVerificationPassed',
  'rxVerificationFailed',
  'toolsTitle',
  'toolsSubtitle',
  'inspectorTitle',
  'inspectorDesc',
  'prefLanguage',
  'logsFilter',
  'close',
  'confirm',
  'cancel',
  'copied',
  'unsupportedBrowser'
];

let passedTests = 0;
let failedTests = 0;

function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (err) {
    console.log('❌ FAILED:', err.message);
    failedTests++;
  }
}

function extractPlaceholders(value) {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
}

function extractHtmlI18nKeys(html) {
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n(?:-(?:title|placeholder))?=["']([^"']+)["']/g)) {
    keys.add(match[1]);
  }
  return keys;
}

function extractJsI18nKeys(jsSource) {
  const keys = new Set();
  for (const match of jsSource.matchAll(/\bi18n\.t\(\s*['"]([^'"]+)['"]/g)) {
    keys.add(match[1]);
  }
  return keys;
}

console.log('====================================================');
console.log('🧪 AIRGAP PROTOCOL - I18N PARITY & USAGE TEST SUITE');
console.log('====================================================\n');

const enDict = I18N_DICTIONARY.en;
const itDict = I18N_DICTIONARY.it;
const enKeys = Object.keys(enDict);
const itKeys = Object.keys(itDict);

// TEST 1: en and it key parity, non-empty values, and placeholder parity
runTest('EN/IT locale key parity and interpolation placeholders', () => {
  assert.strictEqual(enKeys.length, itKeys.length, `Locale key count mismatch: en=${enKeys.length}, it=${itKeys.length}`);

  const enSet = new Set(enKeys);
  const itSet = new Set(itKeys);
  const missingInIt = enKeys.filter(k => !itSet.has(k));
  const missingInEn = itKeys.filter(k => !enSet.has(k));

  assert.deepStrictEqual(missingInIt, [], `Keys missing in it: ${missingInIt.join(', ')}`);
  assert.deepStrictEqual(missingInEn, [], `Keys missing in en: ${missingInEn.join(', ')}`);

  for (const key of enKeys) {
    assert.strictEqual(typeof enDict[key], 'string', `en.${key} must be a string`);
    assert.strictEqual(typeof itDict[key], 'string', `it.${key} must be a string`);
    assert.ok(enDict[key].trim().length > 0, `en.${key} must not be empty`);
    assert.ok(itDict[key].trim().length > 0, `it.${key} must not be empty`);

    const enPlaceholders = extractPlaceholders(enDict[key]);
    const itPlaceholders = extractPlaceholders(itDict[key]);
    assert.deepStrictEqual(
      enPlaceholders,
      itPlaceholders,
      `Placeholder mismatch for '${key}': en=${JSON.stringify(enPlaceholders)}, it=${JSON.stringify(itPlaceholders)}`
    );
  }
});

// TEST 2: Removed dead keys do not reappear, and errorCameraPermission is preserved
runTest('22 unused keys removed and active keys preserved', () => {
  for (const key of REMOVED_UNUSED_KEYS) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(enDict, key), false, `Unused key '${key}' still present in en`);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(itDict, key), false, `Unused key '${key}' still present in it`);
  }

  assert.strictEqual(Object.prototype.hasOwnProperty.call(enDict, 'errorCameraPermission'), true, 'errorCameraPermission must remain in en');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(itDict, 'errorCameraPermission'), true, 'errorCameraPermission must remain in it');
  assert.strictEqual(enKeys.length, 117, `Expected 117 keys in en, got ${enKeys.length}`);
  assert.strictEqual(itKeys.length, 117, `Expected 117 keys in it, got ${itKeys.length}`);
});

// TEST 3: Every data-i18n* attribute in index.html and i18n.t call in js/app.js exists in both locales
runTest('All index.html data-i18n* attributes and js/app.js i18n.t() keys exist in both locales', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const appJs = fs.readFileSync(APP_JS_PATH, 'utf8');

  const htmlKeys = extractHtmlI18nKeys(html);
  const jsKeys = extractJsI18nKeys(appJs);

  assert.ok(jsKeys.size > 0, 'Expected js/app.js to contain i18n.t() calls');

  const referencedKeys = new Set([...htmlKeys, ...jsKeys]);
  const missingInEn = [...referencedKeys].filter(k => !Object.prototype.hasOwnProperty.call(enDict, k));
  const missingInIt = [...referencedKeys].filter(k => !Object.prototype.hasOwnProperty.call(itDict, k));

  assert.deepStrictEqual(missingInEn, [], `Referenced keys missing in en: ${missingInEn.join(', ')}`);
  assert.deepStrictEqual(missingInIt, [], `Referenced keys missing in it: ${missingInIt.join(', ')}`);

  // When index.html declares data-i18n* attributes, enforce that zero dictionary keys are unreferenced
  if (htmlKeys.size > 0) {
    const unusedKeys = enKeys.filter(k => !referencedKeys.has(k));
    assert.deepStrictEqual(unusedKeys, [], `Unused localization keys found: ${unusedKeys.join(', ')}`);
  }
});

// TEST 4: I18nManager exports and runtime lookup behavior
runTest('I18nManager exports, translation lookup, interpolation, and unknown key fallback', () => {
  assert.strictEqual(typeof I18nManager, 'function', 'I18nManager class must be exported');
  assert.ok(i18n instanceof I18nManager, 'i18n singleton must be an instance of I18nManager');

  const manager = new I18nManager();
  assert.strictEqual(manager.currentLang, 'en');
  assert.strictEqual(manager.t('appTitle'), 'AirGap Protocol');
  assert.strictEqual(
    manager.t('exportLogSuccess', { lines: 12, sizeKB: '4.2', format: 'LOG' }),
    'Log exported: 12 entries (4.2 KB) in LOG format.'
  );
  assert.strictEqual(manager.t('nonExistentKey'), 'nonExistentKey');

  manager.currentLang = 'it';
  assert.strictEqual(manager.t('tabUtilities'), 'Suite Strumenti');
  assert.strictEqual(manager.t('nonExistentKey'), 'nonExistentKey');
});

console.log('\n====================================================');
console.log(`SUMMARY: ${passedTests} passed, ${failedTests} failed`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
}
