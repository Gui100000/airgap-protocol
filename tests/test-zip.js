/**
 * AirGap Protocol - Zero-Dependency ZIP Bundler & Extractor Verification Suite
 * Verifies PKZIP Store-mode creation, UTF-8 bit flag (0x0800), duplicate filename
 * disambiguation, CRC-32 verification, unsupported compression rejection,
 * path-traversal sanitization, i18n keys, and OS unzip compatibility.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Helper to craft a raw Store-mode ZIP archive with arbitrary raw entry names
 * (bypassing createZipBundle's disambiguation) to test path-traversal sanitization
 * and error handling in extractZipBundle.
 */
function buildRawZip(rawEntries, crc32Fn) {
  const encoder = new TextEncoder();
  const parts = [];
  const meta = [];
  let offset = 0;

  for (const e of rawEntries) {
    const nameBytes = encoder.encode(e.name);
    const data = e.data instanceof Uint8Array ? e.data : encoder.encode(e.data);
    const crc = e.crcOverride !== undefined ? e.crcOverride : crc32Fn(data);
    const method = e.method !== undefined ? e.method : 0;
    const gpFlag = e.gpFlag !== undefined ? e.gpFlag : 0x0800;

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, gpFlag, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0x4821, true);
    lv.setUint16(12, 0x546b, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    parts.push(lfh, data);
    meta.push({ nameBytes, crc, size: data.length, offset, method, gpFlag });
    offset += lfh.length + data.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const m of meta) {
    const cdh = new Uint8Array(46 + m.nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, m.gpFlag, true);
    cv.setUint16(10, m.method, true);
    cv.setUint16(12, 0x4821, true);
    cv.setUint16(14, 0x546b, true);
    cv.setUint32(16, m.crc, true);
    cv.setUint32(20, m.size, true);
    cv.setUint32(24, m.size, true);
    cv.setUint16(28, m.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, m.offset, true);
    cdh.set(m.nameBytes, 46);

    parts.push(cdh);
    cdSize += cdh.length;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, meta.length, true);
  ev.setUint16(10, meta.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);
  parts.push(eocd);

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (err) {
    console.log(`❌ FAILED: ${err.message}`);
    failedTests++;
  }
}

