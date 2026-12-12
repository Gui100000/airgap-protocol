export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    tabTx: 'Transmitter (TX)',
    tabRx: 'Receiver (RX)',
    rxTitle: 'Optical Receiver (RX)',
    rxSubtitle:
      'Scans animated QR frames in a dedicated Web Worker. Join at any point — dropped frames never require restarting.',
    rxBackendLabel: 'QR Decoder Backend',
    rxStartCam: 'START CAMERA SCANNER',
    rxStopCam: 'STOP CAMERA',
    rxTorch: 'TORCH / FLASH',
    rxTorchOn: 'TORCH: ON',
    rxResetBtn: 'RESET / NEW TRANSFER',
    rxNewTransferBtn: 'NEW TRANSFER',
    rxDownloadBtn: 'SAVE RECONSTRUCTED FILE',
    rxUploadSnapshot: 'Upload QR Snapshot / Image',
    rxSnapshotHint: 'Select one or more QR photos to decode without a camera',
    rxCameraAutoStopped: 'Camera auto-stopped at 100%',
    rxTelemetryTitle: 'Reconstruction Telemetry',
    rxTelemetrySubtitle: 'Real-time RaptorQ fountain decoding & SHA-256 verification.',
    rxActiveDecoder: 'Active Decoder:',
    rxProgressHeading: 'Reconstruction Progress',
    rxStatScanRate: 'Scan Rate',
    rxStatUnique: 'Unique Packets',
    rxStatDuplicates: 'Duplicates Ignored',
    rxStatSession: 'Session ID',
    rxConstellationTitle: 'Fountain Block Constellation (GF(2) Matrix)',
    legendSystematic: 'Systematic (Raw)',
    legendFountain: 'Fountain (Repaired)',
    legendMissing: 'Pending / Missing',
    rxCompletionHeader: '100% RECONSTRUCTION COMPLETE! SHA-256 VERIFIED',
    rxStatusWaiting: 'Awaiting AirGap QR frames...',
    rxStatusReset: 'Session cleared. Awaiting AirGap QR frames...',
    rxStatusComplete: 'File reconstructed bit-for-bit and SHA-256 integrity verified!',
    rxSnapshotBatchSummary: 'Scanned {total} images: {decoded} QR decoded, {failed} unreadable',
    rxSnapshotBatchZero: 'Warning: Scanned {total} image(s) — 0 valid AirGap QR codes detected.',
  },
  it: {
    tabTx: 'Trasmettitore (TX)',
    tabRx: 'Ricevitore (RX)',
    rxTitle: 'Ricevitore Ottico (RX)',
    rxSubtitle:
      'Scansiona frame QR animati in un Web Worker dedicato. Unisciti in qualsiasi momento — i frame persi non richiedono riavvio.',
    rxBackendLabel: 'Motore Decodifica QR',
    rxStartCam: 'ATTIVA FOTOCAMERA',
    rxStopCam: 'DISATTIVA FOTOCAMERA',
    rxTorch: 'TORCIA / FLASH',
    rxTorchOn: 'TORCIA: ATTIVA',
    rxResetBtn: 'REIMPOSTA / NUOVO TRASFERIMENTO',
    rxNewTransferBtn: 'NUOVO TRASFERIMENTO',
    rxDownloadBtn: 'SALVA FILE RICOSTRUITO',
    rxUploadSnapshot: 'Carica Frame QR / Immagine',
    rxSnapshotHint: 'Seleziona una o più foto QR da decodificare senza fotocamera',
    rxCameraAutoStopped: 'Fotocamera fermata automaticamente al 100%',
    rxTelemetryTitle: 'Telemetria Ricostruzione',
    rxTelemetrySubtitle: 'Decodifica RaptorQ in tempo reale e verifica SHA-256.',
    rxActiveDecoder: 'Decoder Attivo:',
    rxProgressHeading: 'Progresso Ricostruzione',
    rxStatScanRate: 'Frequenza Scansione',
    rxStatUnique: 'Pacchetti Unici',
    rxStatDuplicates: 'Duplicati Ignorati',
    rxStatSession: 'ID Sessione',
    rxConstellationTitle: 'Costellazione Blocchi Fontana (Matrice GF(2))',
    legendSystematic: 'Sistematico (Grezzo)',
    legendFountain: 'Fontana (Riparato)',
    legendMissing: 'In Attesa / Mancante',
    rxCompletionHeader: 'RICOSTRUZIONE 100% COMPLETATA! SHA-256 VERIFICATO',
    rxStatusWaiting: 'In attesa di frame QR AirGap...',
    rxStatusReset: 'Sessione azzerata. In attesa di frame QR AirGap...',
    rxStatusComplete: 'File ricostruito bit-per-bit e integrità SHA-256 verificata!',
    rxSnapshotBatchSummary: 'Scansionate {total} immagini: {decoded} QR decodificati, {failed} illeggibili',
    rxSnapshotBatchZero: 'Avviso: Scansionate {total} immagini — 0 codici QR AirGap validi rilevati.',
  },
};

class I18nStore {
  private lang: Lang = 'en';
  private listeners = new Set<(lang: Lang) => void>();

  constructor() {
    try {
      const saved = localStorage.getItem('airgap_lang');
      if (saved === 'en' || saved === 'it') {
        this.lang = saved;
      }
    } catch {
      this.lang = 'en';
    }
  }

  getLang(): Lang {
    return this.lang;
  }

  setLang(lang: Lang): void {
    this.lang = lang;
    try {
      localStorage.setItem('airgap_lang', lang);
    } catch {
      // Ignore storage errors in private contexts
    }
    this.applyDomTranslations();
    for (const listener of this.listeners) {
      listener(lang);
    }
  }

  toggle(): Lang {
    const next: Lang = this.lang === 'en' ? 'it' : 'en';
    this.setLang(next);
    return next;
  }

  t(key: string, params: Record<string, string | number> = {}): string {
    let text = DICTIONARY[this.lang][key] ?? DICTIONARY.en[key] ?? key;
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return text;
  }

  applyDomTranslations(root: ParentNode = document): void {
    const els = root.querySelectorAll<HTMLElement>('[data-i18n]');
    for (const el of els) {
      const key = el.dataset.i18n;
      if (key) {
        el.textContent = this.t(key);
      }
    }
    document.documentElement.lang = this.lang;
  }

  subscribe(fn: (lang: Lang) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const i18n = new I18nStore();
