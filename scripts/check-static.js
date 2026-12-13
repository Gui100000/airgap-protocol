#!/usr/bin/env node
'use strict';

/**
 * AirGap Protocol - Zero-Dependency Static Analysis, Security & Hygiene Checks
 * Uses only Node.js built-in modules: fs, path, vm, child_process.
 * Exits with code 0 if all checks pass, or code 1 on any violation.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'wasm',
  '.githooks',
  'public',
  'assets',
  'css',
]);

const VENDORED_FILES = new Set([
  'js/jsqr.js',
]);

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

function collectFirstPartyJsFiles(dir, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = toPosixPath(path.relative(ROOT_DIR, fullPath));

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        collectFirstPartyJsFiles(fullPath, results);
      }
      continue;
    }

    if (
      entry.isFile() &&
      (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) &&
      !VENDORED_FILES.has(relPath)
    ) {
      results.push(relPath);
    }
  }
  return results.sort();
}

function collectFilesByExt(dir, exts, results = []) {
  if (!fs.existsSync(dir)) {
    return results;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = toPosixPath(path.relative(ROOT_DIR, fullPath));

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        collectFilesByExt(fullPath, exts, results);
      }
      continue;
    }

    if (
      entry.isFile() &&
      exts.some((ext) => entry.name.endsWith(ext)) &&
      !VENDORED_FILES.has(relPath)
    ) {
      results.push(relPath);
    }
  }
  return results.sort();
}

function getLineNumber(source, index) {
  return source.slice(0, index).split('\n').length;
}

/**
 * Check 1: Run `node --check` on all first-party JS/MJS files (excluding vendored files).
 */
function checkJsSyntax() {
  const errors = [];
  const jsFiles = collectFirstPartyJsFiles(ROOT_DIR);

  if (jsFiles.length === 0) {
    errors.push('Expected at least 1 first-party JS/MJS file, found 0.');
    return { name: 'JS Syntax (node --check)', count: jsFiles.length, errors };
  }

  for (const relPath of jsFiles) {
    const absPath = path.join(ROOT_DIR, relPath);
    try {
      execFileSync(process.execPath, ['--check', absPath], {
        cwd: ROOT_DIR,
        stdio: 'pipe',
        encoding: 'utf8',
      });
    } catch (err) {
      const detail = (err.stderr || err.message || 'Syntax error').trim();
      errors.push(`${relPath}: ${detail}`);
    }
  }

  return {
    name: `JS Syntax (node --check on ${jsFiles.length} first-party files)`,
    errors,
  };
}

/**
 * Check 2: Reject fetch(, XMLHttpRequest, and WebSocket in first-party runtime modules
 * under src/ and js/ (excluding vendored files), while allowing only Service Worker
 * `fetch(event.request)` in legacy sw.js if present.
 */
function checkZeroNetwork() {
  const errors = [];
  const jsModules = collectFilesByExt(path.join(ROOT_DIR, 'js'), ['.js', '.mjs']);
  const tsModules = collectFilesByExt(path.join(ROOT_DIR, 'src'), ['.ts', '.tsx', '.js', '.mjs']);
  const runtimeModules = [...tsModules, ...jsModules];

  const forbiddenPatterns = [
    { label: 'fetch(', regex: /\bfetch\s*\(/g },
    { label: 'XMLHttpRequest', regex: /\bXMLHttpRequest\b/g },
    { label: 'WebSocket', regex: /\bWebSocket\b/g },
  ];

  for (const relPath of runtimeModules) {
    const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    for (const { label, regex } of forbiddenPatterns) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(content)) !== null) {
        const line = getLineNumber(content, match.index);
        errors.push(`${relPath}:${line} contains forbidden network API "${label}"`);
      }
    }
  }

  // Check legacy sw.js if present: forbid XMLHttpRequest / WebSocket, and allow only fetch(event.request)
  const swPath = path.join(ROOT_DIR, 'sw.js');
  const hasSw = fs.existsSync(swPath);
  if (hasSw) {
    const swContent = fs.readFileSync(swPath, 'utf8');
    for (const { label, regex } of forbiddenPatterns.slice(1)) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(swContent)) !== null) {
        const line = getLineNumber(swContent, match.index);
        errors.push(`sw.js:${line} contains forbidden network API "${label}"`);
      }
    }

    const swFetchRegex = /\bfetch\s*\(([^)]*)\)/g;
    let match;
    while ((match = swFetchRegex.exec(swContent)) !== null) {
      const arg = match[1].trim();
      if (arg !== 'event.request') {
        const line = getLineNumber(swContent, match.index);
        errors.push(
          `sw.js:${line} contains disallowed fetch(${arg}); only fetch(event.request) is permitted in sw.js`
        );
      }
    }
  }

  const scopeDesc = hasSw
    ? `${tsModules.length} src/ + ${jsModules.length} js/ modules + sw.js`
    : `${tsModules.length} src/ + ${jsModules.length} js/ modules`;

  return {
    name: `Zero-Network Policy (${scopeDesc})`,
    errors,
  };
}

