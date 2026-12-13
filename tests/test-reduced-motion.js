/**
 * AirGap Protocol — Reduced Motion & In-App Toggle Verification Suite
 * Verifies WCAG 2.2 SC 2.2.2 (Pause, Stop, Hide) and SC 2.3.3 (C39) compliance
 * across the active Vite/TypeScript PWA.
 */

const fs = require('fs');
const path = require('path');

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
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const reducedMotionTs = fs.readFileSync(path.join(ROOT, 'src/reduced-motion.ts'), 'utf8');
const mainTs = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');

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

test('src/reduced-motion.ts safely handles localStorage errors, OS preference, and toggle state', () => {
  assert(
    reducedMotionTs.includes('airgap_reduced_motion'),
    'src/reduced-motion.ts must persist under airgap_reduced_motion'
  );
  assert(
    reducedMotionTs.includes('prefers-reduced-motion: reduce'),
    'src/reduced-motion.ts must check window.matchMedia("(prefers-reduced-motion: reduce)")'
  );
  assert(
    reducedMotionTs.includes('aria-pressed'),
    'src/reduced-motion.ts must update aria-pressed on #motionToggleBtn'
  );
  assert(
    /try\s*\{[\s\S]*?localStorage\.getItem/.test(reducedMotionTs) &&
      /try\s*\{[\s\S]*?localStorage\.setItem/.test(reducedMotionTs),
    'src/reduced-motion.ts must wrap localStorage access in try/catch'
  );
});

test('src/main.ts initializes setupReducedMotion during bootstrap', () => {
  assert(
    mainTs.includes('setupReducedMotion()'),
    'src/main.ts must call setupReducedMotion() during bootstrap'
  );
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
