import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appI18n } from '../src/i18n.ts';

const DICTIONARY = appI18n.getDictionary();

const ROOT = path.resolve(import.meta.dirname, '..');
const INDEX_HTML_PATH = path.join(ROOT, 'index.html');

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

test('EN and IT dictionaries have identical key sets and non-empty values', () => {
  const enKeys = Object.keys(DICTIONARY.en).sort();
  const itKeys = Object.keys(DICTIONARY.it).sort();

  const missingInIt = enKeys.filter((k) => !(k in DICTIONARY.it));
  const extraInIt = itKeys.filter((k) => !(k in DICTIONARY.en));

  assert.deepEqual(missingInIt, [], `Keys present in EN but missing in IT: ${missingInIt.join(', ')}`);
  assert.deepEqual(extraInIt, [], `Keys present in IT but missing in EN: ${extraInIt.join(', ')}`);

  for (const key of enKeys) {
    assert.equal(typeof DICTIONARY.en[key], 'string', `EN key "${key}" must be a string`);
    assert.ok(DICTIONARY.en[key].trim().length > 0, `EN key "${key}" must not be empty`);
    assert.equal(typeof DICTIONARY.it[key], 'string', `IT key "${key}" must be a string`);
    assert.ok(DICTIONARY.it[key].trim().length > 0, `IT key "${key}" must not be empty`);
  }
});

test('EN and IT translations have matching interpolation placeholders', () => {
  for (const key of Object.keys(DICTIONARY.en)) {
    const enPlaceholders = extractPlaceholders(DICTIONARY.en[key]);
    const itPlaceholders = extractPlaceholders(DICTIONARY.it[key]);
    assert.deepEqual(
      itPlaceholders,
      enPlaceholders,
      `Placeholder mismatch for key "${key}": EN=${JSON.stringify(enPlaceholders)} vs IT=${JSON.stringify(itPlaceholders)}`,
    );
  }
});

test('every data-i18n attribute in index.html resolves in both EN and IT dictionaries', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const attrRegex = /data-i18n="([^"]+)"/g;
  const referencedKeys: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(html)) !== null) {
    referencedKeys.push(match[1]);
  }

  assert.ok(referencedKeys.length > 0, 'Expected index.html to contain data-i18n attributes');

  const missingEn = referencedKeys.filter((k) => !(k in DICTIONARY.en));
  const missingIt = referencedKeys.filter((k) => !(k in DICTIONARY.it));

  assert.deepEqual(missingEn, [], `index.html references missing EN keys: ${missingEn.join(', ')}`);
  assert.deepEqual(missingIt, [], `index.html references missing IT keys: ${missingIt.join(', ')}`);
});

test('critical static controls in index.html declare data-i18n attributes', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const requiredIds = [
    'motionToggleBtn',
    'wasmStatusTitle',
    'wasmStatusDetail',
    'wasmRetryBtn',
    'rxOverlayTitle',
    'rxOverlayDesc',
    'rxBtnOverlayStart',
    'rxBtnOverlayRetry',
    'rxBtnOverlaySnapshot',
    'rxBtnInvert',
    'rxTextPreviewLabel',
    'rxBtnCopyLabel',
  ];

  for (const id of requiredIds) {
    const tagMatch = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch, `Could not find element #${id} in index.html`);
    assert.ok(
      /data-i18n="[^"]+"/.test(tagMatch[0]),
      `Element #${id} in index.html must declare a data-i18n attribute`,
    );
  }

  assert.match(
    html,
    /<div class="tx-file-list-heading"[^>]*data-i18n="txFileListHeading"/,
    '.tx-file-list-heading must declare data-i18n="txFileListHeading"',
  );
});

test('appI18n.t interpolates parameters cleanly in both EN and IT', () => {
  const prevLang = appI18n.currentLang;
  try {
    appI18n.currentLang = 'en';
    assert.equal(appI18n.t('motionOn'), 'MOTION: ON');
    assert.equal(
      appI18n.t('rxSnapshotFeedbackAllOk', { decoded: 3, total: 3 }),
      '3 of 3 snapshot(s) decoded successfully.',
    );

    appI18n.currentLang = 'it';
    assert.equal(appI18n.t('motionOn'), 'ANIMAZIONI: ON');
    assert.equal(
      appI18n.t('rxSnapshotFeedbackAllOk', { decoded: 3, total: 3 }),
      '3 di 3 foto decodificate con successo.',
    );
  } finally {
    appI18n.currentLang = prevLang;
  }
});
