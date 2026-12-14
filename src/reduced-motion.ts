import { appI18n } from './i18n.ts';

export const REDUCED_MOTION_STORAGE_KEY = 'airgap_reduced_motion';

export interface ReducedMotionController {
  isReduced: () => boolean;
  setReduced: (reduced: boolean, persist?: boolean) => void;
  toggle: () => boolean;
}

function readStoredPreference(): boolean | null {
  try {
    const raw = window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Restricted storage contexts fall back safely to OS preference / in-memory state.
  }
  return null;
}

function writeStoredPreference(reduced: boolean): void {
  try {
    window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, String(reduced));
  } catch {
    // Ignore storage quota or security errors; in-memory state still applies.
  }
}

function getSystemPrefersReducedMotion(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)');
}

export function setupReducedMotion(): ReducedMotionController {
  const toggleBtn = document.getElementById('motionToggleBtn') as HTMLButtonElement | null;
  const mediaQuery = getSystemPrefersReducedMotion();

  let hasExplicitOverride = false;
  const stored = readStoredPreference();
  let reduced = false;

  if (stored !== null) {
    hasExplicitOverride = true;
    reduced = stored;
  } else if (mediaQuery) {
    reduced = mediaQuery.matches;
  }

  const applyState = (nextReduced: boolean): void => {
    reduced = nextReduced;
    document.body.dataset.reducedMotion = String(reduced);

    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', String(reduced));
      toggleBtn.textContent = reduced ? appI18n.t('motionOff') : appI18n.t('motionOn');
      toggleBtn.classList.toggle('is-reduced', reduced);
      const label = reduced ? appI18n.t('motionTitleResume') : appI18n.t('motionTitlePause');
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.title = label;
    }
  };

  const setReduced = (nextReduced: boolean, persist = true): void => {
    if (persist) {
      hasExplicitOverride = true;
      writeStoredPreference(nextReduced);
    }
    applyState(nextReduced);
  };

  const toggle = (): boolean => {
    const next = !reduced;
    setReduced(next, true);
    return next;
  };

  applyState(reduced);

  toggleBtn?.addEventListener('click', () => {
    toggle();
  });

  if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', (event: MediaQueryListEvent) => {
      if (!hasExplicitOverride) {
        applyState(event.matches);
      }
    });
  }

  window.addEventListener('airgap:langchange', () => {
    applyState(reduced);
  });

  return {
    isReduced: () => reduced,
    setReduced,
    toggle,
  };
}
