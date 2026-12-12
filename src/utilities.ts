/**
 * AirGap Protocol — Offline Utility Suite
 * 100% client-side, zero external libraries:
 * - Smart File Splitter (by KB/MB size or by equal part count 1..100)
 * - Zero-Dependency Micro-ZIP Bundler (Store mode with CRC-32)
 * - File Part Merger (up to 100 parts)
 * - Image Size Optimizer (Canvas WebP / JPEG re-encoding)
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
  parts: SplitPart[];
}

export interface MergeResult {
  name: string;
  size: number;
  blob: Blob;
  hasUnnumberedFiles: boolean;
}

export interface OptimizeImageResult {
  name: string;
  originalSize: number;
  optimizedSize: number;
  isReduced: boolean;
  percentChange: number;
  blob: Blob;
}

export class MaxPartsExceededError extends Error {
  readonly partCount: number;
  constructor(partCount: number) {
    super('MAX_PARTS_EXCEEDED');
    this.partCount = partCount;
  }
}

export class AirgapUtilities {
  static async splitFile(
    file: File,
    partSizeVal: number,
    unit: 'KB' | 'MB' = 'MB',
  ): Promise<SplitResult> {
    let numericVal = Number(partSizeVal);
    if (Number.isNaN(numericVal) || numericVal < 1 || numericVal > 1024) {
      throw new Error('INVALID_RANGE');
    }

    let effectiveUnit = unit;
    if (effectiveUnit === 'KB' && numericVal >= 1024) {
      numericVal = numericVal / 1024;
      effectiveUnit = 'MB';
    }

    let partSizeBytes =
      effectiveUnit === 'KB'
        ? Math.floor(numericVal * 1024)
        : Math.floor(numericVal * 1024 * 1024);

    partSizeBytes = Math.max(1024, partSizeBytes);

    const totalParts = Math.max(1, Math.ceil(file.size / partSizeBytes));
    if (totalParts > 100) {
      throw new MaxPartsExceededError(totalParts);
    }

    return this.generateParts(file, partSizeBytes, totalParts);
  }

  static async splitFileByCount(file: File, numParts: number): Promise<SplitResult> {
    const n = parseInt(String(numParts), 10);
    if (Number.isNaN(n) || n < 1 || n > 100) {
      throw new Error('INVALID_PARTS_COUNT');
    }

    const partSizeBytes = Math.max(1, Math.ceil(file.size / n));
    const totalParts = Math.max(1, Math.min(n, Math.ceil(file.size / partSizeBytes)));
    return this.generateParts(file, partSizeBytes, totalParts);
  }

  private static generateParts(file: File, partSizeBytes: number, totalParts: number): SplitResult {
    const parts: SplitPart[] = [];
    for (let i = 0; i < totalParts; i++) {
      const start = i * partSizeBytes;
      const end = Math.min(start + partSizeBytes, file.size);
      const sliceBlob = file.slice(start, end);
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
      parts,
    };
  }

  static async createZipBundle(files: Array<{ name: string; blob: Blob }>): Promise<Blob> {
    interface ZipEntry {
      nameBytes: Uint8Array<ArrayBuffer>;
      data: Uint8Array<ArrayBuffer>;
      crc: number;
      size: number;
      offset: number;
    }

    const entries: ZipEntry[] = [];
    const encoder = new TextEncoder();
    let offset = 0;

    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const encodedName = encoder.encode(f.name);
      const nameBytes = new Uint8Array(new ArrayBuffer(encodedName.length));
      nameBytes.set(encodedName);
      const crc = this.crc32(data);
      entries.push({ nameBytes, data, crc, size: data.length, offset });
      offset += 30 + nameBytes.length + data.length;
    }

    const zipParts: BlobPart[] = [];

    for (const entry of entries) {
      const header = new Uint8Array(30 + entry.nameBytes.length);
      const view = new DataView(header.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, 0x4821, true);
      view.setUint16(12, 0x546b, true);
      view.setUint32(14, entry.crc, true);
      view.setUint32(18, entry.size, true);
      view.setUint32(22, entry.size, true);
      view.setUint16(26, entry.nameBytes.length, true);
      view.setUint16(28, 0, true);
      header.set(entry.nameBytes, 30);

      zipParts.push(header, entry.data);
    }

    const centralDirStart = offset;
    let centralDirSize = 0;

    for (const entry of entries) {
      const cdHeader = new Uint8Array(46 + entry.nameBytes.length);
      const view = new DataView(cdHeader.buffer);
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, 0, true);
      view.setUint16(12, 0x4821, true);
      view.setUint16(14, 0x546b, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, entry.size, true);
      view.setUint32(24, entry.size, true);
      view.setUint16(28, entry.nameBytes.length, true);
      view.setUint16(30, 0, true);
      view.setUint16(32, 0, true);
      view.setUint16(34, 0, true);
      view.setUint16(36, 0, true);
      view.setUint32(38, 0, true);
      view.setUint32(42, entry.offset, true);
      cdHeader.set(entry.nameBytes, 46);

      zipParts.push(cdHeader);
      centralDirSize += cdHeader.length;
    }

    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint16(4, 0, true);
    eocdView.setUint16(6, 0, true);
    eocdView.setUint16(8, entries.length, true);
    eocdView.setUint16(10, entries.length, true);
    eocdView.setUint32(12, centralDirSize, true);
    eocdView.setUint32(16, centralDirStart, true);
    eocdView.setUint16(20, 0, true);
    zipParts.push(eocd);

    return new Blob(zipParts, { type: 'application/zip' });
  }

  private static crc32(bytes: Uint8Array): number {
    let crc = ~0;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
    }
    return (crc ^ ~0) >>> 0;
  }

  static async mergeParts(partFiles: File[]): Promise<MergeResult> {
    if (!partFiles || partFiles.length === 0) {
      throw new Error('NO_FILES');
    }
    if (partFiles.length > 100) {
      throw new Error('MAX_100_PARTS');
    }

    let hasUnnumberedFiles = false;
    for (const f of partFiles) {
      if (!/\.part\d+$/i.test(f.name)) {
        hasUnnumberedFiles = true;
      }
    }

    const sorted = [...partFiles].sort((a, b) => {
      const matchA = a.name.match(/\.part(\d+)$/i);
      const matchB = b.name.match(/\.part(\d+)$/i);
      if (matchA && matchB) {
        return parseInt(matchA[1], 10) - parseInt(matchB[1], 10);
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });

    const mergedBlob = new Blob(sorted, { type: 'application/octet-stream' });
    let origName = sorted[0].name.replace(/\.part\d+$/i, '');
    if (origName === sorted[0].name) {
      origName = `merged_${sorted[0].name}`;
    }

    return {
      name: origName,
      size: mergedBlob.size,
      blob: mergedBlob,
      hasUnnumberedFiles,
    };
  }

  static async optimizeImage(
    imageFile: File,
    qualityVal: number = 80,
    format: string = 'image/webp',
    maxDimension: number = 1920,
  ): Promise<OptimizeImageResult> {
    const intQ = parseInt(String(qualityVal), 10);
    if (Number.isNaN(intQ) || intQ < 10 || intQ > 100) {
      throw new Error('INVALID_QUALITY_RANGE');
    }
    const qRatio = intQ / 100;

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
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Canvas image conversion failed'));
              return;
            }

            const ext = format === 'image/webp' ? 'webp' : 'jpg';
            const baseName = imageFile.name.replace(/\.[^/.]+$/, '');
            const newName = `${baseName}_optimized.${ext}`;
            const delta = imageFile.size > 0 ? (imageFile.size - blob.size) / imageFile.size : 0;

            resolve({
              name: newName,
              originalSize: imageFile.size,
              optimizedSize: blob.size,
              isReduced: blob.size < imageFile.size,
              percentChange: Math.round(Math.abs(delta) * 100),
              blob,
            });
          },
          format,
          qRatio,
        );
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Failed to load image file'));
      };

      img.src = url;
    });
  }

  static formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
}