/**
 * Check 3: Verify index.html defines a strict Content-Security-Policy with
 * connect-src restricted strictly to 'none' or 'self' (no external origins).
 */
function checkIndexCsp() {
  const errors = [];
  const indexPath = path.join(ROOT_DIR, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');

  const metaTagRegex = /<meta\b[^>]*>/gi;
  let cspContent = null;
  let match;

  while ((match = metaTagRegex.exec(html)) !== null) {
    const tag = match[0];
    if (/http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(tag)) {
      const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (contentMatch) {
        cspContent = (contentMatch[1] ?? contentMatch[2] ?? '').trim();
      }
      break;
    }
  }

  if (!cspContent) {
    errors.push('index.html is missing a <meta http-equiv="Content-Security-Policy"> tag.');
    return { name: 'CSP Policy (index.html)', errors };
  }

  const directives = cspContent
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);

  const connectDirectives = directives.filter((d) => /^connect-src(?:\s|$)/i.test(d));
  if (connectDirectives.length === 0) {
    errors.push('index.html CSP is missing a connect-src directive.');
  } else if (connectDirectives.length > 1) {
    errors.push('index.html CSP defines multiple connect-src directives.');
  } else {
    const tokens = connectDirectives[0].split(/\s+/).slice(1);
    const allowed =
      tokens.length === 1 && (tokens[0] === "'none'" || tokens[0] === "'self'");
    if (!allowed) {
      errors.push(
        `index.html CSP connect-src must be strictly 'none' or 'self', found: "${connectDirectives[0]}"`
      );
    }
  }

  return {
    name: 'CSP Policy (index.html)',
    errors,
  };
}

/**
 * Check 4: Verify all precached PWA assets exist on disk.
 * Checks legacy sw.js ASSETS_TO_CACHE if present; otherwise validates vite.config.ts includeAssets under public/.
 */
