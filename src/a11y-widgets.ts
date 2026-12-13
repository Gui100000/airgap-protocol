/**
 * AirGap Protocol — Reusable WAI-ARIA Widget Controllers
 * Implements WCAG 2.2 Level A/AA keyboard and state management for
 * tablist navigation (roving tabindex, arrow/Home/End keys) and toggle buttons.
 */

export interface AriaTablistOptions {
  /** Callback invoked whenever a tab is activated via click or keyboard. */
  onChange?: (tabId: string) => void;
}

export class AriaTablist {
  private readonly tablist: HTMLElement | null;
  private readonly tabs: HTMLButtonElement[];
  private readonly onChange?: (tabId: string) => void;

  constructor(tablistEl: HTMLElement | null, options: AriaTablistOptions = {}) {
    this.tablist = tablistEl;
    this.onChange = options.onChange;
    this.tabs = this.tablist
      ? Array.from(this.tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      : [];

    if (this.tabs.length === 0) return;

    const initialTab =
      this.tabs.find((t) => t.getAttribute('aria-selected') === 'true') ||
      this.tabs.find((t) => t.classList.contains('active')) ||
      this.tabs[0];

    this.syncState(initialTab);
    this.bindEvents();
  }

  private getTabId(tab: HTMLButtonElement): string {
    return tab.dataset.tab || tab.id.replace(/^tab-/, '');
  }

  private getPanelForTab(tab: HTMLButtonElement): HTMLElement | null {
    const controlsId = tab.getAttribute('aria-controls');
    if (controlsId) {
      return document.getElementById(controlsId);
    }
    const tabId = this.getTabId(tab);
    return tabId ? document.getElementById(`panel-${tabId}`) : null;
  }

  private syncState(activeTab: HTMLButtonElement): void {
    for (const tab of this.tabs) {
      const isSelected = tab === activeTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.setAttribute('tabindex', isSelected ? '0' : '-1');
      tab.classList.toggle('active', isSelected);

      const panel = this.getPanelForTab(tab);
      if (panel) {
        panel.classList.toggle('active', isSelected);
        panel.hidden = !isSelected;
      }
    }
  }

  private activateTab(targetTab: HTMLButtonElement, moveFocus: boolean): void {
    this.syncState(targetTab);
    if (moveFocus) {
      targetTab.focus();
    }
    const tabId = this.getTabId(targetTab);
    if (tabId && this.onChange) {
      this.onChange(tabId);
    }
  }

  public activate(tabId: string, moveFocus = false): void {
    const target = this.tabs.find((t) => this.getTabId(t) === tabId);
    if (target) {
      this.activateTab(target, moveFocus);
    }
  }

  private bindEvents(): void {
    this.tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        this.activateTab(tab, false);
      });

      tab.addEventListener('keydown', (event: KeyboardEvent) => {
        let nextIndex: number | null = null;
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

        event.preventDefault();
        this.activateTab(this.tabs[nextIndex], true);
      });
    });
  }
}

/**
 * Atomically synchronizes a toggle button's `aria-pressed` attribute and active CSS class.
 */
export function syncToggleButton(
  button: HTMLElement | null,
  isPressed: boolean,
  activeClass = 'active',
): boolean {
  const pressed = Boolean(isPressed);
  if (!button) return pressed;
  button.setAttribute('aria-pressed', String(pressed));
  button.classList.toggle(activeClass, pressed);
  return pressed;
}
