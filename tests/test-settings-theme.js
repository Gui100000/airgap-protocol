/**
 * AirGap Protocol - Settings Persistence & Constellation Accent Verification Suite
 * Verifies localStorage persistence, reload restoration, invalid/restricted
 * storage fallbacks, and constellation canvas theme color resolution.
 */

const assert = require('assert');

const { AirgapApp } = require('../js/app.js');

function createMockElement(id, initial = {}) {
  const listeners = new Map();
  return {
    id,
    value: initial.value !== undefined ? initial.value : '',
    checked: Boolean(initial.checked),
    textContent: initial.textContent !== undefined ? initial.textContent : '',
    attributes: new Map(),
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    },
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type) {
      const fns = listeners.get(type) || [];
      for (const fn of fns) {
        fn({ target: this });
      }
    }
  };
}

function createMockStorage(initial = {}, { throwOnGet = false, throwOnSet = false } = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    getItem(key) {
      if (throwOnGet) throw new Error('SecurityError: storage disabled');
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      if (throwOnSet) throw new Error('SecurityError: storage disabled');
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

function setupMockEnvironment(storageOptions = {}) {
  const elements = new Map([
    ['prefThemeSelect', createMockElement('prefThemeSelect', { value: 'default' })],
    ['prefSoundToggle', createMockElement('prefSoundToggle', { checked: false })],
    ['prefVolumeSlider', createMockElement('prefVolumeSlider', { value: '30' })],
    ['prefVolumeVal', createMockElement('prefVolumeVal', { textContent: '30%' })],
    ['btnClearLogs', createMockElement('btnClearLogs')],
    ['btnExportLogs', createMockElement('btnExportLogs')],
    ['logsFilterSelect', createMockElement('logsFilterSelect', { value: 'ALL' })],
  ]);

  const body = createMockElement('body');

  global.document = {
    body,
    getElementById(id) {
      return elements.get(id) || null;
    }
  };

  global.localStorage = createMockStorage(
    storageOptions.initial || {},
    { throwOnGet: storageOptions.throwOnGet, throwOnSet: storageOptions.throwOnSet }
  );

  return { elements, body, storage: global.localStorage };
}

function testPersistenceAndReloadRestoration() {
  console.log('Test 1: localStorage persistence & reload restoration...');
  const { elements, body, storage } = setupMockEnvironment();

  const app = new AirgapApp();
  app._loadPreferences();
  app._bindSettingsAndLogs();

  // Default state
  assert.strictEqual(app.theme, 'default');
  assert.strictEqual(body.getAttribute('data-theme'), 'default');
  assert.strictEqual(app.audioEnabled, false);
  assert.strictEqual(app.audioVolume, 0.30);
  assert.strictEqual(elements.get('prefThemeSelect').value, 'default');
  assert.strictEqual(elements.get('prefSoundToggle').checked, false);
  assert.strictEqual(elements.get('prefVolumeSlider').value, '30');
  assert.strictEqual(elements.get('prefVolumeVal').textContent, '30%');

  // Mutate theme, sound, volume via DOM events
  const themeSelect = elements.get('prefThemeSelect');
  themeSelect.value = 'matrix';
  themeSelect.dispatch('change');
  assert.strictEqual(body.getAttribute('data-theme'), 'matrix');
  assert.strictEqual(storage.getItem('airgap_theme'), 'matrix');

  const soundToggle = elements.get('prefSoundToggle');
  soundToggle.checked = true;
  soundToggle.dispatch('change');
  assert.strictEqual(app.audioEnabled, true);
  assert.strictEqual(storage.getItem('airgap_sound'), 'true');

  const volumeSlider = elements.get('prefVolumeSlider');
  volumeSlider.value = '75';
  volumeSlider.dispatch('input');
  assert.strictEqual(app.audioVolume, 0.75);
  assert.strictEqual(elements.get('prefVolumeVal').textContent, '75%');
  assert.strictEqual(storage.getItem('airgap_volume'), '75');

  // Simulate full page reload with persisted storage
  const persistedSnapshot = Object.fromEntries(storage._store.entries());
  const reloaded = setupMockEnvironment({ initial: persistedSnapshot });
  const reloadedApp = new AirgapApp();
  reloadedApp._loadPreferences();
  reloadedApp._bindSettingsAndLogs();

  assert.strictEqual(reloadedApp.theme, 'matrix');
  assert.strictEqual(reloaded.body.getAttribute('data-theme'), 'matrix');
  assert.strictEqual(reloaded.elements.get('prefThemeSelect').value, 'matrix');
  assert.strictEqual(reloadedApp.audioEnabled, true);
  assert.strictEqual(reloaded.elements.get('prefSoundToggle').checked, true);
  assert.strictEqual(reloadedApp.audioVolume, 0.75);
  assert.strictEqual(reloaded.elements.get('prefVolumeSlider').value, '75');
  assert.strictEqual(reloaded.elements.get('prefVolumeVal').textContent, '75%');

  // Verify boundary values (0% and 100%) persist & restore properly
  const zeroEnv = setupMockEnvironment({
    initial: { airgap_theme: 'crimson', airgap_sound: 'false', airgap_volume: '0' }
  });
  const zeroApp = new AirgapApp();
  zeroApp._loadPreferences();
  zeroApp._bindSettingsAndLogs();
  assert.strictEqual(zeroApp.theme, 'crimson');
  assert.strictEqual(zeroApp.audioEnabled, false);
  assert.strictEqual(zeroApp.audioVolume, 0);
  assert.strictEqual(zeroEnv.elements.get('prefVolumeSlider').value, '0');
  assert.strictEqual(zeroEnv.elements.get('prefVolumeVal').textContent, '0%');

  console.log('✅ Test 1 passed');
}

function testInvalidValueFallbacksAndRestrictedStorage() {
  console.log('Test 2: Invalid value fallback & restricted localStorage handling...');

  const invalidCases = [
    { airgap_theme: 'unknown-theme', airgap_sound: 'yes', airgap_volume: '-10' },
    { airgap_theme: 'neon-blue', airgap_sound: '1', airgap_volume: '150' },
    { airgap_theme: '', airgap_sound: '', airgap_volume: 'NaN' },
    { airgap_theme: 'MATRIX', airgap_sound: 'TRUE', airgap_volume: '   ' },
  ];

  for (const invalid of invalidCases) {
    const { elements, body } = setupMockEnvironment({ initial: invalid });
    const app = new AirgapApp();
    app._loadPreferences();
    app._bindSettingsAndLogs();

    assert.strictEqual(app.theme, 'default', `Expected default theme for ${JSON.stringify(invalid)}`);
    assert.strictEqual(body.getAttribute('data-theme'), 'default');
    assert.strictEqual(elements.get('prefThemeSelect').value, 'default');
    assert.strictEqual(app.audioEnabled, false);
    assert.strictEqual(elements.get('prefSoundToggle').checked, false);
    assert.strictEqual(app.audioVolume, 0.30);
    assert.strictEqual(elements.get('prefVolumeSlider').value, '30');
    assert.strictEqual(elements.get('prefVolumeVal').textContent, '30%');
  }

  // Restricted browser mode: localStorage throws on getItem & setItem
  const restricted = setupMockEnvironment({ throwOnGet: true, throwOnSet: true });
  const restrictedApp = new AirgapApp();
  assert.doesNotThrow(() => {
    restrictedApp._loadPreferences();
    restrictedApp._bindSettingsAndLogs();
  });
  assert.strictEqual(restrictedApp.theme, 'default');
  assert.strictEqual(restrictedApp.audioEnabled, false);
  assert.strictEqual(restrictedApp.audioVolume, 0.30);

  assert.doesNotThrow(() => {
    restricted.elements.get('prefThemeSelect').value = 'amber';
    restricted.elements.get('prefThemeSelect').dispatch('change');
    restricted.elements.get('prefSoundToggle').checked = true;
    restricted.elements.get('prefSoundToggle').dispatch('change');
    restricted.elements.get('prefVolumeSlider').value = '80';
    restricted.elements.get('prefVolumeSlider').dispatch('input');
  });
  assert.strictEqual(restricted.body.getAttribute('data-theme'), 'amber');
  assert.strictEqual(restrictedApp.audioEnabled, true);
  assert.strictEqual(restrictedApp.audioVolume, 0.80);

  console.log('✅ Test 2 passed');
}

function testConstellationCanvasAccentColor() {
  console.log('Test 3: Constellation canvas reads computed --neon-cyan...');
  const { elements } = setupMockEnvironment();
  const recordedFills = [];

  const mockCanvas = {
    clientWidth: 100,
    clientHeight: 100,
    width: 0,
    height: 0,
    getContext() {
      return {
        _fillStyle: '',
        set fillStyle(val) {
          this._fillStyle = val;
        },
        get fillStyle() {
          return this._fillStyle;
        },
        clearRect() {},
        fillRect() {
          recordedFills.push(this._fillStyle);
        }
      };
    }
  };
  elements.set('rxConstellationCanvas', mockCanvas);

  const themeColors = {
    default: '#00f0ff',
    matrix: '#39ff14',
    amber: '#ffb703',
    crimson: '#ff007f'
  };

  const app = new AirgapApp();
  app.rxBlockMap = new Uint8Array([0, 1, 2]);

  for (const [theme, expectedHex] of Object.entries(themeColors)) {
    recordedFills.length = 0;
    global.getComputedStyle = () => ({
      getPropertyValue(prop) {
        return prop === '--neon-cyan' ? ` ${expectedHex} ` : '';
      }
    });
    app.theme = theme;
    app._renderConstellation(true);
    assert.strictEqual(
      recordedFills[2],
      expectedHex,
      `Expected fountain block color ${expectedHex} for theme ${theme}, got ${recordedFills[2]}`
    );
  }

  delete global.getComputedStyle;
  console.log('✅ Test 3 passed');
}

testPersistenceAndReloadRestoration();
testInvalidValueFallbacksAndRestrictedStorage();
testConstellationCanvasAccentColor();
console.log('🎉 All settings persistence & constellation accent tests passed!');
