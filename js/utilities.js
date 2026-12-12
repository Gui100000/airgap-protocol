/**
 * AirGap Protocol - Air-Gapped Utility Suite v2.4.0
 * 100% in-memory processing:
 * - Smart File Splitter (By Size KB/MB & By Count 1..100)
 * - Zero-Dependency Micro-ZIP Bundler (1-click download of all parts)
 * - File Part Merger (up to 100 parts with validation)
 * - Image Optimizer (Integer 10..100 quality)
 */

class AirgapUtilities {
  /**
   * Slices a large file into fixed KB or MB chunks using File.slice().
   * Enforces max 100 parts limit and strict 1-1024 range.
   */
  static async splitFile(file, partSizeVal = 5, unit = 'MB', onProgress = null) {
    let numericVal = parseFloat(partSizeVal);
    if (isNaN(numericVal) || numericVal < 1 || numericVal > 1024) {
      throw new Error('INVALID_RANGE');
    }

    if (unit === 'KB' && numericVal >= 1024) {
      numericVal = numericVal / 1024;
      unit = 'MB';
    }

    let partSizeBytes = (unit === 'KB') 
      ? Math.floor(numericVal * 1024) 
      : Math.floor(numericVal * 1024 * 1024);

    partSizeBytes = Math.max(1024, partSizeBytes); // minimum 1 KB

    const totalParts = Math.ceil(file.size / partSizeBytes);
    if (totalParts > 100) {
      const err = new Error('MAX_PARTS_EXCEEDED');
      err.partCount = totalParts;
      throw err;
    }

    return this._generateParts(file, partSizeBytes, totalParts, onProgress);
  }

  /**
   * Smart File Splitter: divides file into exactly N equal parts (1..100).
   */
  static async splitFileByCount(file, numParts = 4, onProgress = null) {
    const n = parseInt(numParts, 10);
    if (isNaN(n) || n < 1 || n > 100) {
      throw new Error('INVALID_PARTS_COUNT');
    }

    const partSizeBytes = Math.max(1, Math.ceil(file.size / n));
    const totalParts = Math.min(n, Math.ceil(file.size / partSizeBytes));

    return this._generateParts(file, partSizeBytes, totalParts, onProgress);
  }

  static async _generateParts(file, partSizeBytes, totalParts, onProgress) {
    const parts = [];
    for (let i = 0; i < totalParts; i++) {
      const start = i * partSizeBytes;
      const end = Math.min(start + partSizeBytes, file.size);
      const sliceBlob = file.slice(start, end);
      const partName = `${file.name}.part${i + 1}`;
      
      parts.push({
        index: i + 1,
        totalParts,
        name: partName,
        blob: sliceBlob,
        size: sliceBlob.size
      });

      if (onProgress) {
        onProgress((i + 1) / totalParts, i + 1, totalParts);
      }
    }

    return {
      originalName: file.name,
      originalSize: file.size,
      totalParts,
      parts
    };
  }

