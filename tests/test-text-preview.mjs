/**
 * AirGap Protocol — Inline Text Preview & Clipboard Copy Verification Suite
 *
 * Runs directly on Node 22+ with native TypeScript type stripping:
 *   node tests/test-text-preview.mjs
 */

import assert from 'node:assert/strict';
import {
  copyTextToClipboard,
  decodeInlineTextPreview,
  INLINE_PREVIEW_DISPLAY_BYTES,
  INLINE_TEXT_MAX_BYTES,
  isTextPayloadCandidate,
} from '../src/text-preview.ts';

let passed = 0;

async function test(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  await fn();
  console.log('✅ PASSED');
  passed += 1;
}

const encoder = new TextEncoder();

async function run() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - INLINE TEXT PREVIEW SUITE');
  console.log('====================================================\n');

  await test('MIME type detection (text/*, json, xml, yaml, +json/+xml, parameters)', () => {
    assert.equal(isTextPayloadCandidate('text/plain', 'clipboard.txt'), true);
    assert.equal(isTextPayloadCandidate('TEXT/PLAIN; charset=utf-8', 'note.bin'), true);
    assert.equal(isTextPayloadCandidate('text/markdown', 'README'), true);
    assert.equal(isTextPayloadCandidate('application/json', 'payload'), true);
    assert.equal(isTextPayloadCandidate('application/problem+json', 'err'), true);
    assert.equal(isTextPayloadCandidate('application/xml', 'doc'), true);
    assert.equal(isTextPayloadCandidate('application/atom+xml', 'feed'), true);
    assert.equal(isTextPayloadCandidate('application/yaml', 'config'), true);
    assert.equal(isTextPayloadCandidate('application/x-yaml', 'config'), true);
    assert.equal(isTextPayloadCandidate('image/png', 'photo.png'), false);
    assert.equal(isTextPayloadCandidate('application/zip', 'archive.zip'), false);
    assert.equal(isTextPayloadCandidate('application/pdf', 'doc.pdf'), false);
  });

  await test('Extension fallback when mimeType is application/octet-stream or empty', () => {
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'config.yaml'), true);
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'README.MD'), true);
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'key.pem'), true);
    assert.equal(isTextPayloadCandidate('', 'notes.txt'), true);
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'archive.zip'), false);
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'image.png'), false);
    assert.equal(isTextPayloadCandidate('application/octet-stream', 'noext'), false);
  });

  await test('Valid UTF-8 text payload decodes cleanly without truncation', () => {
    const sample = '{\n  "tx_id": "0x9f8a2c41e7b03d12",\n  "nonce": 42,\n  "emoji": "🔐"\n}';
    const bytes = encoder.encode(sample);
    const preview = decodeInlineTextPreview({
      filename: 'clipboard.txt',
      mimeType: 'text/plain',
      originalSize: bytes.byteLength,
      data: bytes,
    });
    assert.ok(preview);
    assert.equal(preview.fullText, sample);
    assert.equal(preview.displayText, sample);
    assert.equal(preview.truncated, false);
    assert.equal(preview.lineCount, 5);
    assert.equal(preview.byteLength, bytes.byteLength);
  });

  await test('Invalid UTF-8 bytes labeled as text/plain return null cleanly', () => {
    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x80, 0xc0, 0xaf]);
    const preview = decodeInlineTextPreview({
      filename: 'corrupt.txt',
      mimeType: 'text/plain',
      originalSize: invalidUtf8.byteLength,
      data: invalidUtf8,
    });
    assert.equal(preview, null);
  });

  await test('Binary payload and oversized (> 256 KB) text payload return null', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(
      decodeInlineTextPreview({
        filename: 'image.png',
        mimeType: 'image/png',
        originalSize: pngBytes.byteLength,
        data: pngBytes,
      }),
      null,
    );

    const overCap = new Uint8Array(INLINE_TEXT_MAX_BYTES + 1).fill(0x61); // 'a'
    assert.equal(
      decodeInlineTextPreview({
        filename: 'huge.txt',
        mimeType: 'text/plain',
        originalSize: overCap.byteLength,
        data: overCap,
      }),
      null,
    );
  });

  await test('Text between 64 KB and 256 KB truncates displayText safely on UTF-8 boundaries while keeping fullText', () => {
    // Use 4-byte emoji '🔐' right across the 64 KB byte boundary to verify no split codepoints.
    const prefix = 'a'.repeat(INLINE_PREVIEW_DISPLAY_BYTES - 2);
    const full = `${prefix}🔐${'b'.repeat(1024)}`;
    const bytes = encoder.encode(full);
    assert.ok(bytes.byteLength > INLINE_PREVIEW_DISPLAY_BYTES);
    assert.ok(bytes.byteLength <= INLINE_TEXT_MAX_BYTES);

    const preview = decodeInlineTextPreview({
      filename: 'large.log',
      mimeType: 'text/plain',
      originalSize: bytes.byteLength,
      data: bytes,
    });
    assert.ok(preview);
    assert.equal(preview.truncated, true);
    assert.equal(preview.fullText, full);
    assert.equal(preview.displayText, prefix);
    assert.ok(encoder.encode(preview.displayText).byteLength <= INLINE_PREVIEW_DISPLAY_BYTES);
    assert.equal(preview.displayText.includes('\uFFFD'), false);
  });

  await test('Payload at exact 256 KB boundary succeeds and preserves full text', () => {
    const exactCap = new Uint8Array(INLINE_TEXT_MAX_BYTES).fill(0x78); // 'x'
    const preview = decodeInlineTextPreview({
      filename: 'exact-256k.txt',
      mimeType: 'text/plain',
      originalSize: exactCap.byteLength,
      data: exactCap,
    });
    assert.ok(preview);
    assert.equal(preview.truncated, true);
    assert.equal(preview.fullText.length, INLINE_TEXT_MAX_BYTES);
    assert.equal(preview.displayText.length, INLINE_PREVIEW_DISPLAY_BYTES);
  });

  await test('copyTextToClipboard uses navigator.clipboard.writeText when available', async () => {
    let written = '';
    const prevNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          async writeText(val) {
            written = val;
          },
        },
      },
    });
    try {
      const ok = await copyTextToClipboard('secret-key-123');
      assert.equal(ok, true);
      assert.equal(written, 'secret-key-123');
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNavigator,
      });
    }
  });

  await test('copyTextToClipboard falls back to document.execCommand("copy") when Clipboard API throws', async () => {
    let copiedValue = '';
    let removed = false;
    const prevNavigator = globalThis.navigator;
    const prevDocument = globalThis.document;

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          async writeText() {
            throw new Error('NotAllowedError');
          },
        },
      },
    });

    const fakeTextarea = {
      value: '',
      style: {},
      setAttribute() {},
      focus() {},
      select() {},
      setSelectionRange() {},
      remove() {
        removed = true;
      },
    };

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: {
          appendChild() {},
        },
        createElement(tag) {
          assert.equal(tag, 'textarea');
          return fakeTextarea;
        },
        execCommand(cmd) {
          assert.equal(cmd, 'copy');
          copiedValue = fakeTextarea.value;
          return true;
        },
      },
    });

    try {
      const ok = await copyTextToClipboard('offline-fallback-text');
      assert.equal(ok, true);
      assert.equal(copiedValue, 'offline-fallback-text');
      assert.equal(fakeTextarea.value, '');
      assert.equal(removed, true);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNavigator,
      });
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: prevDocument,
      });
    }
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, 0 Failed`);
  console.log('====================================================');
}

run().catch((err) => {
  console.error('❌ FAILED:', err);
  process.exit(1);
});
