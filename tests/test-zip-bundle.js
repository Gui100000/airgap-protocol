/**
 * AirGap Protocol - Multi-File ZIP Auto-Bundle Verification Suite
 * Verifies:
 * 1. Single-file bypass preserves original bytes, filename, and MIME type without ZIP wrapping
 * 2. Multi-file ZIP local file headers, central directory headers, EOCD, store mode, and IEEE CRC-32 checksums
 * 3. Duplicate filename renaming (including case-insensitive collisions, extensionless files, dotfiles, and path sanitization)
 * 4. Empty input handling in both prepareTransmitterPayload and createZipArchive
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    failedTests++;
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

async function loadZipBundleModule() {
  const tsPath = path.join(__dirname, '../src/zip-bundle.ts');
  try {
    return await import(pathToFileURL(tsPath).href);
  } catch (nativeErr) {
    // Fallback for Node versions without native TypeScript stripping
    const ts = require('typescript');
    const source = fs.readFileSync(tsPath, 'utf8');
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    const mod = { exports: {} };
    const fn = new Function('exports', 'require', 'module', transpiled.outputText);
    fn(mod.exports, require, mod);
    if (!mod.exports.createZipArchive) {
      throw nativeErr;
    }
    return mod.exports;
  }
}

/**
 * Minimal independent ZIP parser to validate local headers, central directory, and EOCD.
 */
function parseZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();

  assert(bytes.length >= 22, `ZIP archive too short (${bytes.length} bytes)`);

  // Validate End of Central Directory (no comment -> last 22 bytes)
  const eocdOffset = bytes.length - 22;
  assert(
    view.getUint32(eocdOffset, true) === 0x06054b50,
    'Missing EOCD signature 0x06054b50',
  );
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const commentLen = view.getUint16(eocdOffset + 20, true);

  assert(diskEntries === totalEntries, 'Disk entry count must match total entry count');
  assert(commentLen === 0, 'Expected empty ZIP comment');
  assert(
    centralDirOffset + centralDirSize === eocdOffset,
    'Central directory offset + size must equal EOCD offset',
  );

  const entries = [];
  let cdPos = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    assert(
      view.getUint32(cdPos, true) === 0x02014b50,
      `Missing central directory signature at entry ${i}`,
    );
    const cdFlags = view.getUint16(cdPos + 8, true);
    const cdMethod = view.getUint16(cdPos + 10, true);
    const cdCrc = view.getUint32(cdPos + 16, true);
    const cdCompSize = view.getUint32(cdPos + 20, true);
    const cdUncompSize = view.getUint32(cdPos + 24, true);
    const cdNameLen = view.getUint16(cdPos + 28, true);
    const cdExtraLen = view.getUint16(cdPos + 30, true);
    const cdCommentLen = view.getUint16(cdPos + 32, true);
    const localHeaderOffset = view.getUint32(cdPos + 42, true);

    const cdName = decoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + cdNameLen));
    cdPos += 46 + cdNameLen + cdExtraLen + cdCommentLen;

    // Validate matching local file header
    assert(
      view.getUint32(localHeaderOffset, true) === 0x04034b50,
      `Missing local file header signature at offset ${localHeaderOffset}`,
    );
    const lhFlags = view.getUint16(localHeaderOffset + 6, true);
    const lhMethod = view.getUint16(localHeaderOffset + 8, true);
    const lhCrc = view.getUint32(localHeaderOffset + 14, true);
    const lhCompSize = view.getUint32(localHeaderOffset + 18, true);
    const lhUncompSize = view.getUint32(localHeaderOffset + 22, true);
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);

    const lhName = decoder.decode(
      bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lhNameLen),
    );
    assert(lhName === cdName, `Local name "${lhName}" !== central name "${cdName}"`);
    assert(lhFlags === cdFlags, 'Local and central bit flags must match');
    assert(lhMethod === cdMethod && lhMethod === 0, 'Compression method must be 0 (store)');
    assert(lhCrc === cdCrc, 'Local and central CRC-32 must match');
    assert(lhCompSize === cdCompSize && lhUncompSize === cdUncompSize && lhCompSize === lhUncompSize, 'Store mode sizes must match');

    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const data = bytes.subarray(dataStart, dataStart + lhUncompSize);

    entries.push({
      name: cdName,
      flags: cdFlags,
      method: cdMethod,
      crc32: cdCrc,
      size: lhUncompSize,
      data,
    });
  }

  assert(cdPos === eocdOffset, 'Central directory cursor must reach EOCD exactly');
  return { totalEntries, entries };
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - MULTI-FILE ZIP BUNDLE SUITE');
  console.log('====================================================\n');

  const {
    crc32,
    deduplicateFilenames,
    createZipArchive,
    prepareTransmitterPayload,
  } = await loadZipBundleModule();

  // TEST 1: IEEE CRC-32 standard check vector ("123456789" -> 0xCBF43926)
  process.stdout.write('• Testing: IEEE CRC-32 standard test vector ("123456789" === 0xCBF43926) ... ');
  try {
    const checkBytes = new TextEncoder().encode('123456789');
    const actual = crc32(checkBytes);
    assert(actual === 0xcbf43926, `Expected 0xCBF43926, got 0x${actual.toString(16)}`);
    assert(crc32(new Uint8Array(0)) === 0x00000000, 'Empty buffer CRC-32 must be 0');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Single-file bypass
  process.stdout.write('• Testing: Single-file bypass preserves original payload without ZIP wrapping ... ');
  try {
    const raw = new TextEncoder().encode('single-file-payload');
    const result = prepareTransmitterPayload([
      { name: 'secret.txt', bytes: raw, mime: 'text/plain' },
    ]);
    assert(result !== null, 'Single-file payload should not be null');
    assert(result.isBundle === false, 'Single file must set isBundle=false');
    assert(result.name === 'secret.txt', `Unexpected filename: ${result.name}`);
    assert(result.mime === 'text/plain', `Unexpected MIME: ${result.mime}`);
    assert(bytesEqual(result.bytes, raw), 'Single file bytes must be unchanged');
    assert(result.bundledFiles.length === 0, 'Single file must have empty bundledFiles');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Multi-file ZIP headers, store mode, UTF-8 flag, and CRC-32 values
  process.stdout.write('• Testing: Multi-file store-mode ZIP headers, offsets, and CRC-32 checksums ... ');
  try {
    const file1 = new TextEncoder().encode('-----BEGIN PGP PUBLIC KEY BLOCK-----\nABC123\n');
    const file2 = new TextEncoder().encode('{"version":3,"protocol":"airgap"}');
    const file3 = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80, 0x7f]);

    const payload = prepareTransmitterPayload([
      { name: 'keys.asc', bytes: file1, mime: 'application/pgp-keys' },
      { name: 'manifest.json', bytes: file2, mime: 'application/json' },
      { name: 'notes-日本語.bin', bytes: file3, mime: 'application/octet-stream' },
    ]);

    assert(payload !== null, 'Multi-file payload should not be null');
    assert(payload.isBundle === true, 'Multi-file payload must set isBundle=true');
    assert(
      payload.name === 'airgap-bundle-3-files.zip',
      `Unexpected bundle name: ${payload.name}`,
    );
    assert(payload.mime === 'application/zip', `Unexpected bundle MIME: ${payload.mime}`);
    assert(payload.bundledFiles.length === 3, 'Expected 3 bundled file summaries');

    const parsed = parseZip(payload.bytes);
    assert(parsed.totalEntries === 3, `Expected 3 ZIP entries, got ${parsed.totalEntries}`);

    const expected = [
      { name: 'keys.asc', data: file1 },
      { name: 'manifest.json', data: file2 },
      { name: 'notes-日本語.bin', data: file3 },
    ];

    for (let i = 0; i < expected.length; i++) {
      const entry = parsed.entries[i];
      assert(entry.name === expected[i].name, `Entry ${i} name mismatch: ${entry.name}`);
      assert(entry.method === 0, `Entry ${i} must use store mode (0)`);
      assert((entry.flags & 0x0800) !== 0, `Entry ${i} must set UTF-8 flag 0x0800`);
      assert(entry.crc32 === crc32(expected[i].data), `Entry ${i} CRC-32 mismatch`);
      assert(bytesEqual(entry.data, expected[i].data), `Entry ${i} byte payload mismatch`);
    }

    console.log(`✅ PASSED (${payload.bytes.length} B archive, 3 entries verified)`);
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Duplicate filename renaming and path sanitization
  process.stdout.write('• Testing: Duplicate filename renaming & path sanitization ... ');
  try {
    const renamed = deduplicateFilenames([
      'report.pdf',
      'report.pdf',
      'REPORT.PDF',
      'README',
      'README',
      '.env',
      '.env',
      '../unsafe/path\\file.txt',
      '',
      '',
    ]);

    const expectedNames = [
      'report.pdf',
      'report (2).pdf',
      'REPORT (3).PDF',
      'README',
      'README (2)',
      '.env',
      '.env (2)',
      'unsafe/path/file.txt',
      'file',
      'file (2)',
    ];

    assert(
      renamed.length === expectedNames.length,
      `Expected ${expectedNames.length} names, got ${renamed.length}`,
    );
    for (let i = 0; i < expectedNames.length; i++) {
      assert(
        renamed[i] === expectedNames[i],
        `Index ${i}: expected "${expectedNames[i]}", got "${renamed[i]}"`,
      );
    }

    // Verify duplicate names inside an actual ZIP archive
    const dupArchive = createZipArchive([
      { name: 'report.pdf', bytes: new TextEncoder().encode('first') },
      { name: 'report.pdf', bytes: new TextEncoder().encode('second') },
    ]);
    const parsedDup = parseZip(dupArchive.bytes);
    assert(parsedDup.entries[0].name === 'report.pdf', 'First duplicate keeps original name');
    assert(parsedDup.entries[1].name === 'report (2).pdf', 'Second duplicate renamed to report (2).pdf');
    assert(
      new TextDecoder().decode(parsedDup.entries[0].data) === 'first' &&
        new TextDecoder().decode(parsedDup.entries[1].data) === 'second',
      'Duplicate entries must retain distinct payloads',
    );

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Empty input handling
  process.stdout.write('• Testing: Empty input handling ... ');
  try {
    assert(
      prepareTransmitterPayload([]) === null,
      'prepareTransmitterPayload([]) must return null',
    );
    const emptyZip = createZipArchive([]);
    assert(emptyZip.bytes.length === 22, `Empty ZIP must be 22 bytes, got ${emptyZip.bytes.length}`);
    assert(emptyZip.entries.length === 0, 'Empty ZIP must have 0 entries');
    const parsedEmpty = parseZip(emptyZip.bytes);
    assert(parsedEmpty.totalEntries === 0, 'Parsed empty ZIP must have 0 entries');
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('❌ Unexpected test runner error:', err);
  process.exit(1);
});