  /**
   * Disambiguates duplicate filenames by appending a numeric suffix before the extension
   * (e.g., report.pdf -> report_2.pdf, report_3.pdf). Comparison is case-insensitive
   * to prevent collisions on Windows and macOS filesystems.
   */
  static _disambiguateFilename(rawName, usedLowerNames) {
    const base = (typeof rawName === 'string' && rawName.length > 0) ? rawName : 'file';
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
      counter++;
      candidate = `${stem}_${counter}${ext}`;
    }
    usedLowerNames.add(candidate.toLowerCase());
    return candidate;
  }

  /**
   * Strips directory prefixes and path-traversal segments (../, leading /, backslashes, NUL)
   * from a ZIP entry name to produce a safe base filename.
   */
  static _sanitizeZipEntryName(rawName, fallbackIndex = 1) {
    if (typeof rawName !== 'string') {
      return `file_${fallbackIndex}`;
    }
    const cleaned = rawName.replace(/\0/g, '').replace(/\\/g, '/');
    const segments = cleaned
      .split('/')
      .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');

    if (segments.length === 0) {
      return `file_${fallbackIndex}`;
    }
    return segments[segments.length - 1];
  }

  /**
   * Zero-Dependency Pure JS In-Memory ZIP Bundler (Store mode, method 0).
   * Sets the UTF-8 general purpose bit flag (0x0800) and disambiguates duplicate names.
   */
  static async createZipBundle(files) {
    // files: Array of { name: string, blob?: Blob, data?: Uint8Array }
    const encoder = new TextEncoder();
    const usedLowerNames = new Set();
    const fileEntries = [];
    let offset = 0;

    for (const f of files) {
      let uint8;
      if (f.data instanceof Uint8Array) {
        uint8 = f.data;
      } else if (f.blob && typeof f.blob.arrayBuffer === 'function') {
        const arrayBuf = await f.blob.arrayBuffer();
        uint8 = new Uint8Array(arrayBuf);
      } else if (typeof f.arrayBuffer === 'function') {
        const arrayBuf = await f.arrayBuffer();
        uint8 = new Uint8Array(arrayBuf);
      } else {
        throw new Error('INVALID_ZIP_INPUT_ENTRY');
      }

      const uniqueName = AirgapUtilities._disambiguateFilename(f.name, usedLowerNames);
      const nameBytes = encoder.encode(uniqueName);
      const crc = AirgapUtilities._crc32(uint8);

      fileEntries.push({
        name: uniqueName,
        nameBytes,
        data: uint8,
        crc,
        size: uint8.length,
        offset
      });

      // Local header size: 30 + nameBytes.length + data.length
      offset += 30 + nameBytes.length + uint8.length;
    }

    // Build the ZIP binary structure
    const zipParts = [];
    const UTF8_FLAG = 0x0800;

    // 1. Local File Headers + File Data
    for (const entry of fileEntries) {
      const header = new Uint8Array(30 + entry.nameBytes.length);
      const view = new DataView(header.buffer);

      view.setUint32(0, 0x04034b50, true); // Local file header signature
      view.setUint16(4, 20, true);         // Version needed to extract (2.0)
      view.setUint16(6, UTF8_FLAG, true);  // General purpose bit flag (UTF-8)
      view.setUint16(8, 0, true);          // Compression method (0 = Store)
      view.setUint16(10, 0x4821, true);    // Last mod file time
      view.setUint16(12, 0x546b, true);    // Last mod file date
      view.setUint32(14, entry.crc, true); // CRC-32
      view.setUint32(18, entry.size, true);// Compressed size
      view.setUint32(22, entry.size, true);// Uncompressed size
      view.setUint16(26, entry.nameBytes.length, true); // File name length
      view.setUint16(28, 0, true);         // Extra field length
      header.set(entry.nameBytes, 30);

      zipParts.push(header);
      zipParts.push(entry.data);
    }

    const centralDirStart = offset;
    let centralDirSize = 0;

    // 2. Central Directory Headers
    for (const entry of fileEntries) {
      const cdHeader = new Uint8Array(46 + entry.nameBytes.length);
      const view = new DataView(cdHeader.buffer);

      view.setUint32(0, 0x02014b50, true); // Central directory file header signature
      view.setUint16(4, 20, true);         // Version made by
      view.setUint16(6, 20, true);         // Version needed to extract
      view.setUint16(8, UTF8_FLAG, true);  // General purpose bit flag (UTF-8)
      view.setUint16(10, 0, true);         // Compression method (0 = Store)
      view.setUint16(12, 0x4821, true);    // Last mod file time
      view.setUint16(14, 0x546b, true);    // Last mod file date
      view.setUint32(16, entry.crc, true); // CRC-32
      view.setUint32(20, entry.size, true);// Compressed size
      view.setUint32(24, entry.size, true);// Uncompressed size
      view.setUint16(28, entry.nameBytes.length, true); // File name length
      view.setUint16(30, 0, true);         // Extra field length
      view.setUint16(32, 0, true);         // File comment length
      view.setUint16(34, 0, true);         // Disk number start
      view.setUint16(36, 0, true);         // Internal file attributes
      view.setUint32(38, 0, true);         // External file attributes
      view.setUint32(42, entry.offset, true); // Relative offset of local header
      cdHeader.set(entry.nameBytes, 46);

      zipParts.push(cdHeader);
      centralDirSize += cdHeader.length;
    }

    // 3. End of Central Directory Record
    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true); // EOCD signature
    eocdView.setUint16(4, 0, true);          // Number of this disk
    eocdView.setUint16(6, 0, true);          // Disk where central directory starts
    eocdView.setUint16(8, fileEntries.length, true);  // Number of central directory records on this disk
    eocdView.setUint16(10, fileEntries.length, true); // Total number of central directory records
    eocdView.setUint32(12, centralDirSize, true);     // Size of central directory
    eocdView.setUint32(16, centralDirStart, true);    // Offset of start of central directory
    eocdView.setUint16(20, 0, true);                  // Comment length

    zipParts.push(eocd);

    return new Blob(zipParts, { type: 'application/zip' });
  }

  /**
   * Zero-Dependency Store-mode PKZIP Extractor.
   * Validates PKZIP signatures, enforces Store mode (method 0), verifies CRC-32 per entry,
   * and strips path-traversal prefixes to safe base file names.
   * Returns Array<{ name: string, size: number, blob: Blob }>.
   */
  static async extractZipBundle(zipInput) {
    let bytes;
    if (zipInput instanceof Uint8Array) {
      bytes = zipInput;
    } else if (zipInput instanceof ArrayBuffer) {
      bytes = new Uint8Array(zipInput);
    } else if (zipInput && typeof zipInput.arrayBuffer === 'function') {
      bytes = new Uint8Array(await zipInput.arrayBuffer());
    } else {
      throw new Error('INVALID_ZIP_INPUT');
    }

    if (bytes.length < 22) {
      throw new Error('INVALID_ZIP_SIZE');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 1. Locate End of Central Directory (EOCD) record (0x06054b50)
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
    const usedLowerNames = new Set();
    const extracted = [];
    let pos = cdOffset;

    // 2. Parse Central Directory Headers and extract each entry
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

      // Skip explicit directory entries
      if ((rawName.endsWith('/') || rawName.endsWith('\\')) && uncompressedSize === 0) {
        continue;
      }

      // 3. Validate Local File Header (0x04034b50)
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

      // 4. Verify CRC-32
      const computedCrc = AirgapUtilities._crc32(entryData);
      if (computedCrc !== expectedCrc) {
        throw new Error(`CRC32_MISMATCH_FOR_${rawName}`);
      }
      if ((gpFlag & 0x0008) === 0 && localCrc !== expectedCrc) {
        throw new Error(`LOCAL_CRC32_MISMATCH_FOR_${rawName}`);
      }

      // 5. Sanitize path traversal & disambiguate colliding base names
      const safeBaseName = AirgapUtilities._sanitizeZipEntryName(rawName, extracted.length + 1);
      const finalName = AirgapUtilities._disambiguateFilename(safeBaseName, usedLowerNames);

      extracted.push({
        name: finalName,
        size: entryData.length,
        blob: new Blob([entryData], { type: 'application/octet-stream' })
      });
    }

    return extracted;
  }

  static _crc32(uint8Array) {
    if (!AirgapUtilities._crcTable) {
      const table = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) {
          c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
      }
      AirgapUtilities._crcTable = table;
    }
    const table = AirgapUtilities._crcTable;
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < uint8Array.length; i++) {
      crc = table[(crc ^ uint8Array[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /**
   * Merges multiple slice parts in correct numerical order (.part1, .part2, .part3...)
   */
  static async mergeParts(partFiles, onProgress = null) {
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

    const total = sorted.length;
    const blobs = [];
    let totalSize = 0;

    for (let i = 0; i < total; i++) {
      blobs.push(sorted[i]);
      totalSize += sorted[i].size;
      if (onProgress) {
        onProgress((i + 1) / total, i + 1, total);
      }
    }

    const mergedBlob = new Blob(blobs, { type: 'application/octet-stream' });
    
    let origName = sorted[0].name.replace(/\.part\d+$/i, '');
    if (origName === sorted[0].name) {
      origName = `merged_${sorted[0].name}`;
    }

    return {
      name: origName,
      size: mergedBlob.size,
      blob: mergedBlob,
      hasUnnumberedFiles
    };
  }

  /**
   * Optimizes an image to reduce optical payload.
   * Validates integer quality strictly between 10 and 100.
   */
  static async optimizeImage(imageFile, qualityVal = 80, format = 'image/webp', maxDimension = 1920) {
    const intQ = parseInt(qualityVal, 10);
    if (isNaN(intQ) || intQ < 10 || intQ > 100) {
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
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('Canvas image conversion failed'));
            return;
          }

          const ext = format === 'image/webp' ? 'webp' : 'jpg';
          const baseName = imageFile.name.replace(/\.[^/.]+$/, '');
          const newName = `${baseName}_optimized.${ext}`;

          const delta = (imageFile.size - blob.size) / imageFile.size;
          const isReduced = blob.size < imageFile.size;

          resolve({
            name: newName,
            originalSize: imageFile.size,
            optimizedSize: blob.size,
            isReduced,
            percentChange: Math.round(Math.abs(delta) * 100),
            savingsRatio: delta,
            blob
          });
        }, format, qRatio);
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Failed to load image file'));
      };

      img.src = url;
    });
  }

  static formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AirgapUtilities };
} else if (typeof window !== 'undefined') {
  window.AirgapUtilities = AirgapUtilities;
}
