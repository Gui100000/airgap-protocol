/**
 * In-memory, 100% offline file recovery utilities for oversized Transmitter payloads.
 * - Lazy File.slice() splitting (zero full-file RAM duplication)
 * - Pure TypeScript uncompressed ZIP archive builder with CRC-32
 * - Canvas-based image optimizer (WebP / JPEG)
 */

export interface SplitPart {
  index: number;
  totalParts: number;
  name: string;
  blob: Blob;
  size: number;
}

export interface SplitResult {
  originalName: string;
  originalSize: number;
  totalParts: number;
  partSizeBytes: number;
  parts: SplitPart[];
}

export interface OptimizedImageResult {
  name: string;
  mimeType: string;
  originalSize: number;
  optimizedSize: number;
  isReduced: boolean;
  percentChange: number;
  blob: Blob;
}

/**
 * Slices a File into fixed MB chunks using File.slice().
 */
export function splitFileIntoParts(file: File, partSizeMb = 25): SplitResult {
  if (!Number.isFinite(partSizeMb) || partSizeMb < 1 || partSizeMb > 1024) {
    throw new Error('Part size must be between 1 MB and 1024 MB');
  }

  const partSizeBytes = Math.floor(partSizeMb * 1024 * 1024);
  const totalParts = Math.max(1, Math.ceil(file.size / partSizeBytes));
  if (totalParts > 100) {
    throw new Error(`File would require ${totalParts} parts (maximum supported is 100)`);
  }

  const parts: SplitPart[] = [];
  for (let i = 0; i < totalParts; i++) {
    const start = i * partSizeBytes;
    const end = Math.min(start + partSizeBytes, file.size);
    const sliceBlob = file.slice(start, end, 'application/octet-stream');
    parts.push({
      index: i + 1,
      totalParts,
      name: `${file.name}.part${i + 1}`,
      blob: sliceBlob,
      size: sliceBlob.size,
    });
  }

  return {
    originalName: file.name,
    originalSize: file.size,
    totalParts,
    partSizeBytes,
    parts,
  };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Packages split parts into a standard uncompressed .zip Blob in memory.
 */
export async function createZipBundle(
  files: Array<{ name: string; blob: Blob }>,
): Promise<Blob> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const nameBytes = encoder.encode(file.name);
    const checksum = crc32(data);

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer),
    ...centralParts.map((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer),
    eocd.buffer.slice(eocd.byteOffset, eocd.byteOffset + eocd.byteLength) as ArrayBuffer,
  ];

  return new Blob(blobParts, { type: 'application/zip' });
}

/**
 * Compresses an image file in memory using an offscreen canvas.
 */
export function compressImageFile(
  imageFile: File,
  qualityVal = 80,
  format: 'image/webp' | 'image/jpeg' = 'image/webp',
  maxDimension = 1920,
): Promise<OptimizedImageResult> {
  const quality = Math.min(100, Math.max(10, Math.round(qualityVal))) / 100;

  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(imageFile);

    img.onload = () => {
      URL.revokeObjectURL(url);
      let width = img.naturalWidth;
      let height = img.naturalHeight;

      if (width > maxDimension || height > maxDimension) {
        if (width > height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Image compression failed'));
            return;
          }

          const actualMime = blob.type || format;
          const ext = actualMime === 'image/webp' ? 'webp' : 'jpg';
          const baseName = imageFile.name.replace(/\.[^/.]+$/, '');
          const newName = `${baseName}_compressed.${ext}`;
          const isReduced = blob.size < imageFile.size;
          const delta = imageFile.size > 0 ? (imageFile.size - blob.size) / imageFile.size : 0;

          resolve({
            name: newName,
            mimeType: actualMime,
            originalSize: imageFile.size,
            optimizedSize: blob.size,
            isReduced,
            percentChange: Math.round(Math.abs(delta) * 100),
            blob,
          });
        },
        format,
        quality,
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to decode image file'));
    };

    img.src = url;
  });
}
