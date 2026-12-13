/**
 * Standalone Node test suite for js/a11y-widgets.js and QRScanner torch reset.
 * Zero external dependencies.
 */

const assert = require('assert');
const { AriaTablist, syncToggleButton } = require('../js/a11y-widgets.js');

function createMockElement(id, attrs = {}) {
  const classes = new Set();
  const attributes = { ...attrs };
  const listeners = new Map();
  let focused = false;

  return {
    id,
    hidden: false,
    get focused() { return focused; },
    focus() { focused = true; },
    resetFocus() { focused = false; },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null; },
    setAttribute(name, val) { attributes[name] = String(val); },
    classList: {
      add(cls) { classes.add(cls); },
      remove(cls) { classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
      toggle(cls, force) {
        if (force === undefined) {
          if (classes.has(cls)) { classes.delete(cls); return false; }
          classes.add(cls); return true;
        }
        if (force) { classes.add(cls); return true; }
        classes.delete(cls); return false;
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, eventObj = {}) {
      const fns = listeners.get(type) || [];
      fns.forEach(fn => fn(eventObj));
    }
  };
}

// Setup mock document
const panels = {
  'panel-tx': createMockElement('panel-tx'),
  'panel-rx': createMockElement('panel-rx'),
  'panel-tools': createMockElement('panel-tools')
};

global.document = {
  getElementById(id) {
    return panels[id] || null;
  }
};

const tabs = [
  createMockElement('tab-tx', { role: 'tab', 'aria-selected': 'true', 'aria-controls': 'panel-tx', 'data-tab': 'tx' }),
  createMockElement('tab-rx', { role: 'tab', 'aria-selected': 'false', 'aria-controls': 'panel-rx', 'data-tab': 'rx' }),
  createMockElement('tab-tools', { role: 'tab', 'aria-selected': 'false', 'aria-controls': 'panel-tools', 'data-tab': 'tools' })
];

const tablistEl = {
  querySelectorAll() { return tabs; }
};

const changes = [];
const controller = new AriaTablist(tablistEl, {
  onChange: (tabId) => changes.push(tabId)
});

// 1. Initial sync state
assert.strictEqual(tabs[0].getAttribute('aria-selected'), 'true');
assert.strictEqual(tabs[0].getAttribute('tabindex'), '0');
assert.strictEqual(tabs[0].classList.contains('active'), true);
assert.strictEqual(panels['panel-tx'].hidden, false);
assert.strictEqual(panels['panel-tx'].classList.contains('active'), true);

assert.strictEqual(tabs[1].getAttribute('aria-selected'), 'false');
assert.strictEqual(tabs[1].getAttribute('tabindex'), '-1');
assert.strictEqual(panels['panel-rx'].hidden, true);
assert.strictEqual(panels['panel-rx'].classList.contains('active'), false);
assert.deepStrictEqual(changes, []);

// 2. ArrowRight from index 0 -> index 1
let prevented = false;
tabs[0].dispatchEvent('keydown', { key: 'ArrowRight', preventDefault() { prevented = true; } });
assert.strictEqual(prevented, true);
assert.strictEqual(tabs[1].getAttribute('aria-selected'), 'true');
assert.strictEqual(tabs[1].getAttribute('tabindex'), '0');
assert.strictEqual(tabs[1].focused, true);
assert.strictEqual(panels['panel-rx'].hidden, false);
assert.strictEqual(panels['panel-tx'].hidden, true);
assert.deepStrictEqual(changes, ['rx']);

// 3. End -> index 2
tabs[1].dispatchEvent('keydown', { key: 'End', preventDefault() {} });
assert.strictEqual(tabs[2].getAttribute('aria-selected'), 'true');
assert.strictEqual(panels['panel-tools'].hidden, false);
assert.deepStrictEqual(changes, ['rx', 'tools']);

// 4. ArrowRight wraparound from last -> first
tabs[2].dispatchEvent('keydown', { key: 'ArrowRight', preventDefault() {} });
assert.strictEqual(tabs[0].getAttribute('aria-selected'), 'true');
assert.strictEqual(panels['panel-tx'].hidden, false);
assert.deepStrictEqual(changes, ['rx', 'tools', 'tx']);

// 5. ArrowLeft wraparound from first -> last
tabs[0].dispatchEvent('keydown', { key: 'ArrowLeft', preventDefault() {} });
assert.strictEqual(tabs[2].getAttribute('aria-selected'), 'true');
assert.strictEqual(panels['panel-tools'].hidden, false);
assert.deepStrictEqual(changes, ['rx', 'tools', 'tx', 'tools']);

// 6. Home -> first
tabs[2].dispatchEvent('keydown', { key: 'Home', preventDefault() {} });
assert.strictEqual(tabs[0].getAttribute('aria-selected'), 'true');
assert.deepStrictEqual(changes, ['rx', 'tools', 'tx', 'tools', 'tx']);

// 7. Click activation
tabs[1].resetFocus();
tabs[1].dispatchEvent('click');
assert.strictEqual(tabs[1].getAttribute('aria-selected'), 'true');
assert.strictEqual(tabs[1].focused, false);
assert.deepStrictEqual(changes, ['rx', 'tools', 'tx', 'tools', 'tx', 'rx']);

// 8. Programmatic activate
controller.activate('tools', true);
assert.strictEqual(tabs[2].getAttribute('aria-selected'), 'true');
assert.strictEqual(tabs[2].focused, true);

// 9. syncToggleButton
const toggleBtn = createMockElement('btnTorchToggle', { 'aria-pressed': 'false' });
assert.strictEqual(syncToggleButton(toggleBtn, true), true);
assert.strictEqual(toggleBtn.getAttribute('aria-pressed'), 'true');
assert.strictEqual(toggleBtn.classList.contains('active'), true);

assert.strictEqual(syncToggleButton(toggleBtn, false), false);
assert.strictEqual(toggleBtn.getAttribute('aria-pressed'), 'false');
assert.strictEqual(toggleBtn.classList.contains('active'), false);

// 10. Custom activeClass and null button safety
assert.strictEqual(syncToggleButton(toggleBtn, true, 'active-toggle'), true);
assert.strictEqual(toggleBtn.getAttribute('aria-pressed'), 'true');
assert.strictEqual(toggleBtn.classList.contains('active-toggle'), true);
assert.strictEqual(syncToggleButton(null, true), true);

console.log('✅ All AriaTablist and syncToggleButton unit tests passed!');
