const assert = require('assert');
const fs = require('fs');
const path = require('path');

const cssPath = path.resolve(__dirname, '../css/style.css');
const css = fs.readFileSync(cssPath, 'utf8');

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

function getRuleBody(source, selectorRegex) {
  const match = source.match(selectorRegex);
  assert.ok(match, `Expected CSS rule matching ${selectorRegex}`);
  return match[1];
}

function getProp(ruleBody, propName) {
  const re = new RegExp(`(?:^|;|\\s)${propName}\\s*:\\s*([^;]+);`, 'i');
  const match = ruleBody.match(re);
  return match ? match[1].trim() : null;
}

const cleanCss = stripComments(css);

// 1. body::before scanline overlay
const scanlineBody = getRuleBody(cleanCss, /body::before\s*\{([^}]+)\}/);
const scanlineZ = Number(getProp(scanlineBody, 'z-index'));
assert.strictEqual(getProp(scanlineBody, 'position'), 'fixed', 'body::before must remain position: fixed');
assert.strictEqual(getProp(scanlineBody, 'pointer-events'), 'none', 'body::before must remain pointer-events: none');
assert.strictEqual(getProp(scanlineBody, 'opacity'), '0.35', 'body::before must preserve opacity: 0.35');
assert.ok(Number.isFinite(scanlineZ), 'body::before must declare a numeric z-index');

// 2. .qr-container
const qrBody = getRuleBody(cleanCss, /(?:^|\})\s*\.qr-container\s*\{([^}]+)\}/);
const qrZ = Number(getProp(qrBody, 'z-index'));
assert.strictEqual(getProp(qrBody, 'position'), 'relative', '.qr-container must declare position: relative');
assert.ok(Number.isFinite(qrZ), '.qr-container must declare a numeric z-index');

// 3. .top-nav
const topNavBody = getRuleBody(cleanCss, /(?:^|\})\s*\.top-nav\s*\{([^}]+)\}/);
const topNavZ = Number(getProp(topNavBody, 'z-index'));
assert.strictEqual(getProp(topNavBody, 'position'), 'sticky', '.top-nav must remain position: sticky');
assert.ok(Number.isFinite(topNavZ), '.top-nav must declare a numeric z-index');

// 4. Mobile .tab-bar inside @media (max-width: 768px)
const mobileTabBarMatch = cleanCss.match(/@media\s*\(\s*max-width\s*:\s*768px\s*\)\s*\{[\s\S]*?\.tab-bar\s*\{([^}]+)\}/);
assert.ok(mobileTabBarMatch, 'Expected mobile .tab-bar rule inside @media (max-width: 768px)');
const mobileTabBarBody = mobileTabBarMatch[1];
const tabBarZ = Number(getProp(mobileTabBarBody, 'z-index'));
assert.strictEqual(getProp(mobileTabBarBody, 'position'), 'fixed', 'Mobile .tab-bar must remain position: fixed');
assert.ok(Number.isFinite(tabBarZ), 'Mobile .tab-bar must declare a numeric z-index');

// 5. .hud-card must not create a stacking context via z-index that traps .qr-container
const hudCardBody = getRuleBody(cleanCss, /(?:^|\})\s*\.hud-card\s*\{([^}]+)\}/);
assert.strictEqual(
  getProp(hudCardBody, 'z-index'),
  null,
  '.hud-card must not set z-index so .qr-container is not trapped below body::before'
);

// 6. Strict stacking order assertion
assert.ok(
  scanlineZ < qrZ && qrZ < topNavZ && topNavZ < tabBarZ,
  `Expected z-index(body::before)=${scanlineZ} < z-index(.qr-container)=${qrZ} < z-index(.top-nav)=${topNavZ} < z-index(.tab-bar)=${tabBarZ}`
);

console.log(
  `✅ CSS stacking order verified: body::before (${scanlineZ}) < .qr-container (${qrZ}) < .top-nav (${topNavZ}) < mobile .tab-bar (${tabBarZ})`
);
