export interface ZipInputEntry {
  name: string;
  bytes: Uint8Array;
  mime?: string;
  modifiedAt?: Date;
}

export interface ZipEntrySummary {
  name: string;
  size: number;
  crc32: number;
}

export interface ZipArchiveResult {
  bytes: Uint8Array;
  entries: ZipEntrySummary[];
}

export interface PreparedTransmitterPayload {
  bytes: Uint8Array;
  name: string;
  mime: string;
  isBundle: boolean;
  bundledFiles: ZipEntrySummary[];
}

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const ZIP_VERSION_20 = 20;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;

let crcTable: Uint32Array | null = null;

function getCrc32Table(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/**
 * Computes the standard IEEE 802.3 CRC-32 checksum used by ZIP archives.
 */
export function crc32(data: Uint8Array): number {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeFilename(rawName: string): string {
  const normalized = rawName.replace(/\\/g, '/').replace(/\0/g, '').trim();
  const segments = normalized
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
  return segments.length > 0 ? segments.join('/') : 'file';
}

function splitNameAndExtension(filename: string): { base: string; ext: string } {
  const lastSlash = filename.lastIndexOf('/');
  const lastDot = filename.lastIndexOf('.');
  if (lastDot > lastSlash + 1) {
    return {
      base: filename.slice(0, lastDot),
      ext: filename.slice(lastDot),
    };
  }
  return { base: filename, ext: '' };
}

/**
 * Sanitizes and deduplicates filenames (case-insensitively) so archive entries
 * never overwrite each other on extraction (e.g. `report.pdf` -> `report (2).pdf`).
 */
export function deduplicateFilenames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((rawName) => {
    const clean = sanitizeFilename(rawName);
    let candidate = clean;
    if (used.has(candidate.toLowerCase())) {
      const { base, ext } = splitNameAndExtension(clean);
      let suffix = 2;
      do {
        candidate = `${base} (${suffix})${ext}`;
        suffix += 1;
      } while (used.has(candidate.toLowerCase()));
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * Packs named byte arrays into a standard store-mode (method 0) ZIP archive
 * with IEEE CRC-32 checksums and UTF-8 filename encoding.
 */
export function createZipArchive(entries: ZipInputEntry[]): ZipArchiveResult {
  const encoder = new TextEncoder();
  const uniqueNames = deduplicateFilenames(entries.map((e) => e.name));
  const now = new Date();

  interface PreparedRecord {
    name: string;
    nameBytes: Uint8Array;
    data: Uint8Array;
    checksum: number;
    dosTime: number;
    dosDate: number;
    localHeaderOffset: number;
  }

  const records: PreparedRecord[] = [];
  let localSectionSize = 0;
  let centralDirSize = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const name = uniqueNames[i];
    const nameBytes = encoder.encode(name);
    const data = entry.bytes;
    const checksum = crc32(data);
    const { dosTime, dosDate } = encodeDosDateTime(entry.modifiedAt ?? now);

    records.push({
      name,
      nameBytes,
      data,
      checksum,
      dosTime,
      dosDate,
      localHeaderOffset: localSectionSize,
    });

    localSectionSize += 30 + nameBytes.length + data.length;
    centralDirSize += 46 + nameBytes.length;
  }

  const totalSize = localSectionSize + centralDirSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  // 1. Local file headers + raw file data (Store mode)
  let offset = 0;
  for (const rec of records) {
    view.setUint32(offset, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(offset + 4, ZIP_VERSION_20, true);
    view.setUint16(offset + 6, FLAG_UTF8, true);
    view.setUint16(offset + 8, METHOD_STORE, true);
    view.setUint16(offset + 10, rec.dosTime, true);
    view.setUint16(offset + 12, rec.dosDate, true);
    view.setUint32(offset + 14, rec.checksum, true);
    view.setUint32(offset + 18, rec.data.length, true);
    view.setUint32(offset + 22, rec.data.length, true);
    view.setUint16(offset + 26, rec.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true);
    offset += 30;

    output.set(rec.nameBytes, offset);
    offset += rec.nameBytes.length;

    output.set(rec.data, offset);
    offset += rec.data.length;
  }

  // 2. Central directory file headers
  const centralDirOffset = offset;
  for (const rec of records) {
    view.setUint32(offset, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(offset + 4, ZIP_VERSION_20, true);
    view.setUint16(offset + 6, ZIP_VERSION_20, true);
    view.setUint16(offset + 8, FLAG_UTF8, true);
    view.setUint16(offset + 10, METHOD_STORE, true);
    view.setUint16(offset + 12, rec.dosTime, true);
    view.setUint16(offset + 14, rec.dosDate, true);
    view.setUint32(offset + 16, rec.checksum, true);
    view.setUint32(offset + 20, rec.data.length, true);
    view.setUint32(offset + 24, rec.data.length, true);
    view.setUint16(offset + 28, rec.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, rec.localHeaderOffset, true);
    offset += 46;

    output.set(rec.nameBytes, offset);
    offset += rec.nameBytes.length;
  }

  // 3. End of central directory record (22 bytes)
  view.setUint32(offset, END_OF_CENTRAL_DIR_SIG, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, records.length, true);
  view.setUint16(offset + 10, records.length, true);
  view.setUint32(offset + 12, centralDirSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true);

  return {
    bytes: output,
    entries: records.map((rec) => ({
      name: rec.name,
      size: rec.data.length,
      crc32: rec.checksum,
    })),
  };
}

/**
 * Prepares one or more transmitter input files for RaptorQ encoding:
 * - Empty input returns `null`.
 * - Single file bypasses ZIP bundling unchanged.
 * - Two or more files are packed into `airgap-bundle-<count>-files.zip` (`application/zip`).
 */
export function prepareTransmitterPayload(
  entries: ZipInputEntry[],
): PreparedTransmitterPayload | null {
  if (entries.length === 0) {
    return null;
  }

  if (entries.length === 1) {
    const single = entries[0];
    return {
      bytes: single.bytes,
      name: single.name,
      mime: single.mime || 'application/octet-stream',
      isBundle: false,
      bundledFiles: [],
    };
  }

  const archive = createZipArchive(entries);
  return {
    bytes: archive.bytes,
    name: `airgap-bundle-${entries.length}-files.zip`,
    mime: 'application/zip',
    isBundle: true,
    bundledFiles: archive.entries,
  };
}
