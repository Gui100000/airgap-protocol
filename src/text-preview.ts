import type { ReconstructedFile } from './types.ts';

export const INLINE_TEXT_MAX_BYTES = 256 * 1024;
export const INLINE_PREVIEW_DISPLAY_BYTES = 64 * 1024;

const EXPLICIT_TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/javascript',
  'application/ecmascript',
  'application/x-javascript',
  'application/x-sh',
  'application/x-shellscript',
  'application/sql',
  'application/graphql',
]);

const TEXT_FILE_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.csv',
  '.tsv',
  '.log',
  '.sh',
  '.bash',
  '.zsh',
  '.py',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
  '.css',
  '.html',
  '.htm',
  '.svg',
  '.sql',
  '.rs',
  '.go',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.java',
  '.rb',
  '.php',
  '.pem',
  '.pub',
  '.asc',
  '.key',
  '.csr',
  '.crt',
  '.cer',
]);

export interface InlineTextPreview {
  fullText: string;
  displayText: string;
  truncated: boolean;
  lineCount: number;
  byteLength: number;
}

function normalizeMimeType(mimeType: string): string {
  return mimeType.split(';', 1)[0].trim().toLowerCase();
}

function extractExtension(filename: string): string {
  const baseName = filename.split(/[/\\]/).pop()?.trim().toLowerCase() ?? '';
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx < 0) return '';
  return baseName.slice(dotIdx);
}

export function isTextPayloadCandidate(mimeType: string, filename: string): boolean {
  const normalized = normalizeMimeType(mimeType);
  if (normalized.startsWith('text/')) {
    return true;
  }
  if (
    EXPLICIT_TEXT_MIME_TYPES.has(normalized) ||
    normalized.endsWith('+json') ||
    normalized.endsWith('+xml')
  ) {
    return true;
  }
  if (normalized === '' || normalized === 'application/octet-stream') {
    const ext = extractExtension(filename);
    return ext !== '' && TEXT_FILE_EXTENSIONS.has(ext);
  }
  return false;
}

function toUint8Array(data: Uint8Array | number[]): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function sliceUtf8ToByteLimit(bytes: Uint8Array, maxBytes: number): Uint8Array {
  let end = Math.min(bytes.byteLength, maxBytes);
  // Backtrack past any trailing UTF-8 continuation bytes (10xxxxxx) so we never split a codepoint.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end);
}

export function decodeInlineTextPreview(
  file: Pick<ReconstructedFile, 'filename' | 'mimeType' | 'originalSize' | 'data'>,
): InlineTextPreview | null {
  if (!isTextPayloadCandidate(file.mimeType, file.filename)) {
    return null;
  }

  const bytes = toUint8Array(file.data);
  if (file.originalSize > INLINE_TEXT_MAX_BYTES || bytes.byteLength > INLINE_TEXT_MAX_BYTES) {
    return null;
  }

  let fullText: string;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    fullText = decoder.decode(bytes);
  } catch {
    return null;
  }

  const lineCount = fullText.length === 0 ? 0 : fullText.split(/\r\n|\r|\n/).length;

  if (bytes.byteLength > INLINE_PREVIEW_DISPLAY_BYTES) {
    const truncatedBytes = sliceUtf8ToByteLimit(bytes, INLINE_PREVIEW_DISPLAY_BYTES);
    const displayText = new TextDecoder('utf-8', { fatal: true }).decode(truncatedBytes);
    return {
      fullText,
      displayText,
      truncated: true,
      lineCount,
      byteLength: bytes.byteLength,
    };
  }

  return {
    fullText,
    displayText: fullText,
    truncated: false,
    lineCount,
    byteLength: bytes.byteLength,
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for non-secure or restricted offline contexts.
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.value = '';
    textarea.remove();
  }
}
