/**
 * AirGap Protocol - UI Validation, Toast Notification & i18n Regression Suite
 * Verifies:
 *  1. TX >100 MB pre-validation preserves this.txFiles (empty and pre-loaded 5 MB states)
 *     and allows follow-up 1 KB drops to succeed and clear #txSizeErrorBanner.
 *  2. Zero blocking alert() calls remain in js/app.js (confirm() for log clearing preserved).
 *  3. showToast() caps stacked toasts at 3 and renders via textContent (XSS-safe).
 *  4. RX camera failure displays #rxErrorBanner with snapshot upload shortcut (no alert()).
 *  5. #txFpsWarning in index.html has data-i18n="txHighFpsWarning" with English fallback,
 *     and EN/IT localization switches cleanly.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class MockElement {
  constructor(tagName = 'DIV', id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = '';
    this.style = { display: '' };
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.value = '';
    this.disabled = false;
    this.checked = false;
    this._textContent = '';
    this.clickCount = 0;
    this.classList = {
      _set: new Set(),
      add: (c) => this.classList._set.add(c),
      remove: (c) => this.classList._set.delete(c),
      toggle: (c, force) => {
        if (typeof force === 'boolean') {
          if (force) this.classList._set.add(c);
          else this.classList._set.delete(c);
          return force;
        }
        if (this.classList._set.has(c)) {
          this.classList._set.delete(c);
          return false;
        }
        this.classList._set.add(c);
        return true;
      },
      contains: (c) => this.classList._set.has(c),
    };
  }

  get textContent() {
    return this._textContent;
  }

  set textContent(v) {
    this._textContent = String(v);
  }

  get firstElementChild() {
    return this.children[0] || null;
  }

  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }

  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }

  async dispatch(type, event = {}) {
    const fns = this.listeners[type] || [];
    for (const fn of fns) {
      await fn(event);
    }
  }

  click() {
    this.clickCount += 1;
    return this.dispatch('click', { target: this, preventDefault() {}, stopPropagation() {} });
  }

  querySelector(selector) {
    if (selector === '[data-banner-message]') {
      return this.children.find((c) => c.getAttribute('data-banner-message') !== null) || null;
    }
    return null;
  }
}

function createMockDom() {
  const byId = new Map();
  const register = (id, tag = 'DIV') => {
    const el = new MockElement(tag, id);
    byId.set(id, el);
    return el;
  };

  const body = new MockElement('BODY');
  const documentElement = new MockElement('HTML');

  // Register core elements used by AirgapApp TX & RX paths
  const toastContainer = register('toastContainer', 'DIV');
  toastContainer.setAttribute('aria-live', 'polite');
  body.appendChild(toastContainer);

  const txSizeErrorBanner = register('txSizeErrorBanner', 'DIV');
  const txSizeErrorMsg = new MockElement('SPAN');
  txSizeErrorMsg.setAttribute('data-banner-message', '');
  txSizeErrorBanner.appendChild(txSizeErrorMsg);

  register('txSizeWarningBanner', 'DIV');
  register('txFileInput', 'INPUT');
  register('btnStartTx', 'BUTTON');
  register('btnPauseTx', 'BUTTON');
  register('btnStopTx', 'BUTTON');
  register('txStatusText', 'P');
  register('txFpsSlider', 'INPUT');
  register('txChunkSizeSelect', 'SELECT');
  register('txEccSelect', 'SELECT');
  register('txCompressToggle', 'INPUT');
  register('txStopAt100Toggle', 'INPUT');

  register('rxVideo', 'VIDEO');
  register('rxProcessCanvas', 'CANVAS');
  register('btnStartCam', 'BUTTON');
  register('btnStopCam', 'BUTTON');
  register('btnTorchToggle', 'BUTTON');
  register('btnInvertToggle', 'BUTTON');
  register('rxCameraSelect', 'SELECT');
  register('rxSnapshotInput', 'INPUT');
  register('btnDownloadReconstructed', 'BUTTON');

  const rxErrorBanner = register('rxErrorBanner', 'DIV');
  const rxErrorMsg = new MockElement('SPAN');
  rxErrorMsg.setAttribute('data-banner-message', '');
  rxErrorBanner.appendChild(rxErrorMsg);
  register('rxBtnErrorSnapshot', 'BUTTON');

  const document = {
    body,
    documentElement,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockElement(tag),
    querySelectorAll: (selector) => {
      const results = [];
      for (const el of byId.values()) {
        if (selector === '[data-i18n]' && el.getAttribute('data-i18n')) results.push(el);
      }
      return results;
    },
    addEventListener: () => {},
  };

  return { document, byId, register };
}

function loadAppI18n(dom) {
  const tsSource = fs.readFileSync(path.join(ROOT, 'src', 'i18n.ts'), 'utf8');
  const jsSource = tsSource
    .replace(/^export\s+type\s+[^;]+;\s*$/gm, '')
    .replace(/const DICTIONARY:\s*[^=]+=/, 'const DICTIONARY =')
    .replace(/currentLang:\s*Lang\s*=/, 'currentLang =')
    .replace(/init\(\):\s*void\s*\{/, 'init() {')
    .replace(/setLanguage\(lang:\s*Lang\):\s*void\s*\{/, 'setLanguage(lang) {')
    .replace(/t\(key:\s*string,\s*params:\s*Record<string,\s*string\s*\|\s*number>\s*=\s*\{\}\):\s*string\s*\{/, 't(key, params = {}) {')
    .replace(/applyTranslations\(root:\s*ParentNode\s*=\s*document\):\s*void\s*\{/, 'applyTranslations(root = document) {')
    .replace(/querySelectorAll<HTMLElement>/g, 'querySelectorAll')
    .replace(/export\s+const\s+appI18n\s*=\s*new\s+AppI18n\(\);/, 'const appI18n = new AppI18n();');

  const sandbox = {
    document: dom.document,
    localStorage: { getItem: () => null, setItem: () => {} },
    RegExp,
    Object,
    String,
  };
  vm.createContext(sandbox);
  vm.runInContext(jsSource + '\nthis.__AppI18n = AppI18n; this.__appI18n = appI18n;', sandbox);
  return { AppI18n: sandbox.__AppI18n, appI18n: sandbox.__appI18n };
}

function loadAirgapApp(dom, { onCameraStart } = {}) {
  const { AppI18n } = loadAppI18n(dom);
  const i18nInstance = new AppI18n();
  i18nInstance.currentLang = 'en';

  const logs = [];
  const postedMessages = [];
  let alertCalled = false;

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    TextEncoder,
    Uint8Array,
    Blob,
    URL: { createObjectURL: () => 'blob:mock' },
    navigator: {},
    localStorage: { getItem: () => null, setItem: () => {} },
    document: dom.document,
    window: {
      addEventListener: () => {},
    },
    alert: () => {
      alertCalled = true;
      throw new Error('Unexpected native alert() call!');
    },
    confirm: () => true,
    i18n: i18nInstance,
    Logger: {
      info: (tag, msg) => logs.push({ level: 'INFO', tag, msg }),
      warn: (tag, msg) => logs.push({ level: 'WARN', tag, msg }),
      error: (tag, msg) => logs.push({ level: 'ERROR', tag, msg }),
      success: (tag, msg) => logs.push({ level: 'SUCCESS', tag, msg }),
    },
    AirgapUtilities: {
      formatBytes: (bytes) => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
      },
      createZipBundle: require('../js/utilities.js').AirgapUtilities.createZipBundle,
    },
    QRScanner: class MockQRScanner {
      constructor() {
        this.isScanning = false;
        this.isInverted = false;
        this.currentTrack = null;
      }
      async startCamera() {
        if (onCameraStart) return onCameraStart();
      }
      async toggleTorch() {
        return false;
      }
      setInvertScanning(v) {
        this.isInverted = v;
      }
    },
    FLAGS: { MANIFEST: 1 },
  };

  const appCode = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(appCode + '\nthis.__AirgapApp = AirgapApp;', sandbox);

  const app = new sandbox.__AirgapApp();
  app.txWorker = { postMessage: (msg) => postedMessages.push(msg) };

  return {
    app,
    i18n: i18nInstance,
    logs,
    postedMessages,
    wasAlertCalled: () => alertCalled,
  };
}

function makeFakeFile(name, sizeBytes, type = 'application/octet-stream') {
  return {
    name,
    size: sizeBytes,
    type,
    async arrayBuffer() {
      return new Uint8Array(Math.min(sizeBytes, 1024)).buffer;
    },
  };
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - UI VALIDATION, TOAST & I18N SUITE');
  console.log('====================================================\n');

  let passed = 0;

  // Test 1: Static check — zero alert( calls in js/app.js, confirm( preserved
  {
    const appSource = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const alertMatches = appSource.match(/\balert\s*\(/g) || [];
    assert.strictEqual(alertMatches.length, 0, `Expected 0 alert() calls in js/app.js, found ${alertMatches.length}`);
    assert.ok(/\bconfirm\s*\(\s*i18n\.t\('confirmClearLogs'\)\s*\)/.test(appSource), 'confirm() for log clearing must be preserved');
    console.log('✅ Test 1: Zero alert() calls remain in js/app.js (confirm() preserved)');
    passed++;
  }

  // Test 2: 105 MB drop from empty state preserves this.txFiles, clears input, shows banner + toast, follow-up 1 KB succeeds
  {
    const dom = createMockDom();
    const { app, postedMessages, wasAlertCalled } = loadAirgapApp(dom);

    const fileInput = dom.document.getElementById('txFileInput');
    fileInput.value = 'C:\\fakepath\\huge.bin';

    const oversized = makeFakeFile('huge.bin', 105 * 1024 * 1024);
    await app._loadTxFiles([oversized]);

    assert.strictEqual(app.txFiles.length, 0, 'this.txFiles must remain empty after >100 MB rejection');
    assert.strictEqual(fileInput.value, '', '#txFileInput must be cleared after >100 MB rejection');
    assert.strictEqual(dom.document.getElementById('txSizeErrorBanner').style.display, 'flex', '#txSizeErrorBanner must be visible');
    assert.strictEqual(dom.document.getElementById('toastContainer').children.length, 1, 'Error toast must be emitted');
    assert.strictEqual(postedMessages.length, 0, 'Oversized file must not be sent to txWorker');

    const smallFile = makeFakeFile('small.txt', 1024, 'text/plain');
    await app._loadTxFiles([smallFile]);

    assert.strictEqual(app.txFiles.length, 1, 'Follow-up 1 KB file must load cleanly');
    assert.strictEqual(app.txFiles[0].name, 'small.txt');
    assert.strictEqual(dom.document.getElementById('txSizeErrorBanner').style.display, 'none', '#txSizeErrorBanner must clear on valid drop');
    assert.strictEqual(postedMessages.length, 1, 'Valid 1 KB file must be sent to txWorker');
    assert.strictEqual(wasAlertCalled(), false);
    console.log('✅ Test 2: 105 MB drop preserves empty txFiles and allows follow-up 1 KB drop');
    passed++;
  }

  // Test 3: 105 MB drop when 5 MB file is already loaded keeps 5 MB file intact
  {
    const dom = createMockDom();
    const { app, postedMessages } = loadAirgapApp(dom);

    const valid5Mb = makeFakeFile('existing.bin', 5 * 1024 * 1024);
    await app._loadTxFiles([valid5Mb]);
    assert.strictEqual(app.txFiles.length, 1);
    assert.strictEqual(postedMessages.length, 1);

    const oversized = makeFakeFile('too-big.bin', 105 * 1024 * 1024);
    await app._loadTxFiles([oversized]);

    assert.strictEqual(app.txFiles.length, 1, 'Existing 5 MB file must remain intact');
    assert.strictEqual(app.txFiles[0].name, 'existing.bin');
    assert.strictEqual(dom.document.getElementById('txSizeErrorBanner').style.display, 'flex');
    assert.strictEqual(postedMessages.length, 1, 'Worker must not be re-initialized on rejected drop');

    const followUp = makeFakeFile('extra.txt', 1024, 'text/plain');
    await app._loadTxFiles([followUp]);
    assert.strictEqual(app.txFiles.length, 2, 'Subsequent valid drop must append to intact 5 MB selection');
    assert.strictEqual(dom.document.getElementById('txSizeErrorBanner').style.display, 'none');
    console.log('✅ Test 3: 105 MB drop preserves existing 5 MB selection and clears error on next valid drop');
    passed++;
  }

  // Test 4: Toast stack caps at 3 items and uses textContent safely
  {
    const dom = createMockDom();
    const { app } = loadAirgapApp(dom);
    const container = dom.document.getElementById('toastContainer');

    for (let i = 1; i <= 6; i++) {
      app.showToast(`<script>xss(${i})</script> Toast ${i}`, 'info', { duration: 0 });
    }

    assert.strictEqual(container.children.length, 3, 'Toast container must cap visible toasts at 3');
    const messages = container.children.map((t) => t.children[0].textContent);
    assert.deepStrictEqual(messages, [
      '<script>xss(4)</script> Toast 4',
      '<script>xss(5)</script> Toast 5',
      '<script>xss(6)</script> Toast 6',
    ]);

    // Dismiss button removes toast
    const closeBtn = container.children[0].children[1];
    await closeBtn.click();
    assert.strictEqual(container.children.length, 2, 'Dismiss button must remove toast');
    console.log('✅ Test 4: Toast stack caps at 3 visible items, renders via textContent, and dismisses cleanly');
    passed++;
  }

  // Test 5: Camera failure shows #rxErrorBanner and snapshot shortcut triggers #rxSnapshotInput.click()
  {
    const dom = createMockDom();
    const { app, wasAlertCalled } = loadAirgapApp(dom, {
      onCameraStart: async () => {
        throw new Error('NotAllowedError: Permission denied');
      },
    });

    app._bindReceiverUI();
    const btnStartCam = dom.document.getElementById('btnStartCam');
    const rxErrorBanner = dom.document.getElementById('rxErrorBanner');
    const rxBtnErrorSnapshot = dom.document.getElementById('rxBtnErrorSnapshot');
    const rxSnapshotInput = dom.document.getElementById('rxSnapshotInput');

    await btnStartCam.click();

    assert.strictEqual(wasAlertCalled(), false, 'Camera failure must not call native alert()');
    assert.strictEqual(rxErrorBanner.style.display, 'flex', '#rxErrorBanner must be shown on camera failure');
    assert.ok(
      rxErrorBanner.children[0].textContent.includes('HTTPS'),
      '#rxErrorBanner must display HTTPS and permission guidance',
    );
    assert.strictEqual(dom.document.getElementById('toastContainer').children.length, 1, 'Camera error toast must be shown');

    await rxBtnErrorSnapshot.click();
    assert.strictEqual(rxSnapshotInput.clickCount, 1, 'Snapshot fallback button must open #rxSnapshotInput');
    console.log('✅ Test 5: Camera failure renders #rxErrorBanner with HTTPS guidance and snapshot upload shortcut');
    passed++;
  }

  // Test 6: #txFpsWarning in index.html + EN/IT switching in src/i18n.ts
  {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(
      /id="txFpsWarning"[^>]*data-i18n="txHighFpsWarning"/.test(indexHtml),
      '#txFpsWarning must have data-i18n="txHighFpsWarning" in index.html',
    );
    assert.ok(
      indexHtml.includes('Warning: &gt;25 FPS is not recommended on smartphones with slower cameras.'),
      '#txFpsWarning must have English fallback text in index.html',
    );
    assert.ok(
      /id="toastContainer"[^>]*aria-live="polite"/.test(indexHtml),
      '#toastContainer with aria-live="polite" must exist in index.html',
    );
    assert.ok(
      /id="rxErrorBanner"/.test(indexHtml) && /id="rxBtnErrorSnapshot"/.test(indexHtml),
      '#rxErrorBanner and #rxBtnErrorSnapshot must exist in index.html',
    );

    const dom = createMockDom();
    const fpsEl = dom.register('txFpsWarning', 'P');
    fpsEl.setAttribute('data-i18n', 'txHighFpsWarning');

    const { AppI18n } = loadAppI18n(dom);
    const manager = new AppI18n();
    manager.setLanguage('en');
    assert.strictEqual(
      fpsEl.textContent,
      'Warning: >25 FPS is not recommended on smartphones with slower cameras.',
    );
    assert.ok(manager.t('errorCameraHttpsGuidance').includes('HTTPS'));
    assert.strictEqual(manager.t('btnUseSnapshotFallback'), 'Upload QR Snapshot Instead');

    manager.setLanguage('it');
    assert.strictEqual(
      fpsEl.textContent,
      'Avviso: >25 FPS non è consigliato su smartphone con fotocamere più lente.',
    );
    assert.ok(manager.t('errorCameraHttpsGuidance').includes('HTTPS'));
    assert.strictEqual(manager.t('btnUseSnapshotFallback'), 'Carica Foto QR in Alternativa');

    console.log('✅ Test 6: #txFpsWarning and recovery strings localize cleanly between EN and IT');
    passed++;
  }

  console.log(`\n====================================================`);
  console.log(`📊 UI VALIDATION TEST RESULTS: ${passed} Passed, 0 Failed`);
  console.log(`====================================================`);
}

runTests().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