async function main() {
  const { createZipBundle, extractZipBundle, crc32 } = await import('../src/zip.ts');
  const { appI18n } = await import('../src/i18n.ts');

  console.log('====================================================');
  console.log('📦 AIRGAP PROTOCOL - ZIP BUNDLER & EXTRACTOR TESTS');
  console.log('====================================================\n');

  // TEST 1: Basic Store-mode ZIP creation, UTF-8 0x0800 flags, and bit-exact extraction
  await runTest('Store-mode ZIP creation, UTF-8 flag (0x0800), and bit-exact extraction', async () => {
    const binaryPayload = new Uint8Array(4096);
    for (let i = 0; i < binaryPayload.length; i++) {
      binaryPayload[i] = (i * 37 + 13) & 0xff;
    }

    const inputFiles = [
      { name: 'quarterly-report.pdf', blob: new Blob([binaryPayload]) },
      { name: 'field-notes.txt', blob: new Blob(['Air-gapped optical transfer test\nLine 2']) },
      { name: 'empty.bin', blob: new Blob([new Uint8Array(0)]) }
    ];

    const zipBytes = await createZipBundle(inputFiles);
    assert(zipBytes instanceof Uint8Array && zipBytes.length > 0, 'Expected non-empty Uint8Array');

    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

    // Check Local File Header signature, UTF-8 flag (0x0800), and Store mode (0)
    assert(view.getUint32(0, true) === 0x04034b50, 'Missing local file header signature');
    assert((view.getUint16(6, true) & 0x0800) === 0x0800, 'Local header missing UTF-8 bit flag 0x0800');
    assert(view.getUint16(8, true) === 0, 'Local header must use Store mode (method 0)');

    // Check Central Directory Header UTF-8 flag (0x0800) and Store mode (0)
    const eocdOffset = zipBytes.length - 22;
    assert(view.getUint32(eocdOffset, true) === 0x06054b50, 'Missing EOCD signature');
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    assert(view.getUint32(cdOffset, true) === 0x02014b50, 'Missing central directory signature');
    assert((view.getUint16(cdOffset + 8, true) & 0x0800) === 0x0800, 'Central header missing UTF-8 bit flag 0x0800');
    assert(view.getUint16(cdOffset + 10, true) === 0, 'Central header must use Store mode (method 0)');

    // Extract and verify bit-exact contents
    const extracted = extractZipBundle(zipBytes);
    assert(extracted.length === 3, `Expected 3 entries, got ${extracted.length}`);
    assert(extracted[0].name === 'quarterly-report.pdf', `Unexpected name: ${extracted[0].name}`);
    assert(extracted[0].size === binaryPayload.length, 'Size mismatch for binary entry');
    const extractedBin = new Uint8Array(await extracted[0].blob.arrayBuffer());
    assert(bytesEqual(extractedBin, binaryPayload), 'Binary payload mismatch after extraction');

    assert(extracted[1].name === 'field-notes.txt', `Unexpected name: ${extracted[1].name}`);
    const extractedTxt = await extracted[1].blob.text();
    assert(extractedTxt === 'Air-gapped optical transfer test\nLine 2', 'Text payload mismatch');

    assert(extracted[2].name === 'empty.bin' && extracted[2].size === 0, 'Empty file extraction failed');
  });

  // TEST 2: Duplicate filename disambiguation
  await runTest('Duplicate filename disambiguation (case-insensitive & extensionless)', async () => {
    const zipBytes = await createZipBundle([
      { name: 'report.pdf', blob: new Blob(['v1']) },
      { name: 'report.pdf', blob: new Blob(['v2']) },
      { name: 'REPORT.PDF', blob: new Blob(['v3']) },
      { name: 'README', blob: new Blob(['r1']) },
      { name: 'README', blob: new Blob(['r2']) },
      { name: '.gitignore', blob: new Blob(['g1']) },
      { name: '.gitignore', blob: new Blob(['g2']) }
    ]);

    const extracted = extractZipBundle(zipBytes);
    const names = extracted.map((e) => e.name);
    assert(
      JSON.stringify(names) === JSON.stringify([
        'report.pdf',
        'report_2.pdf',
        'REPORT_3.PDF',
        'README',
        'README_2',
        '.gitignore',
        '.gitignore_2'
      ]),
      `Unexpected disambiguated names: ${JSON.stringify(names)}`
    );
    assert((await extracted[0].blob.text()) === 'v1', 'v1 content mismatch');
    assert((await extracted[1].blob.text()) === 'v2', 'v2 content mismatch');
    assert((await extracted[2].blob.text()) === 'v3', 'v3 content mismatch');
  });

  // TEST 3: UTF-8 Unicode and HTML-injection filenames
  await runTest('UTF-8 Unicode & HTML-special filenames round-trip safely', async () => {
    const xssName = '<img src=x onerror=alert(1)>.txt';
    const unicodeName = '日本語-résumé-🚀.txt';

    const zipBytes = await createZipBundle([
      { name: xssName, blob: new Blob(['safe content']) },
      { name: unicodeName, blob: new Blob(['こんにちは世界']) }
    ]);

    const extracted = extractZipBundle(zipBytes);
    assert(extracted.length === 2, 'Expected 2 extracted entries');
    assert(extracted[0].name === xssName, `XSS filename altered: ${extracted[0].name}`);
    assert(extracted[1].name === unicodeName, `Unicode filename altered: ${extracted[1].name}`);
    assert((await extracted[1].blob.text()) === 'こんにちは世界', 'UTF-8 content mismatch');
  });

  // TEST 4: CRC-32 mismatch rejection
  await runTest('CRC-32 mismatch detection rejects corrupted ZIP entries', async () => {
    const zipBytes = await createZipBundle([
      { name: 'secret.txt', blob: new Blob(['hello airgap world']) }
    ]);
    // Flip a byte inside the file payload (local header is 30 + 10 = 40 bytes)
    zipBytes[42] ^= 0xff;

    let threw = false;
    try {
      extractZipBundle(zipBytes);
    } catch (err) {
      threw = /CRC32_MISMATCH/.test(err.message);
    }
    assert(threw, 'Expected CRC32_MISMATCH error for corrupted payload byte');
  });

  // TEST 5: Unsupported compression method rejection (e.g., Deflate method 8)
  await runTest('Unsupported compression method (Deflate) rejected cleanly', async () => {
    const deflateZip = buildRawZip([
      { name: 'compressed.txt', data: 'fake deflate bytes', method: 8 }
    ], crc32);

    let threw = false;
    try {
      extractZipBundle(deflateZip);
    } catch (err) {
      threw = /UNSUPPORTED_COMPRESSION_METHOD_8/.test(err.message);
    }
    assert(threw, 'Expected UNSUPPORTED_COMPRESSION_METHOD_8 error');
  });

  // TEST 6: Path-traversal sanitization
  await runTest('Path-traversal sanitization strips ../, leading /, and backslashes', async () => {
    const maliciousZip = buildRawZip([
      { name: '../../etc/passwd', data: 'root:x:0:0' },
      { name: '/etc/shadow', data: 'shadow-data' },
      { name: '..\\..\\Windows\\System32\\win.ini', data: '[fonts]' },
      { name: 'nested/sub/dir/notes.txt', data: 'nested note' },
      { name: 'dir_only/', data: '' },
      { name: '../../../', data: 'weird-entry' }
    ], crc32);

    const extracted = extractZipBundle(maliciousZip);
    const names = extracted.map((e) => e.name);
    assert(
      JSON.stringify(names) === JSON.stringify([
        'passwd',
        'shadow',
        'win.ini',
        'notes.txt',
        'file_5'
      ]),
      `Unexpected sanitized names: ${JSON.stringify(names)}`
    );
    for (const entry of extracted) {
      assert(!entry.name.includes('/') && !entry.name.includes('\\') && !entry.name.includes('..'),
        `Unsafe path leaked in sanitized name: ${entry.name}`);
    }
  });

  // TEST 7: Bilingual EN/IT i18n strings exist
  await runTest('English and Italian i18n keys for receiver ZIP extraction exist', async () => {
    const results = {};
    for (const lang of ['en', 'it']) {
      appI18n.currentLang = lang;
      const heading = appI18n.t('rxExtractedFilesHeading', { count: 3 });
      const saveFile = appI18n.t('btnSaveFile');
      const saveAll = appI18n.t('btnSaveAllZip');
      assert(typeof heading === 'string' && heading.includes('3') && heading !== 'rxExtractedFilesHeading',
        `Missing rxExtractedFilesHeading in ${lang}`);
      assert(typeof saveFile === 'string' && saveFile.length > 0 && saveFile !== 'btnSaveFile',
        `Missing btnSaveFile in ${lang}`);
      assert(typeof saveAll === 'string' && saveAll.length > 0 && saveAll !== 'btnSaveAllZip',
        `Missing btnSaveAllZip in ${lang}`);
      results[lang] = { heading, saveFile, saveAll };
    }
    assert(results.en.heading !== results.it.heading, 'EN and IT headings should differ');
    assert(results.en.saveFile !== results.it.saveFile, 'EN and IT save labels should differ');
    assert(results.en.saveAll !== results.it.saveAll, 'EN and IT save-all labels should differ');
  });

  // TEST 8: Native OS unzip verification (when unzip binary is installed)
  await runTest('OS native unzip -t verifies generated ZIP archive integrity', async () => {
    const probe = spawnSync('unzip', ['-v'], { encoding: 'utf8' });
    if (probe.error) {
      process.stdout.write('(unzip not installed, skipping) ');
      return;
    }

    const zipBytes = await createZipBundle([
      { name: 'doc.txt', blob: new Blob(['AirGap ZIP OS verification']) },
      { name: 'doc.txt', blob: new Blob(['Duplicate file payload']) },
      { name: 'café-日本語.txt', blob: new Blob(['UTF-8 payload ✓']) }
    ]);
    const tmpZip = path.join(os.tmpdir(), `airgap-test-${Date.now()}.zip`);
    try {
      fs.writeFileSync(tmpZip, Buffer.from(zipBytes));
      const res = spawnSync('unzip', ['-t', tmpZip], { encoding: 'utf8' });
      assert(res.status === 0, `unzip -t failed (code ${res.status}): ${res.stdout} ${res.stderr}`);
      assert(res.stdout.includes('No errors detected'), `Unexpected unzip output: ${res.stdout}`);
    } finally {
      if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
    }
  });

  console.log('\n====================================================');
  console.log(`SUMMARY: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');
  process.exit(failedTests > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
