/**
 * AirGap Protocol — Reduced Motion & In-App Toggle Verification Suite
 * Verifies WCAG 2.2 SC 2.2.2 (Pause, Stop, Hide) and SC 2.3.3 (C39) compliance
 * across the active Vite/TypeScript PWA and legacy stylesheets/i18n.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function test(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    fn();
    console.log('✅ PASSED');
    passed++;
  } catch (err) {
    console.log('❌ FAILED:', err.message);
    failed++;
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

console.log('====================================================');
console.log('🧪 AIRGAP PROTOCOL — REDUCED MOTION VERIFICATION');
console.log('====================================================\n');

const activeCss = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
const legacyCss = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const i18nSrc = fs.readFileSync(path.join(ROOT, 'js/i18n.js'), 'utf8');
const reducedMotionTs = fs.readFileSync(path.join(ROOT, 'src/reduced-motion.ts'), 'utf8');

test('Active PWA CSS has @media (prefers-reduced-motion: reduce) disabling .scanline animation', () => {
  const mediaMatch = activeCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/);
  assert(mediaMatch, 'Missing @media (prefers-reduced-motion: reduce) block in src/styles.css');
  const block = mediaMatch[0];
  assert(block.includes('.scanline'), 'prefers-reduced-motion block must target .scanline');
  assert(/animation:\s*none/.test(block), 'prefers-reduced-motion block must set animation: none');
  assert(/display:\s*none/.test(block), 'prefers-reduced-motion block must hide .scanline');
  assert(/transition:\s*none/.test(block), 'prefers-reduced-motion block must disable decorative transitions');
});

test('Active PWA CSS has body[data-reduced-motion="true"] disabling .scanline animation', () => {
  assert(
    /body\[data-reduced-motion=['"]true['"]\]\s*\.scanline[\s\S]*?animation:\s*none/.test(activeCss),
    'Missing body[data-reduced-motion="true"] animation: none rule for .scanline in src/styles.css'
  );
  assert(
    /body\[data-reduced-motion=['"]true['"]\]\s*\.scanline[\s\S]*?display:\s*none/.test(activeCss),
    'Missing body[data-reduced-motion="true"] display: none rule for .scanline in src/styles.css'
  );
});

test('Active PWA index.html includes native #motionToggleBtn button with aria-pressed="false"', () => {
  const btnMatch = indexHtml.match(/<button\b[^>]*id="motionToggleBtn"[^>]*>/);
  assert(btnMatch, 'Missing <button id="motionToggleBtn"> in index.html');
  const tag = btnMatch[0];
  assert(/type="button"/.test(tag), '#motionToggleBtn must have type="button"');
  assert(/aria-pressed="false"/.test(tag), '#motionToggleBtn must initialize aria-pressed="false"');
});

test('Legacy css/style.css gates scan-pulse and laser-sweep behind .camera-wrapper.scanning', () => {
  const targetBoxBlock = legacyCss.match(/\.target-box\s*\{[^}]*\}/);
  assert(targetBoxBlock, 'Missing .target-box rule in css/style.css');
  assert(
    !/animation:\s*scan-pulse/.test(targetBoxBlock[0]),
    '.target-box must not run scan-pulse when idle'
  );
  assert(
    /\.camera-wrapper\.scanning\s+\.target-box\s*\{[^}]*animation:\s*scan-pulse/.test(legacyCss),
    'scan-pulse must be gated behind .camera-wrapper.scanning .target-box'
  );

  const laserBlock = legacyCss.match(/\.laser-scanline\s*\{[^}]*\}/);
  assert(laserBlock, 'Missing .laser-scanline rule in css/style.css');
  assert(
    !/animation:\s*laser-sweep/.test(laserBlock[0]),
    '.laser-scanline must not run laser-sweep when idle'
  );
  assert(
    /\.camera-wrapper\.scanning\s+\.laser-scanline\s*\{[^}]*animation:\s*laser-sweep/.test(legacyCss),
    'laser-sweep must be gated behind .camera-wrapper.scanning .laser-scanline'
  );
});

test('Legacy css/style.css disables all decorative animations under prefers-reduced-motion and data-reduced-motion', () => {
  const requiredSelectors = [
    '.airgap-badge::before',
    '.target-box',
    '.laser-scanline',
    '.tab-panel.active',
    '.completion-banner.active',
  ];

  const mediaMatch = legacyCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/);
  assert(mediaMatch, 'Missing @media (prefers-reduced-motion: reduce) in css/style.css');
  for (const sel of requiredSelectors) {
    assert(
      mediaMatch[0].includes(sel),
      `prefers-reduced-motion block in css/style.css must target ${sel}`
    );
  }
  assert(/animation:\s*none/.test(mediaMatch[0]), 'prefers-reduced-motion block must set animation: none');

  for (const sel of requiredSelectors) {
    assert(
      legacyCss.includes(`body[data-reduced-motion="true"] ${sel}`),
      `Missing body[data-reduced-motion="true"] rule for ${sel} in css/style.css`
    );
  }
});

test('Legacy js/i18n.js provides EN and IT translations for motion toggle and settings switch', () => {
  const sandbox = {
    document: {
      documentElement: { lang: 'en' },
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(i18nSrc + '\nthis.__I18N__ = { I18N_DICTIONARY, i18n };', sandbox);

  const { I18N_DICTIONARY, i18n } = sandbox.__I18N__;
  assert(I18N_DICTIONARY.en.motionToggleOn === 'MOTION: ON', 'Missing EN motionToggleOn');
  assert(I18N_DICTIONARY.en.motionToggleOff === 'MOTION: OFF', 'Missing EN motionToggleOff');
  assert(Boolean(I18N_DICTIONARY.en.prefReducedMotion), 'Missing EN prefReducedMotion');

  assert(I18N_DICTIONARY.it.motionToggleOn === 'MOTO: ON', 'Missing IT motionToggleOn');
  assert(I18N_DICTIONARY.it.motionToggleOff === 'MOTO: OFF', 'Missing IT motionToggleOff');
  assert(Boolean(I18N_DICTIONARY.it.prefReducedMotion), 'Missing IT prefReducedMotion');

  i18n.setLanguage('en');
  assert(i18n.t('motionToggleOff') === 'MOTION: OFF', 'EN lookup failed');
  i18n.setLanguage('it');
  assert(i18n.t('motionToggleOff') === 'MOTO: OFF', 'IT lookup failed');
});

test('src/reduced-motion.ts safely handles localStorage errors, OS preference, and toggle state', () => {
  assert(
    reducedMotionTs.includes("airgap_reduced_motion"),
    'src/reduced-motion.ts must persist under airgap_reduced_motion'
  );
  assert(
    reducedMotionTs.includes("prefers-reduced-motion: reduce"),
    'src/reduced-motion.ts must check window.matchMedia("(prefers-reduced-motion: reduce)")'
  );
  assert(
    reducedMotionTs.includes("aria-pressed"),
    'src/reduced-motion.ts must update aria-pressed on #motionToggleBtn'
  );
  assert(
    /try\s*\{[\s\S]*?localStorage\.getItem/.test(reducedMotionTs) &&
      /try\s*\{[\s\S]*?localStorage\.setItem/.test(reducedMotionTs),
    'src/reduced-motion.ts must wrap localStorage access in try/catch'
  );
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
