export function setupRovingTablist(
  buttons: HTMLButtonElement[],
  panels: HTMLElement[],
  onActivate: (tab: string) => void,
): void {
  if (buttons.length === 0) return;

  const activate = (tab: string, moveFocus = false) => {
    onActivate(tab);

    let activeButton: HTMLButtonElement | null = null;
    buttons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
      if (isActive) {
        activeButton = btn;
      }
    });

    panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tab}`);
    });

    if (moveFocus && activeButton) {
      (activeButton as HTMLButtonElement).focus();
    }
  };

  buttons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) activate(tab, false);
    });

    btn.addEventListener('keydown', (event: KeyboardEvent) => {
      let targetIndex: number | null = null;

      switch (event.key) {
        case 'ArrowRight':
          targetIndex = (index + 1) % buttons.length;
          break;
        case 'ArrowLeft':
          targetIndex = (index - 1 + buttons.length) % buttons.length;
          break;
        case 'Home':
          targetIndex = 0;
          break;
        case 'End':
          targetIndex = buttons.length - 1;
          break;
        default:
          return;
      }

      event.preventDefault();
      const targetTab = buttons[targetIndex]?.dataset.tab;
      if (targetTab) {
        activate(targetTab, true);
      }
    });
  });
}

export function swapVisibleButtonFocus(
  hideButton: HTMLButtonElement,
  showButton: HTMLButtonElement,
  showDisplay = 'block',
): void {
  const wasFocused = document.activeElement === hideButton;
  hideButton.style.display = 'none';
  showButton.style.display = showDisplay;
  if (wasFocused) {
    showButton.focus();
  }
}

export class StatusAnnouncer {
  private lastThrottledAt = 0;
  private lastCategory: string | null = null;

  constructor(
    private readonly element: HTMLElement,
    private readonly minIntervalMs = 1500,
    private readonly now: () => number = () => Date.now(),
  ) {}

  announceImmediate(message: string): void {
    this.lastThrottledAt = 0;
    this.lastCategory = null;
    this.element.textContent = message;
  }

  announceThrottled(message: string, category?: string): boolean {
    const currentTime = this.now();
    const categoryChanged = category !== undefined && category !== this.lastCategory;
    if (
      !categoryChanged &&
      this.lastThrottledAt !== 0 &&
      currentTime - this.lastThrottledAt < this.minIntervalMs
    ) {
      return false;
    }
    this.lastThrottledAt = currentTime;
    this.lastCategory = category ?? null;
    this.element.textContent = message;
    return true;
  }
}
