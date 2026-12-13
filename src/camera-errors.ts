import type { CameraErrorInfo } from './types.ts';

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

export function mapCameraError(err: unknown): CameraErrorInfo {
  const name = getErrorName(err);

  if (err instanceof CameraUnavailableError || name === 'CameraUnavailableError') {
    return {
      code: 'unavailable',
      title: 'Camera unavailable',
      detail:
        'Live camera scanning requires a secure (HTTPS) connection and a supported browser. You can still decode QR images directly.',
      statusMessage:
        'Camera is unavailable in this browser or connection. Use HTTPS or upload QR snapshots.',
    };
  }

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: 'permission-denied',
      title: 'Camera access blocked',
      detail:
        'Allow camera permission in your browser address bar, or decode QR images directly.',
      statusMessage:
        'Camera permission required. Allow access and retry, or upload QR snapshots.',
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'not-found',
      title: 'No camera detected',
      detail:
        'Connect a camera to this device and retry, or decode QR images directly.',
      statusMessage:
        'No camera was detected on this device. Connect a camera or upload QR snapshots.',
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      code: 'in-use',
      title: 'Camera is busy',
      detail:
        'Close other apps or browser tabs using the camera, then retry or decode QR images directly.',
      statusMessage:
        'Camera is currently in use by another app or tab. Close it and retry, or upload QR snapshots.',
    };
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: 'overconstrained',
      title: 'Camera settings unsupported',
      detail:
        'This camera could not open with the requested video settings. Try another camera or decode QR images directly.',
      statusMessage:
        'Selected camera could not start with the requested video mode. Try another camera or upload QR snapshots.',
    };
  }

  return {
    code: 'unknown',
    title: 'Could not start camera',
    detail:
      'Check that your camera is connected and allowed, then retry or decode QR images directly.',
    statusMessage: 'Could not start the camera. Retry or upload QR snapshots.',
  };
}

export function formatCameraSwitchFallbackMessage(error: CameraErrorInfo): string {
  switch (error.code) {
    case 'permission-denied':
      return 'Could not switch cameras because access was denied. Continuing with the current camera.';
    case 'not-found':
      return 'Selected camera is no longer available. Continuing with the current camera.';
    case 'in-use':
      return 'Selected camera is busy in another app. Continuing with the current camera.';
    case 'overconstrained':
      return 'Selected camera is incompatible with live scanning. Continuing with the current camera.';
    case 'unavailable':
      return 'Camera switching is unavailable in this browser. Continuing with the current camera.';
    default:
      return 'Could not switch to the selected camera. Continuing with the current camera.';
  }
}
