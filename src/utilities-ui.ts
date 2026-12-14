import { appI18n as i18n } from './i18n.ts';
import { logger } from './logger.ts';
import { AirgapUtilities, MaxPartsExceededError } from './utilities.ts';

export type SendToTxHandler = (file: File) => Promise<void>;

export class UtilitiesController {
  private onSendToTx: SendToTxHandler;
  private activeObjectUrls: string[] = [];

  constructor(onSendToTx: SendToTxHandler) {
    this.onSendToTx = onSendToTx;
    this.bindSplitter();
    this.bindMerger();
    this.bindImageOptimizer();
  }

  private trackUrl(url: string): string {
    this.activeObjectUrls.push(url);
    return url;
  }

  private createSendToTxButton(blob: Blob, filename: string, mimeType?: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-send-tx';
    btn.setAttribute('data-i18n', 'btnSendToTx');
    btn.textContent = i18n.t('btnSendToTx');
    btn.addEventListener('click', () => {
      const file = new File([blob], filename, {
        type: mimeType || blob.type || 'application/octet-stream',
      });
      void this.onSendToTx(file);
    });
    return btn;
  }

  private bindSplitter(): void {
    const fileInput = document.getElementById('splitFileInput') as HTMLInputElement | null;
    const fileNameLabel = document.getElementById('splitFileName');
    const modeSelect = document.getElementById('splitModeSelect') as HTMLSelectElement | null;
    const sizeGroup = document.getElementById('splitBySizeGroup');
    const countGroup = document.getElementById('splitByCountGroup');
    const sizeInput = document.getElementById('splitSizeInput') as HTMLInputElement | null;
    const unitSelect = document.getElementById('splitUnitSelect') as HTMLSelectElement | null;
    const countInput = document.getElementById('splitCountInput') as HTMLInputElement | null;
    const btnSplit = document.getElementById('btnRunSplit') as HTMLButtonElement | null;
    const resultsArea = document.getElementById('splitResultsArea');
    const errorBanner = document.getElementById('splitErrorText');

    if (!fileInput || !btnSplit || !resultsArea) return;

    const showError = (msg: string | null) => {
      if (!errorBanner) return;
      errorBanner.textContent = msg ?? '';
      errorBanner.style.display = msg ? 'block' : 'none';
    };

    if (modeSelect && sizeGroup && countGroup) {
      modeSelect.addEventListener('change', () => {
        const isCount = modeSelect.value === 'count';
        sizeGroup.style.display = isCount ? 'none' : 'grid';
        countGroup.style.display = isCount ? 'block' : 'none';
      });
    }

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      showError(null);
      if (fileNameLabel) {
        fileNameLabel.textContent = file
          ? `${file.name} (${AirgapUtilities.formatBytes(file.size)})`
          : i18n.t('noFileSelected');
      }
    });

    btnSplit.addEventListener('click', async () => {
      showError(null);
      const file = fileInput.files?.[0];
      if (!file) {
        showError(i18n.t('noFileSelected'));
        return;
      }

      try {
        const mode = modeSelect?.value ?? 'size';
        const res =
          mode === 'count'
            ? await AirgapUtilities.splitFileByCount(file, Number(countInput?.value ?? 4))
            : await AirgapUtilities.splitFile(
                file,
                Number(sizeInput?.value ?? 100),
                (unitSelect?.value as 'KB' | 'MB') ?? 'KB',
              );

        const zipBlob = await AirgapUtilities.createZipBundle(res.parts);
        const zipUrl = this.trackUrl(URL.createObjectURL(zipBlob));
        const zipName = `${file.name}_split_${res.totalParts}_parts.zip`;

        resultsArea.replaceChildren();

        const summary = document.createElement('div');
        summary.className = 'utility-result-summary';
        summary.textContent = `${res.totalParts} parts (${AirgapUtilities.formatBytes(zipBlob.size)} ZIP)`;
        resultsArea.appendChild(summary);

        // ZIP row: Download + Send to TX
        const zipRow = document.createElement('div');
        zipRow.className = 'utility-result-row';

        const zipLink = document.createElement('a');
        zipLink.href = zipUrl;
        zipLink.download = zipName;
        zipLink.className = 'btn-primary utility-download-link';
        zipLink.setAttribute('data-i18n', 'downloadAllPartsZip');
        zipLink.textContent = i18n.t('downloadAllPartsZip');

        const zipSendBtn = this.createSendToTxButton(zipBlob, zipName, 'application/zip');
        zipRow.appendChild(zipLink);
        zipRow.appendChild(zipSendBtn);
        resultsArea.appendChild(zipRow);

        const partsHeading = document.createElement('div');
        partsHeading.className = 'utility-subhead';
        partsHeading.setAttribute('data-i18n', 'downloadSingleParts');
        partsHeading.textContent = i18n.t('downloadSingleParts');
        resultsArea.appendChild(partsHeading);

        // Individual parts: each with Download + Send to TX
        res.parts.forEach((p) => {
          const row = document.createElement('div');
          row.className = 'utility-result-row';

          const link = document.createElement('a');
          link.href = this.trackUrl(URL.createObjectURL(p.blob));
          link.download = p.name;
          link.className = 'btn-secondary utility-download-link';
          link.textContent = `${p.name} (${AirgapUtilities.formatBytes(p.size)})`;

          const sendBtn = this.createSendToTxButton(p.blob, p.name, 'application/octet-stream');

          row.appendChild(link);
          row.appendChild(sendBtn);
          resultsArea.appendChild(row);
        });

        logger.success('TOOLS', `Split "${file.name}" into ${res.totalParts} part(s).`);
      } catch (err) {
        if (err instanceof MaxPartsExceededError) {
          showError(i18n.t('errorSplitMaxParts', { count: err.partCount }));
          logger.error('TOOLS', `Split exceeded 100 parts (${err.partCount}).`);
        } else if (err instanceof Error && err.message === 'INVALID_PARTS_COUNT') {
          showError(i18n.t('errorSplitCountRange'));
        } else {
          showError(i18n.t('errorSplitRange'));
        }
      }
    });
  }

  private bindMerger(): void {
    const partsInput = document.getElementById('mergePartsInput') as HTMLInputElement | null;
    const filesLabel = document.getElementById('mergeFilesName');
    const btnMerge = document.getElementById('btnRunMerge') as HTMLButtonElement | null;
    const resultsArea = document.getElementById('mergeResultsArea');
    const errorBanner = document.getElementById('mergeErrorText');

    if (!partsInput || !btnMerge || !resultsArea) return;

    const showError = (msg: string | null) => {
      if (!errorBanner) return;
      errorBanner.textContent = msg ?? '';
      errorBanner.style.display = msg ? 'block' : 'none';
    };

    partsInput.addEventListener('change', () => {
      const count = partsInput.files?.length ?? 0;
      showError(null);
      if (filesLabel) {
        filesLabel.textContent = count > 0 ? `${count} part(s)` : i18n.t('noFileSelected');
      }
    });

    btnMerge.addEventListener('click', async () => {
      showError(null);
      const files = partsInput.files ? Array.from(partsInput.files) : [];
      if (files.length === 0) {
        showError(i18n.t('noFileSelected'));
        return;
      }

      try {
        const merged = await AirgapUtilities.mergeParts(files);
        const url = this.trackUrl(URL.createObjectURL(merged.blob));

        resultsArea.replaceChildren();

        const row = document.createElement('div');
        row.className = 'utility-result-row';

        const saveLink = document.createElement('a');
        saveLink.href = url;
        saveLink.download = merged.name;
        saveLink.className = 'btn-primary utility-download-link';
        saveLink.textContent = `${i18n.t('saveAssembledFile')}: ${merged.name} (${AirgapUtilities.formatBytes(merged.size)})`;

        const sendBtn = this.createSendToTxButton(
          merged.blob,
          merged.name,
          'application/octet-stream',
        );

        row.appendChild(saveLink);
        row.appendChild(sendBtn);
        resultsArea.appendChild(row);

        if (merged.hasUnnumberedFiles) {
          const warn = document.createElement('div');
          warn.className = 'utility-warn-box';
          warn.setAttribute('data-i18n', 'errorMergerNoParts');
          warn.textContent = i18n.t('errorMergerNoParts');
          resultsArea.appendChild(warn);
        }

        logger.success('TOOLS', `Merged ${files.length} parts into "${merged.name}".`);
      } catch (err) {
        if (err instanceof Error && err.message === 'MAX_100_PARTS') {
          showError(i18n.t('errorMergerMax100'));
        } else {
          showError(err instanceof Error ? err.message : String(err));
        }
      }
    });
  }

  private bindImageOptimizer(): void {
    const imgInput = document.getElementById('optImageInput') as HTMLInputElement | null;
    const imgNameLabel = document.getElementById('optImageName');
    const qualityInput = document.getElementById('optQualityInput') as HTMLInputElement | null;
    const formatSelect = document.getElementById('optFormatSelect') as HTMLSelectElement | null;
    const btnOpt = document.getElementById('btnRunOptImage') as HTMLButtonElement | null;
    const resultsArea = document.getElementById('optResultsArea');
    const errorBanner = document.getElementById('optErrorText');

    if (!imgInput || !btnOpt || !resultsArea) return;

    const showError = (msg: string | null) => {
      if (!errorBanner) return;
      errorBanner.textContent = msg ?? '';
      errorBanner.style.display = msg ? 'block' : 'none';
    };

    imgInput.addEventListener('change', () => {
      const file = imgInput.files?.[0];
      showError(null);
      if (imgNameLabel) {
        imgNameLabel.textContent = file
          ? `${file.name} (${AirgapUtilities.formatBytes(file.size)})`
          : i18n.t('noFileSelected');
      }
    });

    btnOpt.addEventListener('click', async () => {
      showError(null);
      const file = imgInput.files?.[0];
      if (!file) {
        showError(i18n.t('noFileSelected'));
        return;
      }

      const quality = parseInt(qualityInput?.value ?? '80', 10);
      if (Number.isNaN(quality) || quality < 10 || quality > 100) {
        showError(i18n.t('errorQualityRange'));
        return;
      }

      const format = formatSelect?.value ?? 'image/webp';

      try {
        const res = await AirgapUtilities.optimizeImage(file, quality, format);
        const url = this.trackUrl(URL.createObjectURL(res.blob));

        resultsArea.replaceChildren();

        const meta = document.createElement('div');
        meta.className = 'meta-card';
        meta.style.display = 'block';

        const origRow = document.createElement('div');
        origRow.className = 'meta-row';
        const origLabel = document.createElement('span');
        origLabel.className = 'meta-label';
        origLabel.setAttribute('data-i18n', 'optOriginal');
        origLabel.textContent = i18n.t('optOriginal');
        const origVal = document.createElement('span');
        origVal.className = 'meta-val';
        origVal.textContent = AirgapUtilities.formatBytes(res.originalSize);
        origRow.appendChild(origLabel);
        origRow.appendChild(origVal);

        const optRow = document.createElement('div');
        optRow.className = 'meta-row';
        const optLabel = document.createElement('span');
        optLabel.className = 'meta-label';
        optLabel.setAttribute('data-i18n', 'optOptimized');
        optLabel.textContent = i18n.t('optOptimized');
        const optVal = document.createElement('span');
        optVal.className = 'meta-val';
        const pct = res.isReduced ? `(-${res.percentChange}%)` : `(+${res.percentChange}%)`;
        optVal.textContent = `${AirgapUtilities.formatBytes(res.optimizedSize)} ${pct}`;
        optVal.style.color = res.isReduced ? 'var(--neon-green)' : 'var(--neon-amber)';
        optRow.appendChild(optLabel);
        optRow.appendChild(optVal);

        meta.appendChild(origRow);
        meta.appendChild(optRow);
        resultsArea.appendChild(meta);

        // Download + Send to TX row
        const actionRow = document.createElement('div');
        actionRow.className = 'utility-result-row';

        const optLink = document.createElement('a');
        optLink.href = url;
        optLink.download = res.name;
        optLink.className = 'btn-primary utility-download-link';
        optLink.textContent = `${i18n.t('saveOptimizedImage')}: ${res.name}`;

        const sendBtn = this.createSendToTxButton(res.blob, res.name, res.blob.type || format);

        actionRow.appendChild(optLink);
        actionRow.appendChild(sendBtn);
        resultsArea.appendChild(actionRow);

        logger.success(
          'TOOLS',
          `Optimized image "${res.name}" (${AirgapUtilities.formatBytes(res.optimizedSize)} ${pct}).`,
        );
      } catch (err) {
        showError(err instanceof Error ? err.message : i18n.t('errorQualityRange'));
        logger.error('TOOLS', `Image optimization failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
}
