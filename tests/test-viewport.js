/**
 * AirGap Protocol - Viewport Accessibility Regression Test
 * Ensures index.html allows native browser pinch-zoom up to at least 200%
 * per WCAG 2.2 SC 1.4.4 (Resize Text) and Technique G142.
 */

const fs = require('fs');
const path = require('path');

/**
 * Extracts the content attribute of the <meta name="viewport"> tag from HTML.
 * @param {string} html
 * @returns {string | null}
 */
function extractViewportContent(html) {
  const metaTagRegex = /<meta\b[^>]*>/gi;
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  let tagMatch;
  while ((tagMatch = metaTagRegex.exec(html)) !== null) {
    const tag = tagMatch[0];
    const attrs = {};
    let attrMatch;
    attrRegex.lastIndex = 0;
    while ((attrMatch = attrRegex.exec(tag)) !== null) {
      const key = attrMatch[1].toLowerCase();
      const val = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
      attrs[key] = val;
    }
    if (attrs.name && attrs.name.trim().toLowerCase() === 'viewport') {
      return typeof attrs.content === 'string' ? attrs.content : null;
    }
  }
  return null;
}

/**
 * Validates a viewport meta content string against WCAG 2.2 SC 1.4.4 zoom rules.
 * Throws an Error if scaling is disabled or maximum-scale is below 2.0.
 * @param {string | null} content
 */
function validateViewportContent(content) {
  if (!content || !content.trim()) {
    throw new Error('Missing <meta name="viewport"> tag or empty content attribute.');
  }

  const directives = content
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);

  for (const directive of directives) {
    const eqIndex = directive.indexOf('=');
    if (eqIndex === -1) continue;

    const key = directive.slice(0, eqIndex).trim().toLowerCase();
    const rawValue = directive.slice(eqIndex + 1).trim().toLowerCase();

    if (key === 'user-scalable') {
      const numeric = Number(rawValue);
      const isAllowed =
        rawValue === 'yes' ||
        rawValue === 'true' ||
        (!Number.isNaN(numeric) && numeric >= 1);
      if (!isAllowed) {
        throw new Error(
          `Viewport disables zooming via "user-scalable=${rawValue}" (violates WCAG 2.2 SC 1.4.4).`
        );
      }
    }

    if (key === 'maximum-scale') {
      const maxScale = Number(rawValue);
      if (Number.isNaN(maxScale) || maxScale < 2.0) {
        throw new Error(
          `Viewport restricts zoom via "maximum-scale=${rawValue}" (< 2.0 violates WCAG 2.2 SC 1.4.4).`
        );
      }
    }
  }
}

function assertThrows(fn, label) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) {
    throw new Error(`Expected failure for case: ${label}`);
  }
}

function runSelfTests() {
  // Valid configurations
  validateViewportContent('width=device-width, initial-scale=1.0');
  validateViewportContent('width=device-width, initial-scale=1.0, maximum-scale=2.0');
  validateViewportContent('width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes');

  // Invalid configurations that must be rejected
  assertThrows(() => validateViewportContent(null), 'missing viewport');
  assertThrows(
    () => validateViewportContent('width=device-width, initial-scale=1.0, user-scalable=no'),
    'user-scalable=no'
  );
  assertThrows(
    () => validateViewportContent('width=device-width, initial-scale=1.0, user-scalable=0'),
    'user-scalable=0'
  );
  assertThrows(
    () => validateViewportContent('width=device-width, initial-scale=1.0, maximum-scale=1.0'),
    'maximum-scale=1.0'
  );
  assertThrows(
    () => validateViewportContent('width=device-width, initial-scale=1.0, maximum-scale=1.5'),
    'maximum-scale=1.5'
  );
  assertThrows(
    () => validateViewportContent('width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no'),
    'maximum-scale=1.0 + user-scalable=no'
  );
}

function main() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - VIEWPORT ACCESSIBILITY TEST');
  console.log('====================================================\n');

  process.stdout.write('• Running viewport validator self-tests ... ');
  runSelfTests();
  console.log('✅ PASSED');

  const indexPath = path.resolve(__dirname, '..', 'index.html');
  process.stdout.write(`• Checking ${path.relative(process.cwd(), indexPath)} viewport meta tag ... `);

  const html = fs.readFileSync(indexPath, 'utf8');
  const viewportContent = extractViewportContent(html);
  validateViewportContent(viewportContent);

  console.log(`✅ PASSED (content="${viewportContent}")\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`\n❌ FAILED: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { extractViewportContent, validateViewportContent };
