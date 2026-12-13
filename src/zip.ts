/**
 * Zero-Dependency In-Memory PKZIP Store-Mode Bundler & Extractor.
 * - Uses Store mode (compression method 0) so the RaptorQ/LZ4 transport layer
 *   compresses the combined payload once without double-compression overhead.
 * - Sets the UTF-8 general purpose bit flag (0x0800) on local & central headers.
 * - Disambiguates duplicate filenames case-insensitively with numeric suffixes.
 * - Validates PKZIP signatures, Store mode, and CRC-32 per entry on extraction.
 * - Sanitizes path-traversal segments (../, leading /, backslashes, NUL bytes).
 */

export interface ZipInputEntry {
  name: string;
  data?: Uint8Array;
  blob?: Blob;
}

export interface ExtractedZipEntry {
  name: string;
  size: number;
  blob: Blob;
  data: Uint8Array;
}

const UTF8_FLAG = 0x0800;

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (!crcTable) {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    crcTable = table;
  }
  return crcTable;
}

export function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function disambiguateFilename(rawName: string, usedLowerNames: Set<string>): string {
  const base = rawName.length > 0 ? rawName : 'file';
  if (!usedLowerNames.has(base.toLowerCase())) {
    usedLowerNames.add(base.toLowerCase());
    return base;
  }

  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  let counter = 2;
  let candidate = `${stem}_${counter}${ext}`;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    counter += 1;
    candidate = `${stem}_${counter}${ext}`;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

export function sanitizeZipEntryName(rawName: string, fallbackIndex = 1): string {
  const cleaned = rawName.replace(/\0/g, '').replace(/\\/g, '/');
  const segments = cleaned
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');

  if (segments.length === 0) {
    return `file_${fallbackIndex}`;
  }
  return segments[segments.length - 1];
}

export async function createZipBundle(
  files: ReadonlyArray<ZipInputEntry | File>,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const usedLowerNames = new Set<string>();

  interface PreparedEntry {
    name: string;
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    size: number;
    offset: number;
  }

  const entries: PreparedEntry[] = [];
  let offset = 0;

  for (const f of files) {
    let data: Uint8Array;
    if ('data' in f && f.data instanceof Uint8Array) {
      data = f.data;
    } else if ('blob' in f && f.blob) {
      data = new Uint8Array(await f.blob.arrayBuffer());
    } else if (f instanceof Blob) {
      data = new Uint8Array(await f.arrayBuffer());
    } else {
      throw new Error('INVALID_ZIP_INPUT_ENTRY');
    }

    const uniqueName = disambiguateFilename(f.name, usedLowerNames);
    const nameBytes = encoder.encode(uniqueName);
    const crc = crc32(data);

    entries.push({
      name: uniqueName,
      nameBytes,
      data,
      crc,
      size: data.length,
      offset,
    });

    offset += 30 + nameBytes.length + data.length;
  }

  const centralDirStart = offset;
  let centralDirSize = 0;
  for (const entry of entries) {
    centralDirSize += 46 + entry.nameBytes.length;
  }

  const totalBytes = centralDirStart + centralDirSize + 22;
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer);

  // 1. Local File Headers + File Data
  let cursor = 0;
  for (const entry of entries) {
    view.setUint32(cursor, 0x04034b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, 0x4821, true);
    view.setUint16(cursor + 12, 0x546b, true);
    view.setUint32(cursor + 14, entry.crc, true);
    view.setUint32(cursor + 18, entry.size, true);
    view.setUint32(cursor + 22, entry.size, true);
    view.setUint16(cursor + 26, entry.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true);
    output.set(entry.nameBytes, cursor + 30);
    cursor += 30 + entry.nameBytes.length;

    output.set(entry.data, cursor);
    cursor += entry.size;
  }

  // 2. Central Directory Headers
  for (const entry of entries) {
    view.setUint32(cursor, 0x02014b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, 0x4821, true);
    view.setUint16(cursor + 14, 0x546b, true);
    view.setUint32(cursor + 16, entry.crc, true);
    view.setUint32(cursor + 20, entry.size, true);
    view.setUint32(cursor + 24, entry.size, true);
    view.setUint16(cursor + 28, entry.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, entry.offset, true);
    output.set(entry.nameBytes, cursor + 46);
    cursor += 46 + entry.nameBytes.length;
  }

  // 3. End of Central Directory Record
  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, entries.length, true);
  view.setUint16(cursor + 10, entries.length, true);
  view.setUint32(cursor + 12, centralDirSize, true);
  view.setUint32(cursor + 16, centralDirStart, true);
  view.setUint16(cursor + 20, 0, true);

  return output;
}

