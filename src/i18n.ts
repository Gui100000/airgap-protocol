export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    txHighFpsWarning: 'Warning: >25 FPS is not recommended on smartphones with slower cameras.',
    warnOver30Mb: 'Notice: Files over 30 MB may take several minutes to transfer optically. Consider splitting.',
    errorOver100Mb: 'Error: Total file size ({size}) exceeds 100 MB limit. Drop a smaller file to continue.',
    toastUploadSkipped: 'Upload skipped: {size} exceeds the 100 MB limit. Previous selection preserved.',
    errorCameraPermission: 'Camera access was denied or not available. Use snapshot upload or grant camera permissions.',
    errorCameraHttpsGuidance: 'Camera unavailable or permission denied. Ensure this page is served over HTTPS (or localhost) and camera access is allowed, or upload a QR snapshot image instead.',
    btnUseSnapshotFallback: 'Upload QR Snapshot Instead',
    torchNotAvailable: 'Torch/Flash not supported on this device or front camera.',
  },
  it: {
    txHighFpsWarning: 'Avviso: >25 FPS non è consigliato su smartphone con fotocamere più lente.',
    warnOver30Mb: 'Avviso: File superiori a 30 MB possono richiedere diversi minuti. Considera di dividere il file.',
    errorOver100Mb: 'Errore: La dimensione totale ({size}) supera il limite massimo di 100 MB. Seleziona un file più piccolo.',
    toastUploadSkipped: 'Caricamento ignorato: {size} supera il limite di 100 MB. Selezione precedente mantenuta.',
    errorCameraPermission: 'Accesso alla fotocamera negato o non disponibile. Usa il caricamento immagine o concedi l\'autorizzazione.',
    errorCameraHttpsGuidance: 'Fotocamera non disponibile o autorizzazione negata. Verifica di usare HTTPS (o localhost) e consenti l\'accesso alla fotocamera, oppure carica una foto del QR.',
    btnUseSnapshotFallback: 'Carica Foto QR in Alternativa',
    torchNotAvailable: 'Torcia/Flash non disponibile su questo dispositivo o fotocamera frontale.',
  },
};

class AppI18n {
  currentLang: Lang = 'en';

  init(): void {
    try {
      const stored = localStorage.getItem('airgap_lang');
      if (stored === 'en' || stored === 'it') {
        this.currentLang = stored;
      }
    } catch {
      this.currentLang = 'en';
    }
    this.applyTranslations();
  }

  setLanguage(lang: Lang): void {
    this.currentLang = lang;
    try {
      localStorage.setItem('airgap_lang', lang);
    } catch {
      // Ignore storage failures in restricted contexts
    }
    this.applyTranslations();
  }

  t(key: string, params: Record<string, string | number> = {}): string {
    const dict = DICTIONARY[this.currentLang] || DICTIONARY.en;
    let text = dict[key] || DICTIONARY.en[key] || key;
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return text;
  }

  applyTranslations(root: ParentNode = document): void {
    const elements = root.querySelectorAll<HTMLElement>('[data-i18n]');
    elements.forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) {
        el.textContent = this.t(key);
      }
    });
    document.documentElement.lang = this.currentLang;
  }
}

export const appI18n = new AppI18n();