function checkSwCacheAssets() {
  const errors = [];
  const swPath = path.join(ROOT_DIR, 'sw.js');

  if (fs.existsSync(swPath)) {
    const swSource = fs.readFileSync(swPath, 'utf8');

    const sandbox = {
      self: {
        addEventListener: () => {},
        skipWaiting: () => {},
        clients: { claim: () => {} },
      },
      caches: {
        open: () => Promise.resolve({ addAll: () => {}, put: () => {} }),
        keys: () => Promise.resolve([]),
        delete: () => Promise.resolve(true),
        match: () => Promise.resolve(undefined),
      },
      console,
      __ASSETS_TO_CACHE__: null,
    };

    try {
      vm.runInNewContext(
        `${swSource}\n;__ASSETS_TO_CACHE__ = typeof ASSETS_TO_CACHE !== 'undefined' ? ASSETS_TO_CACHE : null;`,
        sandbox,
        { filename: 'sw.js' }
      );
    } catch (err) {
      errors.push(`Failed to evaluate sw.js: ${err.message}`);
      return { name: 'Service Worker Cache Integrity (sw.js)', errors };
    }

    const assets = sandbox.__ASSETS_TO_CACHE__;
    if (!Array.isArray(assets) || assets.length === 0) {
      errors.push('sw.js does not define a non-empty ASSETS_TO_CACHE array.');
      return { name: 'Service Worker Cache Integrity (sw.js)', errors };
    }

    for (const asset of assets) {
      if (typeof asset !== 'string' || asset.trim() === '') {
        errors.push(`sw.js ASSETS_TO_CACHE contains invalid entry: ${JSON.stringify(asset)}`);
        continue;
      }
      const cleanPath = asset.split(/[?#]/)[0];
      const resolved = path.resolve(ROOT_DIR, cleanPath);
      if (!resolved.startsWith(ROOT_DIR)) {
        errors.push(`sw.js cache path escapes repository root: "${asset}"`);
        continue;
      }
      if (!fs.existsSync(resolved)) {
        errors.push(`sw.js cache path does not exist on disk: "${asset}"`);
      }
    }

    return {
      name: `Service Worker Cache Integrity (${assets.length} paths in sw.js)`,
      errors,
    };
  }

  // v3.0 Vite PWA: verify includeAssets declared in vite.config.ts exist under public/
  const viteConfigPath = path.join(ROOT_DIR, 'vite.config.ts');
  if (!fs.existsSync(viteConfigPath)) {
    errors.push('Neither sw.js nor vite.config.ts was found to verify PWA precached assets.');
    return { name: 'PWA Cache Asset Integrity', errors };
  }

  const viteConfig = fs.readFileSync(viteConfigPath, 'utf8');
  const includeMatch = viteConfig.match(/\bincludeAssets\s*:\s*\[([\s\S]*?)\]/);
  if (!includeMatch) {
    errors.push('vite.config.ts is missing VitePWA includeAssets array.');
    return { name: 'PWA Cache Asset Integrity (vite.config.ts)', errors };
  }

  const assets = [];
  const stringLiteralRegex = /['"]([^'"]+)['"]/g;
  let m;
  while ((m = stringLiteralRegex.exec(includeMatch[1])) !== null) {
    assets.push(m[1]);
  }

  if (assets.length === 0) {
    errors.push('vite.config.ts includeAssets array is empty.');
    return { name: 'PWA Cache Asset Integrity (vite.config.ts)', errors };
  }

  const publicDir = path.join(ROOT_DIR, 'public');
  const publicPrefix = publicDir + path.sep;
  for (const asset of assets) {
    const cleanPath = asset.split(/[?#]/)[0];
    const resolved = path.resolve(publicDir, cleanPath);
    if (resolved !== publicDir && !resolved.startsWith(publicPrefix)) {
      errors.push(`vite.config.ts includeAssets path escapes public/: "${asset}"`);
      continue;
    }
    if (!fs.existsSync(resolved)) {
      errors.push(`vite.config.ts includeAssets path does not exist under public/: "${asset}"`);
    }
  }

  return {
    name: `PWA Cache Asset Integrity (${assets.length} includeAssets in vite.config.ts)`,
    errors,
  };
}

function extractBalancedObjectLiteral(source, startIndex) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '`') {
        inTemplate = false;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }

    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIndex, i + 1);
      }
    }
  }
  return null;
}

/**
 * Check 5: Verify i18n dictionary parity (src/i18n.ts or legacy js/i18n.js) and ensure
 * index.html has no unresolved or dangling data-i18n* attributes.
 */
