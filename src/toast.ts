export type ToastType = 'info' | 'success' | 'warn' | 'error';

export interface ToastOptions {
  duration?: number;
  maxVisible?: number;
}

const DEFAULT_DURATION_MS = 4500;
const DEFAULT_MAX_VISIBLE = 3;

/**
 * Displays a non-blocking, accessible toast notification rendered safely via textContent.
 * Caps visible stacked toasts so notifications never obscure mobile controls.
 */
export function showToast(
  message: string,
  type: ToastType = 'info',
  options: ToastOptions = {},
): HTMLElement {
  const duration = typeof options.duration === 'number' ? options.duration : DEFAULT_DURATION_MS;
  const maxVisible = typeof options.maxVisible === 'number' ? options.maxVisible : DEFAULT_MAX_VISIBLE;

  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    container.setAttribute('aria-atomic', 'false');
    document.body.appendChild(container);
  }

  while (container.children.length >= maxVisible) {
    const oldest = container.firstElementChild;
    if (!oldest) break;
    oldest.remove();
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const textEl = document.createElement('span');
  textEl.className = 'toast-message';
  textEl.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Close notification');
  closeBtn.textContent = '×';

  let timerId: number | null = null;
  const dismiss = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    toast.remove();
  };

  closeBtn.addEventListener('click', dismiss);

  toast.appendChild(textEl);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  if (duration > 0) {
    timerId = window.setTimeout(dismiss, duration);
  }

  return toast;
}
