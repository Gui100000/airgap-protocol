/**
 * AirGap Protocol - WCAG 2.2 SC 1.4.11 Interactive Border Contrast Verification
 * Parses src/styles.css tokens and verifies:
 * 1. --border-control and --border-control-accent achieve >= 3.0:1 on --bg-secondary and --bg-tertiary
 * 2. @media (prefers-contrast: more) overrides achieve higher contrast (>= 7.0:1)
 * 3. --text-muted maintains >= 4.5:1 on --bg-tertiary (WCAG 2.2 SC 1.4.3 guardrail)
 * 4. Interactive selectors reference semantic control border tokens while decorative containers retain --border-subtle
 * 5. Explicit :focus-visible outline and @media (forced-colors: active) rules exist
 */

const fs = require('fs');
const path = require('path');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (err) {
    console.log(`❌ FAILED: ${err.message}`);
    failedTests++;
  }
}

function parseHexColor(hex) {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected opaque 6-digit hex color, got "${hex}"`);
  }
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

function relativeLuminance(hex) {
  const { r, g, b } = parseHexColor(hex);
  const linearize = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(hexA, hexB) {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssCustomProperties(block) {
  const tokens = {};
  const propRegex = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let match;
  while ((match = propRegex.exec(block)) !== null) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}

function extractBlockAfter(css, headerRegex) {
  const match = headerRegex.exec(css);
  if (!match) return null;
  const startIdx = match.index + match[0].length;
  let depth = 1;
  let idx = startIdx;
  while (idx < css.length && depth > 0) {
    if (css[idx] === '{') depth++;
    else if (css[idx] === '}') depth--;
    idx++;
  }
  return css.slice(startIdx, idx - 1);
}

function extractSelectorRules(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const blocks = [];
  let match;
  while ((match = regex.exec(css)) !== null) {
    blocks.push(match[1]);
  }
  return blocks.join('\n');
}

function main() {
  console.log('====================================================');
  console.log('🎨 AIRGAP PROTOCOL - WCAG 2.2 CONTRAST VERIFICATION');
  console.log('====================================================\n');

  const cssPath = path.join(__dirname, '../src/styles.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  const rootBlock = extractBlockAfter(css, /:root\s*\{/);
  assert(rootBlock !== null, 'Could not locate :root block in src/styles.css');
  const rootTokens = extractCssCustomProperties(rootBlock);

  const bgSecondary = rootTokens['--bg-secondary'];
  const bgTertiary = rootTokens['--bg-tertiary'];
  const borderControl = rootTokens['--border-control'];
  const borderControlAccent = rootTokens['--border-control-accent'];
  const textMuted = rootTokens['--text-muted'];
  const neonCyan = rootTokens['--neon-cyan'];

  runTest(':root defines opaque interactive border and surface tokens', () => {
    for (const [name, value] of Object.entries({
      '--bg-secondary': bgSecondary,
      '--bg-tertiary': bgTertiary,
      '--border-control': borderControl,
      '--border-control-accent': borderControlAccent,
      '--text-muted': textMuted,
      '--neon-cyan': neonCyan,
    })) {
      assert(Boolean(value), `Missing token ${name} in :root`);
      parseHexColor(value);
    }
  });

  runTest('--border-control achieves >= 3.0:1 on --bg-secondary and --bg-tertiary', () => {
    const ratioSecondary = contrastRatio(borderControl, bgSecondary);
    const ratioTertiary = contrastRatio(borderControl, bgTertiary);
    assert(
      ratioSecondary >= 3.0,
      `--border-control (${borderControl}) on --bg-secondary (${bgSecondary}) is ${ratioSecondary.toFixed(2)}:1 (< 3.0:1)`
    );
    assert(
      ratioTertiary >= 3.0,
      `--border-control (${borderControl}) on --bg-tertiary (${bgTertiary}) is ${ratioTertiary.toFixed(2)}:1 (< 3.0:1)`
    );
  });

  runTest('--border-control-accent achieves >= 3.0:1 on --bg-secondary and --bg-tertiary', () => {
    const ratioSecondary = contrastRatio(borderControlAccent, bgSecondary);
    const ratioTertiary = contrastRatio(borderControlAccent, bgTertiary);
    assert(
      ratioSecondary >= 3.0,
      `--border-control-accent (${borderControlAccent}) on --bg-secondary (${bgSecondary}) is ${ratioSecondary.toFixed(2)}:1 (< 3.0:1)`
    );
    assert(
      ratioTertiary >= 3.0,
      `--border-control-accent (${borderControlAccent}) on --bg-tertiary (${bgTertiary}) is ${ratioTertiary.toFixed(2)}:1 (< 3.0:1)`
    );
  });

  runTest('--text-muted maintains >= 4.5:1 on --bg-tertiary (WCAG 2.2 SC 1.4.3)', () => {
    const ratio = contrastRatio(textMuted, bgTertiary);
    assert(
      ratio >= 4.5,
      `--text-muted (${textMuted}) on --bg-tertiary (${bgTertiary}) is ${ratio.toFixed(2)}:1 (< 4.5:1)`
    );
  });

  runTest('Interactive controls reference semantic border tokens', () => {
    for (const selector of ['.tab-btn', '.select-input', '.btn-secondary', '.progress-track']) {
      const rules = extractSelectorRules(css, selector);
      assert(
        rules.includes('var(--border-control)'),
        `Selector ${selector} must reference var(--border-control)`
      );
    }
    for (const selector of ['.dropzone', '.tab-btn:hover']) {
      const rules = extractSelectorRules(css, selector);
      assert(
        rules.includes('var(--border-control-accent)'),
        `Selector ${selector} must reference var(--border-control-accent)`
      );
    }
  });

  runTest('Decorative containers retain --border-subtle', () => {
    for (const selector of ['.hud-card', '.telemetry-box', '.meta-card']) {
      const rules = extractSelectorRules(css, selector);
      assert(
        rules.includes('var(--border-subtle)'),
        `Decorative container ${selector} should retain var(--border-subtle)`
      );
    }
  });

  const focusRingColor = rootTokens['--focus-ring-color'] || neonCyan;

  runTest(':focus-visible outline uses high-contrast focus ring token (>= 3.0:1)', () => {
    const ratio = contrastRatio(focusRingColor, bgSecondary);
    assert(ratio >= 3.0, `Focus ring color (${focusRingColor}) contrast is ${ratio.toFixed(2)}:1 (< 3.0:1)`);
    assert(
      /:focus-visible[\s\S]*?outline\s*:\s*(?:var\(--focus-ring-width\)|2px)\s+solid\s+var\(--(?:focus-ring-color|neon-cyan)\)/.test(css),
      'Expected explicit :focus-visible outline using --focus-ring-color or --neon-cyan'
    );
  });

  runTest('@media (prefers-contrast: more) raises interactive border contrast', () => {
    const mediaBlock = extractBlockAfter(css, /@media\s*\(\s*prefers-contrast\s*:\s*more\s*\)\s*\{/);
    assert(mediaBlock !== null, 'Missing @media (prefers-contrast: more) block');
    const hcRootBlock = extractBlockAfter(mediaBlock, /:root\s*\{/);
    assert(hcRootBlock !== null, 'Missing :root override inside @media (prefers-contrast: more)');
    const hcTokens = extractCssCustomProperties(hcRootBlock);

    const hcControl = hcTokens['--border-control'];
    const hcAccent = hcTokens['--border-control-accent'];
    assert(Boolean(hcControl) && Boolean(hcAccent), 'Missing high-contrast border token overrides');

    const hcControlRatio = contrastRatio(hcControl, bgSecondary);
    const hcAccentRatio = contrastRatio(hcAccent, bgSecondary);
    assert(
      hcControlRatio >= 7.0,
      `prefers-contrast --border-control (${hcControl}) ratio is ${hcControlRatio.toFixed(2)}:1 (< 7.0:1)`
    );
    assert(
      hcAccentRatio >= 7.0,
      `prefers-contrast --border-control-accent (${hcAccent}) ratio is ${hcAccentRatio.toFixed(2)}:1 (< 7.0:1)`
    );
  });

  runTest('@media (forced-colors: active) preserves native system borders', () => {
    const forcedColorsBlock = extractBlockAfter(css, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/);
    assert(forcedColorsBlock !== null, 'Missing @media (forced-colors: active) block');
    assert(
      forcedColorsBlock.includes('ButtonBorder') && forcedColorsBlock.includes('Highlight'),
      '@media (forced-colors: active) must map borders/outlines to system colors (ButtonBorder, Highlight)'
    );
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

main();
