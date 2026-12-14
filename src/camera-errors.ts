import { appI18n } from './i18n.ts';
import type { CameraErrorCode, CameraErrorInfo } from './types.ts';

export class CameraUnavailableError extends Error {
  constructor() {
    super('Camera API unavailable');
    this.name = 'CameraUnavailableError';
  }
}

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err && typeof (err as { name?: unknown }).name === 'string') {
    return (err as { name: string }).name;
  }
  return '';
}

export function isOverconstrainedError(err: unknown): boolean {
  const name = getErrorName(err);
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

export function getCameraErrorInfo(code: CameraErrorCode): CameraErrorInfo {
  switch (code) {
    case 'unavailable':
      return {
        code,
        title: appI18n.t('camErrUnavailableTitle'),
        detail: appI18n.t('camErrUnavailableDetail'),
        statusMessage: appI18n.t('camErrUnavailableStatus'),
      };
    case 'permission-denied':
      return {
        code,
        title: appI18n.t('camErrPermissionTitle'),
        detail: appI18n.t('camErrPermissionDetail'),
        statusMessage: appI18n.t('camErrPermissionStatus'),
      };
    case 'not-found':
      return {
        code,
        title: appI18n.t('camErrNotFoundTitle'),
        detail: appI18n.t('camErrNotFoundDetail'),
        statusMessage: appI18n.t('camErrNotFoundStatus'),
      };
    case 'in-use':
      return {
        code,
        title: appI18n.t('camErrInUseTitle'),
        detail: appI18n.t('camErrInUseDetail'),
        statusMessage: appI18n.t('camErrInUseStatus'),
      };
    case 'overconstrained':
      return {
        code,
        title: appI18n.t('camErrOverconstrainedTitle'),
        detail: appI18n.t('camErrOverconstrainedDetail'),
        statusMessage: appI18n.t('camErrOverconstrainedStatus'),
      };
    default:
      return {
        code: 'unknown',
        title: appI18n.t('camErrUnknownTitle'),
        detail: appI18n.t('camErrUnknownDetail'),
        statusMessage: appI18n.t('camErrUnknownStatus'),
      };
  }
}

export function mapCameraError(err: unknown): CameraErrorInfo {
  const name = getErrorName(err);

  if (err instanceof CameraUnavailableError || name === 'CameraUnavailableError') {
    return getCameraErrorInfo('unavailable');
  }

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return getCameraErrorInfo('permission-denied');
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return getCameraErrorInfo('not-found');
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return getCameraErrorInfo('in-use');
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return getCameraErrorInfo('overconstrained');
  }

  return getCameraErrorInfo('unknown');
}

export function formatCameraSwitchFallbackMessage(error: CameraErrorInfo | CameraErrorCode): string {
  const code = typeof error === 'string' ? error : error.code;
  switch (code) {
    case 'permission-denied':
      return appI18n.t('camSwitchFallbackPermission');
    case 'not-found':
      return appI18n.t('camSwitchFallbackNotFound');
    case 'in-use':
      return appI18n.t('camSwitchFallbackInUse');
    case 'overconstrained':
      return appI18n.t('camSwitchFallbackOverconstrained');
    case 'unavailable':
      return appI18n.t('camSwitchFallbackUnavailable');
    default:
      return appI18n.t('camSwitchFallbackUnknown');
  }
}
