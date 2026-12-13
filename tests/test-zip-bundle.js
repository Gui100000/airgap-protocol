/**
 * AirGap Protocol - Multi-File ZIP Archive Bundler Verification Suite
 * Verifies standard ZIP structure, UTF-8 general-purpose bit 11 (0x0800),
 * colliding filename deduplication, Store method (0) with outer deflate-raw
 * compression, full Fountain encode/decode round-trip, and Utility Suite compatibility.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const { AirgapUtilities } = require('../js/utilities.js');
const { ProtocolEngine } = require('../js/protocol.js');
const { FountainCodec, GF2Solver, RobustSolitonDistribution } = require('../js/fountain.js');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function sha256Hex(uint8) {
  return crypto.createHash('sha256').update(Buffer.from(uint8)).digest('hex');
}

function hasUnzipBinary() {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function parseZipHeaders(uint8) {
  const view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
  const localHeaders = [];
  const centralHeaders = [];
  const decoder = new TextDecoder();

  let offset = 0;
  while (offset + 4 <= uint8.length && view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(uint8.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = uint8.subarray(dataStart, dataStart + compSize);

    localHeaders.push({ flags, method, crc, compSize, uncompSize, name, data, offset });
    offset = dataStart + compSize;
  }

  while (offset + 4 <= uint8.length && view.getUint32(offset, true) === 0x02014b50) {
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compSize = view.getUint32(offset + 20, true);
    const uncompSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(uint8.subarray(offset + 46, offset + 46 + nameLen));

    centralHeaders.push({ flags, method, crc, compSize, uncompSize, name, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }

  assert(offset + 22 <= uint8.length, 'Missing End of Central Directory record');
  assert(view.getUint32(offset, true) === 0x06054b50, 'Invalid EOCD signature');
  const totalEntries = view.getUint16(offset + 10, true);

  return { localHeaders, centralHeaders, totalEntries };
}

function verifyWithSystemUnzip(zipBytes, expectedFiles) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airgap-zip-test-'));
  const zipPath = path.join(tmpDir, 'bundle.zip');
  const extractDir = path.join(tmpDir, 'out');
  fs.mkdirSync(extractDir);
  fs.writeFileSync(zipPath, Buffer.from(zipBytes));

  try {
    execFileSync('unzip', ['-t', zipPath], { stdio: 'pipe' });
    execFileSync('unzip', ['-q', zipPath, '-d', extractDir], { stdio: 'pipe' });

    const extractedNames = fs.readdirSync(extractDir).sort();
    const expectedNames = expectedFiles.map(f => f.expectedName).sort();
    assert(
      JSON.stringify(extractedNames) === JSON.stringify(expectedNames),
      `Extracted filenames mismatch. Expected ${JSON.stringify(expectedNames)}, got ${JSON.stringify(extractedNames)}`
    );

    for (const f of expectedFiles) {
      const extractedBytes = fs.readFileSync(path.join(extractDir, f.expectedName));
      assert(
        sha256Hex(extractedBytes) === sha256Hex(f.bytes),
        `SHA-256 mismatch for extracted file "${f.expectedName}"`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - MULTI-FILE ZIP ARCHIVE SUITE');
  console.log('====================================================\n');

  const unzipAvailable = hasUnzipBinary();

  // TEST 1: UTF-8 filenames, empty file, binary data, and header flags
  process.stdout.write('• Testing: ZIP headers (Bit 11 UTF-8, Store method 0) & extraction ... ');
  try {
    const binaryData = new Uint8Array(256);
    for (let i = 0; i < 256; i++) binaryData[i] = i;

    const files = [
      { name: 'résumé.txt', bytes: new TextEncoder().encode('Café naïve résumé — UTF-8!') },
      { name: '日本語ファイル.md', bytes: new TextEncoder().encode('# こんにちは世界\nAirGap Protocol') },
      { name: '🚀_notes.txt', bytes: new TextEncoder().encode('Rocket notes') },
      { name: 'binary.bin', bytes: binaryData },
      { name: 'empty.dat', bytes: new Uint8Array(0) }
    ];

    const zipBlob = await AirgapUtilities.createZipBundle(
      files.map(f => ({ name: f.name, blob: new Blob([f.bytes]) }))
    );
    assert(zipBlob.type === 'application/zip', `Expected MIME application/zip, got ${zipBlob.type}`);

    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const { localHeaders, centralHeaders, totalEntries } = parseZipHeaders(zipBytes);

    assert(totalEntries === files.length, `Expected ${files.length} entries, got ${totalEntries}`);
    assert(localHeaders.length === files.length, 'Local header count mismatch');
    assert(centralHeaders.length === files.length, 'Central directory header count mismatch');

    for (let i = 0; i < files.length; i++) {
      assert(localHeaders[i].flags === 0x0800, `Local header flag must be 0x0800, got 0x${localHeaders[i].flags.toString(16)}`);
      assert(centralHeaders[i].flags === 0x0800, `Central header flag must be 0x0800, got 0x${centralHeaders[i].flags.toString(16)}`);
      assert(localHeaders[i].method === 0, `Local compression method must be 0 (Store), got ${localHeaders[i].method}`);
      assert(centralHeaders[i].method === 0, `Central compression method must be 0 (Store), got ${centralHeaders[i].method}`);
      assert(localHeaders[i].name === files[i].name, `Local filename mismatch at ${i}`);
      assert(centralHeaders[i].name === files[i].name, `Central filename mismatch at ${i}`);
      assert(sha256Hex(localHeaders[i].data) === sha256Hex(files[i].bytes), `Data mismatch for ${files[i].name}`);
    }

    if (unzipAvailable) {
      verifyWithSystemUnzip(
        zipBytes,
        files.map(f => ({ expectedName: f.name, bytes: f.bytes }))
      );
    }

    console.log(`✅ PASSED${unzipAvailable ? ' (unzip -t & SHA-256 verified)' : ''}`);
    passedTests++;
  } catch (e) {
    failedTests++;
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: Duplicate filename deduplication
  process.stdout.write('• Testing: Duplicate & colliding filename deduplication ... ');
  try {
    const cases = [
      { name: 'report.txt', expectedName: 'report.txt', bytes: new TextEncoder().encode('report v1') },
      { name: 'report.txt', expectedName: 'report (2).txt', bytes: new TextEncoder().encode('report v2') },
      { name: 'report (2).txt', expectedName: 'report (2) (2).txt', bytes: new TextEncoder().encode('explicit (2)') },
      { name: 'report.txt', expectedName: 'report (3).txt', bytes: new TextEncoder().encode('report v3') },
      { name: 'README', expectedName: 'README', bytes: new TextEncoder().encode('readme 1') },
      { name: 'README', expectedName: 'README (2)', bytes: new TextEncoder().encode('readme 2') },
      { name: '.gitignore', expectedName: '.gitignore', bytes: new TextEncoder().encode('ignore 1') },
      { name: '.gitignore', expectedName: '.gitignore (2)', bytes: new TextEncoder().encode('ignore 2') },
      { name: 'Notes.md', expectedName: 'Notes.md', bytes: new TextEncoder().encode('case 1') },
      { name: 'notes.md', expectedName: 'notes (2).md', bytes: new TextEncoder().encode('case 2') }
    ];

    const zipBlob = await AirgapUtilities.createZipBundle(
      cases.map(c => ({ name: c.name, blob: new Blob([c.bytes]) }))
    );
    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const { localHeaders, centralHeaders } = parseZipHeaders(zipBytes);

    for (let i = 0; i < cases.length; i++) {
      assert(
        localHeaders[i].name === cases[i].expectedName,
        `Expected deduplicated local name "${cases[i].expectedName}", got "${localHeaders[i].name}"`
      );
      assert(
        centralHeaders[i].name === cases[i].expectedName,
        `Expected deduplicated central name "${cases[i].expectedName}", got "${centralHeaders[i].name}"`
      );
    }

    if (unzipAvailable) {
      verifyWithSystemUnzip(zipBytes, cases);
    }

    console.log(`✅ PASSED${unzipAvailable ? ' (unzip -t & zero overwrites verified)' : ''}`);
    passedTests++;
  } catch (e) {
    failedTests++;
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Outer Deflate-Raw compression + Fountain encode/decode round-trip
  process.stdout.write('• Testing: Outer Deflate compression & Fountain round-trip ... ');
  try {
    const variedChunk = Array.from({ length: 400 }, (_, i) => `record-${i}: AIRGAP_PROTOCOL_PAYLOAD_${(i * 17) % 997}\n`).join('');
    const files = [
      { name: 'doc1.txt', bytes: new TextEncoder().encode(variedChunk) },
      { name: 'doc2.json', bytes: new TextEncoder().encode(JSON.stringify({ status: 'ok', items: Array.from({ length: 200 }, (_, i) => `item-${i}-payload`) })) }
    ];

    const zipBlob = await AirgapUtilities.createZipBundle(
      files.map(f => ({ name: f.name, blob: new Blob([f.bytes]) }))
    );
    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const expectedOuterSha = await ProtocolEngine.computeSHA256(zipBytes);

    const compressed = await ProtocolEngine.compress(zipBytes);
    assert(
      compressed.byteLength < zipBytes.byteLength * 0.95,
      `Expected outer deflate compression to shrink Store ZIP (${compressed.byteLength} vs ${zipBytes.byteLength})`
    );

    const chunkSize = 256;
    const { blocks, K } = FountainCodec.chunkBuffer(compressed, chunkSize);
    assert(K >= 2, `Expected multiple fountain blocks (K >= 2), got K=${K}`);

    const fileId = ProtocolEngine.generateFileId('bundle_2_files.zip', zipBytes.byteLength);
    const soliton = new RobustSolitonDistribution(K);
    const solver = new GF2Solver(K, chunkSize);

    // Simulate 20% systematic loss + fountain repair packets
    let packetIndex = 0;
    let isComplete = false;
    while (!isComplete && packetIndex < K * 4) {
      if (packetIndex < K && packetIndex % 5 === 0) {
        packetIndex++;
        continue;
      }
      let payload;
      if (packetIndex < K) {
        payload = blocks[packetIndex];
      } else {
        const neighbors = FountainCodec.getPacketNeighbors(fileId, packetIndex, K, soliton);
        payload = new Uint8Array(chunkSize);
        for (const n of neighbors) {
          FountainCodec.xorBuffers(payload, blocks[n]);
        }
      }
      const status = solver.addPacket(packetIndex, payload, fileId);
      isComplete = status.isComplete;
      packetIndex++;
    }

    assert(isComplete, 'Fountain solver did not complete recovery');
    const recoveredCompressed = solver.reconstructBuffer();
    const recoveredZip = await ProtocolEngine.decompress(recoveredCompressed);
    const recoveredSha = await ProtocolEngine.computeSHA256(recoveredZip);

    assert(recoveredSha === expectedOuterSha, 'Outer SHA-256 mismatch after Fountain round-trip');

    if (unzipAvailable) {
      verifyWithSystemUnzip(
        recoveredZip,
        files.map(f => ({ expectedName: f.name, bytes: f.bytes }))
      );
    }

    console.log(`✅ PASSED (K=${K}, ${zipBytes.byteLength}B -> ${compressed.byteLength}B compressed)`);
    passedTests++;
  } catch (e) {
    failedTests++;
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Utility Suite splitFileByCount + createZipBundle regression check
  process.stdout.write('• Testing: Utility Suite splitFileByCount + createZipBundle ... ');
  try {
    const raw = new Uint8Array(4096);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 31) & 0xFF;
    const mockFile = new Blob([raw]);
    mockFile.name = 'archive.bin';

    const splitRes = await AirgapUtilities.splitFileByCount(mockFile, 4);
    assert(splitRes.totalParts === 4, `Expected 4 parts, got ${splitRes.totalParts}`);

    const zipBlob = await AirgapUtilities.createZipBundle(splitRes.parts);
    const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const { localHeaders } = parseZipHeaders(zipBytes);

    assert(localHeaders.length === 4, 'Expected 4 ZIP entries for split parts');
    for (let i = 0; i < 4; i++) {
      assert(localHeaders[i].name === `archive.bin.part${i + 1}`, `Unexpected part name: ${localHeaders[i].name}`);
    }

    if (unzipAvailable) {
      const expectedParts = [];
      for (const p of splitRes.parts) {
        expectedParts.push({
          expectedName: p.name,
          bytes: new Uint8Array(await p.blob.arrayBuffer())
        });
      }
      verifyWithSystemUnzip(zipBytes, expectedParts);
    }

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    failedTests++;
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Verify no legacy .airgap bundle references remain in js/app.js
  process.stdout.write('• Testing: No legacy .airgap / --FILE-- references in js/app.js ... ');
  try {
    const appSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
    assert(!appSource.includes('application/x-airgap-bundle'), 'Found legacy application/x-airgap-bundle in js/app.js');
    assert(!appSource.includes('--FILE--'), 'Found legacy --FILE-- delimiter in js/app.js');
    assert(!appSource.includes('.airgap'), 'Found legacy .airgap extension in js/app.js');
    assert(appSource.includes('bundle_${this.txFiles.length}_files.zip'), 'Missing bundle_N_files.zip naming in js/app.js');
    assert(appSource.includes("mimeType = 'application/zip'"), 'Missing application/zip MIME type in js/app.js');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    failedTests++;
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST SUMMARY: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');
  process.exit(failedTests > 0 ? 1 : 0);
}

runTests();