export function extractZipBundle(bytes: Uint8Array): ExtractedZipEntry[] {
  if (bytes.length < 22) {
    throw new Error('INVALID_ZIP_SIZE');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD) record (0x06054b50)
  const minEocdPos = Math.max(0, bytes.length - 22 - 65535);
  let eocdPos = -1;
  for (let pos = bytes.length - 22; pos >= minEocdPos; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        eocdPos = pos;
        break;
      }
    }
  }

  if (eocdPos === -1) {
    throw new Error('INVALID_ZIP_EOCD');
  }

  const diskNumber = view.getUint16(eocdPos + 4, true);
  const cdStartDisk = view.getUint16(eocdPos + 6, true);
  const entriesOnDisk = view.getUint16(eocdPos + 8, true);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('MULTIDISK_ZIP_UNSUPPORTED');
  }
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
    throw new Error('ZIP64_UNSUPPORTED');
  }

  const cdEnd = cdOffset + cdSize;
  if (cdOffset > eocdPos || cdEnd > eocdPos) {
    throw new Error('INVALID_CENTRAL_DIRECTORY_BOUNDS');
  }

  const decoder = new TextDecoder('utf-8');
  const usedLowerNames = new Set<string>();
  const extracted: ExtractedZipEntry[] = [];
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdEnd) {
      throw new Error('TRUNCATED_CENTRAL_DIRECTORY');
    }
    if (view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('INVALID_CENTRAL_DIRECTORY_SIGNATURE');
    }

    const gpFlag = view.getUint16(pos + 8, true);
    const compressionMethod = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    if ((gpFlag & 0x0001) !== 0) {
      throw new Error('ENCRYPTED_ZIP_UNSUPPORTED');
    }
    if (compressionMethod !== 0) {
      throw new Error(`UNSUPPORTED_COMPRESSION_METHOD_${compressionMethod}`);
    }
    if (compressedSize !== uncompressedSize) {
      throw new Error('STORE_SIZE_MISMATCH');
    }
    if (pos + 46 + nameLen + extraLen + commentLen > cdEnd) {
      throw new Error('TRUNCATED_CENTRAL_DIRECTORY_ENTRY');
    }

    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if ((rawName.endsWith('/') || rawName.endsWith('\\')) && uncompressedSize === 0) {
      continue;
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error('INVALID_LOCAL_HEADER_OFFSET');
    }
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error('INVALID_LOCAL_HEADER_SIGNATURE');
    }

    const localMethod = view.getUint16(localHeaderOffset + 8, true);
    if (localMethod !== 0) {
      throw new Error(`UNSUPPORTED_LOCAL_COMPRESSION_METHOD_${localMethod}`);
    }

    const localCrc = view.getUint32(localHeaderOffset + 14, true);
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > cdOffset || dataEnd > bytes.length) {
      throw new Error('INVALID_ENTRY_DATA_BOUNDS');
    }

    const entryData = bytes.slice(dataStart, dataEnd);
    const computedCrc = crc32(entryData);
    if (computedCrc !== expectedCrc) {
      throw new Error(`CRC32_MISMATCH_FOR_${rawName}`);
    }
    if ((gpFlag & 0x0008) === 0 && localCrc !== expectedCrc) {
      throw new Error(`LOCAL_CRC32_MISMATCH_FOR_${rawName}`);
    }

    const safeBaseName = sanitizeZipEntryName(rawName, extracted.length + 1);
    const finalName = disambiguateFilename(safeBaseName, usedLowerNames);

    const arrayBuf = entryData.buffer.slice(
      entryData.byteOffset,
      entryData.byteOffset + entryData.byteLength,
    ) as ArrayBuffer;

    extracted.push({
      name: finalName,
      size: entryData.length,
      blob: new Blob([arrayBuf], { type: 'application/octet-stream' }),
      data: entryData,
    });
  }

  return extracted;
}
