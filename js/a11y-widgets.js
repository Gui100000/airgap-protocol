/**
 * AirGap Protocol - Shared WAI-ARIA Widget Controllers
 * Provides reusable AriaTablist and syncToggleButton primitives for
 * keyboard-accessible tab navigation and toggle button state synchronization.
 */

(function(global) {
  'use strict';

  class AriaTablist {
    constructor(tablistEl, options = {}) {
      this.tablist = tablistEl || null;
      this.onChange = typeof options.onChange === 'function' ? options.onChange : null;
      this.tabs = this.tablist
        ? Array.from(this.tablist.querySelectorAll('[role="tab"], .tab-btn'))
        : [];

      if (this.tabs.length === 0) return;

      const initialTab =
        this.tabs.find(t => t.getAttribute('aria-selected') === 'true') ||
        this.tabs.find(t => t.classList.contains('active')) ||
        this.tabs[0];

      this._syncState(initialTab);
      this._bindEvents();
    }

    _getTabId(tab) {
      return tab.getAttribute('data-tab') || (tab.id ? tab.id.replace(/^tab-/, '') : '');
    }

    _getPanelForTab(tab) {
      const controlsId = tab.getAttribute('aria-controls');
      if (controlsId && typeof document !== 'undefined') {
        return document.getElementById(controlsId);
      }
      const tabId = this._getTabId(tab);
      if (tabId && typeof document !== 'undefined') {
        return document.getElementById(`panel-${tabId}`);
      }
      return null;
    }

    _syncState(activeTab) {
      this.tabs.forEach(tab => {
        const isSelected = tab === activeTab;
        tab.setAttribute('aria-selected', String(isSelected));
        tab.setAttribute('tabindex', isSelected ? '0' : '-1');
        tab.classList.toggle('active', isSelected);

        const panel = this._getPanelForTab(tab);
        if (panel) {
          panel.classList.toggle('active', isSelected);
          panel.hidden = !isSelected;
        }
      });
    }

    _activateTab(targetTab, moveFocus) {
      this._syncState(targetTab);
      if (moveFocus && typeof targetTab.focus === 'function') {
        targetTab.focus();
      }
      const tabId = this._getTabId(targetTab);
      if (tabId && this.onChange) {
        this.onChange(tabId);
      }
    }

    activate(tabId, moveFocus = false) {
      const target = this.tabs.find(t => this._getTabId(t) === tabId);
      if (target) {
        this._activateTab(target, moveFocus);
      }
    }

    _bindEvents() {
      this.tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => {
          this._activateTab(tab, false);
        });

        tab.addEventListener('keydown', (event) => {
          let nextIndex = null;
          switch (event.key) {
            case 'ArrowRight':
              nextIndex = (index + 1) % this.tabs.length;
              break;
            case 'ArrowLeft':
              nextIndex = (index - 1 + this.tabs.length) % this.tabs.length;
              break;
            case 'Home':
              nextIndex = 0;
              break;
            case 'End':
              nextIndex = this.tabs.length - 1;
              break;
            default:
              return;
          }

          if (typeof event.preventDefault === 'function') {
            event.preventDefault();
          }
          this._activateTab(this.tabs[nextIndex], true);
        });
      });
    }
  }

  function syncToggleButton(button, isPressed, activeClass = 'active') {
    const pressed = Boolean(isPressed);
    if (!button) return pressed;
    button.setAttribute('aria-pressed', String(pressed));
    button.classList.toggle(activeClass, pressed);
    return pressed;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AriaTablist, syncToggleButton };
  }
  if (global) {
    global.AriaTablist = AriaTablist;
    global.syncToggleButton = syncToggleButton;
  }
})(typeof window !== 'undefined' ? window : globalThis);