function checkI18nParity() {
  const errors = [];
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const attrRegex = /\bdata-i18n(?:-[a-z-]+)?\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  const htmlKeys = new Set();
  let match;
  while ((match = attrRegex.exec(indexHtml)) !== null) {
    const key = (match[1] ?? match[2] ?? '').trim();
    if (key) {
      htmlKeys.add(key);
    }
  }

  const tsI18nPath = path.join(ROOT_DIR, 'src', 'i18n.ts');
  const jsI18nPath = path.join(ROOT_DIR, 'js', 'i18n.js');

  let dict = null;
  let sourceLabel = null;

  if (fs.existsSync(tsI18nPath)) {
    sourceLabel = 'src/i18n.ts';
    const tsSource = fs.readFileSync(tsI18nPath, 'utf8');
    const declMatch = /\bconst\s+DICTIONARY\b[^=]*=\s*\{/.exec(tsSource);
    if (!declMatch) {
      errors.push('src/i18n.ts does not define a DICTIONARY object.');
      return { name: 'i18n Dictionary Parity (src/i18n.ts & index.html)', errors };
    }
    const braceIndex = declMatch.index + declMatch[0].length - 1;
    const objLiteral = extractBalancedObjectLiteral(tsSource, braceIndex);
    if (!objLiteral) {
      errors.push('Failed to parse DICTIONARY object literal in src/i18n.ts.');
      return { name: 'i18n Dictionary Parity (src/i18n.ts & index.html)', errors };
    }
    try {
      dict = vm.runInNewContext(`(${objLiteral})`, Object.create(null), {
        filename: 'src/i18n.ts',
      });
    } catch (err) {
      errors.push(`Failed to evaluate DICTIONARY in src/i18n.ts: ${err.message}`);
      return { name: 'i18n Dictionary Parity (src/i18n.ts & index.html)', errors };
    }
  } else if (fs.existsSync(jsI18nPath)) {
    sourceLabel = 'js/i18n.js';
    const i18nSource = fs.readFileSync(jsI18nPath, 'utf8');

    const sandbox = {
      module: { exports: {} },
      exports: {},
      console,
    };
    sandbox.exports = sandbox.module.exports;

    try {
      vm.runInNewContext(i18nSource, sandbox, { filename: 'js/i18n.js' });
    } catch (err) {
      errors.push(`Failed to load js/i18n.js: ${err.message}`);
      return { name: 'i18n Dictionary Parity (js/i18n.js & index.html)', errors };
    }

    dict = sandbox.module.exports && sandbox.module.exports.I18N_DICTIONARY;
  } else {
    for (const key of htmlKeys) {
      errors.push(
        `index.html references data-i18n key "${key}" but neither src/i18n.ts nor js/i18n.js is present.`
      );
    }
    return {
      name: `i18n Integrity (${htmlKeys.size} data-i18n refs in index.html)`,
      errors,
    };
  }

  if (!dict || typeof dict.en !== 'object' || typeof dict.it !== 'object') {
    errors.push(`${sourceLabel} does not define a dictionary with "en" and "it" locales.`);
    return { name: `i18n Dictionary Parity (${sourceLabel} & index.html)`, errors };
  }

  const enKeys = Object.keys(dict.en);
  const itKeys = Object.keys(dict.it);
  const enSet = new Set(enKeys);
  const itSet = new Set(itKeys);

  if (enKeys.length === 0 || itKeys.length === 0) {
    errors.push(`${sourceLabel} locales "en" and "it" must both be non-empty.`);
  }

  for (const key of enKeys) {
    if (!itSet.has(key)) {
      errors.push(`i18n key "${key}" exists in "en" but is missing from "it".`);
    }
    if (typeof dict.en[key] !== 'string' || dict.en[key].trim() === '') {
      errors.push(`i18n key "${key}" in "en" must be a non-empty string.`);
    }
  }

  for (const key of itKeys) {
    if (!enSet.has(key)) {
      errors.push(`i18n key "${key}" exists in "it" but is missing from "en".`);
    }
    if (typeof dict.it[key] !== 'string' || dict.it[key].trim() === '') {
      errors.push(`i18n key "${key}" in "it" must be a non-empty string.`);
    }
  }

  for (const key of htmlKeys) {
    if (!enSet.has(key)) {
      errors.push(`index.html references data-i18n key "${key}" missing from ${sourceLabel} (en).`);
    }
    if (!itSet.has(key)) {
      errors.push(`index.html references data-i18n key "${key}" missing from ${sourceLabel} (it).`);
    }
  }

  return {
    name: `i18n Parity (${enKeys.length} EN / ${itKeys.length} IT keys in ${sourceLabel}, ${htmlKeys.size} index.html refs)`,
    errors,
  };
}

/**
 * Check 6: Ensure no ignored files are tracked in the Git index.
 */
function checkGitIgnoredTracked() {
  const errors = [];
  let output = '';
  try {
    output = execFileSync('git', ['ls-files', '-i', '-c', '--exclude-standard'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    errors.push(`Failed to run git ls-files: ${(err.stderr || err.message).trim()}`);
    return { name: 'Git Hygiene (no tracked ignored files)', errors };
  }

  if (output.length > 0) {
    const trackedIgnored = output.split(/\r?\n/).filter(Boolean);
    for (const file of trackedIgnored) {
      errors.push(`Ignored file is tracked in Git index: ${file}`);
    }
  }

  return {
    name: 'Git Hygiene (no tracked ignored files)',
    errors,
  };
}

function main() {
  console.log('======================================================');
  console.log('AirGap Protocol - Static Analysis & Hygiene Checks');
  console.log('======================================================');

  const results = [
    checkJsSyntax(),
    checkZeroNetwork(),
    checkIndexCsp(),
    checkSwCacheAssets(),
    checkI18nParity(),
    checkGitIgnoredTracked(),
  ];

  let totalErrors = 0;

  for (const result of results) {
    if (result.errors.length === 0) {
      console.log(`[PASS] ${result.name}`);
    } else {
      console.error(`[FAIL] ${result.name}`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      totalErrors += result.errors.length;
    }
  }

  console.log('======================================================');
  if (totalErrors > 0) {
    console.error(`Static checks FAILED with ${totalErrors} error(s).`);
    process.exit(1);
  }

  console.log(`All ${results.length} static check suites PASSED.`);
}

main();
