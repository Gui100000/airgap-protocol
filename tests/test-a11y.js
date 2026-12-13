/**
 * AirGap Protocol — Accessibility Helper & Markup Verification Suite
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const AirgapA11y = require(path.join(rootDir, 'js', 'a11y.js'));

function createMockElement(id) {
  const attrs = new Map();
  return {
    id,
    textContent: '',
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    }
  };
}

function setupMockDocument() {
  const elements = new Map();
  const ids = [
    'a11yLivePolite',
    'a11yLiveAssertive',
    'txQrCanvas',
    'txQrCanvasDesc',
    'rxConstellationCanvas',
    'rxConstellationDesc'
  ];
  ids.forEach((id) => elements.set(id, createMockElement(id)));

  global.document = {
    getElementById(id) {
      return elements.get(id) || null;
    }
  };
  return elements;
}

async function runTests() {
  let passed = 0;

  // Test 1: Polite announcements & deduplication
  {
    const els = setupMockDocument();
    AirgapA11y.reset();

    assert.strictEqual(AirgapA11y.announcePolite('Ready to stream', 'tx-status'), true);
    assert.strictEqual(els.get('a11yLivePolite').textContent, 'Ready to stream');

    // Duplicate message for same key is suppressed
    assert.strictEqual(AirgapA11y.announcePolite('Ready to stream', 'tx-status'), false);

    // Different message for same key is announced
    assert.strictEqual(AirgapA11y.announcePolite('Streaming at 15 FPS', 'tx-status'), true);
    assert.strictEqual(els.get('a11yLivePolite').textContent, 'Streaming at 15 FPS');

    // Empty message is ignored
    assert.strictEqual(AirgapA11y.announcePolite('   ', 'tx-status'), false);
    passed++;
    console.log('✅ Test 1 passed: Polite announcements & deduplication');
  }

  // Test 2: Assertive alert repeat clears and re-injects via timer
  {
    const els = setupMockDocument();
    AirgapA11y.reset();

    assert.strictEqual(AirgapA11y.announceAssertive('File exceeds 100 MB limit', 'tx-size-error'), true);
    assert.strictEqual(els.get('a11yLiveAssertive').textContent, 'File exceeds 100 MB limit');

    // Repeated urgent alert clears text immediately and re-injects after short timer
    assert.strictEqual(
      AirgapA11y.announceAssertive('File exceeds 100 MB limit', 'tx-size-error', { forceRepeat: true }),
      true
    );
    assert.strictEqual(els.get('a11yLiveAssertive').textContent, '');

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(els.get('a11yLiveAssertive').textContent, 'File exceeds 100 MB limit');
    passed++;
    console.log('✅ Test 2 passed: Assertive alert clear & re-inject timer');
  }

  // Test 3: Canvas description helper & throttling
  {
    const els = setupMockDocument();
    AirgapA11y.reset();

    const updated = AirgapA11y.updateCanvasDescription('rxConstellationCanvas', {
      label: 'Fountain block constellation matrix',
      descriptionId: 'rxConstellationDesc',
      description: 'Fountain recovery 25% complete',
      fallbackText: 'Visual matrix of received blocks.',
      throttleMs: 1000,
      throttleKey: 'rx-constellation'
    });
    assert.strictEqual(updated, true);

    const canvas = els.get('rxConstellationCanvas');
    assert.strictEqual(canvas.getAttribute('role'), 'img');
    assert.strictEqual(canvas.getAttribute('aria-label'), 'Fountain block constellation matrix');
    assert.strictEqual(canvas.getAttribute('aria-describedby'), 'rxConstellationDesc');
    assert.strictEqual(canvas.textContent, 'Visual matrix of received blocks.');
    assert.strictEqual(els.get('rxConstellationDesc').textContent, 'Fountain recovery 25% complete');

    // Throttled update within 1000ms is skipped
    const throttled = AirgapA11y.updateCanvasDescription('rxConstellationCanvas', {
      label: 'Fountain block constellation matrix',
      descriptionId: 'rxConstellationDesc',
      description: 'Fountain recovery 50% complete',
      throttleMs: 1000,
      throttleKey: 'rx-constellation'
    });
    assert.strictEqual(throttled, false);
    assert.strictEqual(els.get('rxConstellationDesc').textContent, 'Fountain recovery 25% complete');

    // Forced update (e.g. 100% completion or language switch) bypasses throttle
    const forced = AirgapA11y.updateCanvasDescription('rxConstellationCanvas', {
      label: 'Fountain block constellation matrix',
      descriptionId: 'rxConstellationDesc',
      description: 'Fountain recovery 100% complete',
      throttleMs: 1000,
      throttleKey: 'rx-constellation',
      force: true
    });
    assert.strictEqual(forced, true);
    assert.strictEqual(els.get('rxConstellationDesc').textContent, 'Fountain recovery 100% complete');
    passed++;
    console.log('✅ Test 3 passed: Canvas description updates & throttling');
  }

  // Test 4: Visually hidden .sr-only utility class & index.html live regions / canvas markup
  {
    const css = fs.readFileSync(path.join(rootDir, 'src', 'styles.css'), 'utf8');
    assert.ok(css.includes('.sr-only {'), 'src/styles.css missing .sr-only utility class');

    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.ok(html.includes('id="a11yLivePolite"'), 'index.html missing #a11yLivePolite');
    assert.ok(html.includes('role="status" aria-live="polite" aria-atomic="true"'), 'index.html polite live region attributes missing');
    assert.ok(html.includes('id="a11yLiveAssertive"'), 'index.html missing #a11yLiveAssertive');
    assert.ok(html.includes('role="alert" aria-live="assertive" aria-atomic="true"'), 'index.html assertive live region attributes missing');
    assert.ok(html.includes('id="txQrCanvas"'), 'index.html missing #txQrCanvas');
    assert.ok(html.includes('role="img"'), 'index.html canvas missing role="img"');
    assert.ok(html.includes('aria-describedby="txQrCanvasDesc"'), 'index.html canvas missing aria-describedby');
    assert.ok(html.includes('id="txQrCanvasDesc" class="sr-only"'), 'index.html missing #txQrCanvasDesc');
    passed++;
    console.log('✅ Test 4 passed: Styles .sr-only & index.html ARIA markup');
  }

  delete global.document;
  console.log(`\n🎉 All ${passed} accessibility verification tests passed!`);
}

runTests().catch((err) => {
  console.error('❌ Accessibility test failed:', err);
  process.exit(1);
});
