const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HTTP_PORT = process.env.PORT !== undefined
  ? Number(process.env.PORT)
  : (process.env.HTTP_PORT !== undefined ? Number(process.env.HTTP_PORT) : 8080);
const HTTPS_PORT = process.env.HTTPS_PORT !== undefined
  ? Number(process.env.HTTPS_PORT)
  : 8443;
const HOST = process.env.HOST || (process.env.ALLOW_LAN === '1' ? '0.0.0.0' : '127.0.0.1');
const DIST_DIR = path.resolve(__dirname, 'dist');
const PUBLIC_DIR = fs.existsSync(path.join(DIST_DIR, 'index.html'))
  ? DIST_DIR
  : path.resolve(__dirname);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'"
].join('; ') + ';';

const SECURITY_HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};

const BLOCKED_EXTENSIONS = new Set(['.pfx', '.key', '.pem', '.crt']);

const ALLOWED_ROOT_FILES = new Set([
  'index.html',
  'manifest.json',
  'manifest.webmanifest',
  'sw.js',
  'robots.txt',
  'sitemap.xml',
  'registerSW.js'
]);

const ALLOWED_PUBLIC_DIRS = new Set([
  'assets',
  'css',
  'js'
]);

const WORKBOX_BUNDLE_RE = /^workbox-[a-zA-Z0-9_-]+\.js$/;

function isPathInsideDir(targetPath, baseDir) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isWithinDir(targetPath, baseDir) {
  const rel = path.relative(baseDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function getConfiguredTlsPaths(env = process.env) {
  const paths = new Set();
  for (const key of [
    'TLS_PFX_PATH',
    'TLS_KEY_PATH',
    'TLS_CERT_PATH',
    'AIRGAP_TLS_PFX',
    'AIRGAP_TLS_KEY',
    'AIRGAP_TLS_CERT'
  ]) {
    const value = env[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      const resolved = path.resolve(value.trim());
      paths.add(resolved);
      try {
        paths.add(fs.realpathSync(resolved));
      } catch {
        // Ignore non-existent paths; resolved path is still tracked
      }
    }
  }
  return paths;
}

function isBlockedFile(filePath, publicDir = PUBLIC_DIR, env = process.env) {
  const resolvedPublicDir = path.resolve(publicDir);
  const resolvedFilePath = path.resolve(filePath);

  // Strictly enforce that requested path is within PUBLIC_DIR boundary
  if (!isPathInsideDir(resolvedFilePath, resolvedPublicDir)) {
    return true;
  }

  // Block dotfiles / dot-directories anywhere in the relative path
  const relPath = path.relative(resolvedPublicDir, resolvedFilePath);
  const segments = relPath.split(/[\\/]+/).filter(Boolean);
  if (segments.some(segment => segment.startsWith('.'))) {
    return true;
  }

  // Block certificate and private key extensions
  const ext = path.extname(resolvedFilePath).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return true;
  }

  // Block any file explicitly configured as a runtime TLS credential
  const configuredTlsPaths = getConfiguredTlsPaths(env);
  if (configuredTlsPaths.has(resolvedFilePath)) {
    return true;
  }

  return false;
}

function hasUnsafeSegment(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return true;
  }

  for (const segment of segments) {
    if (!segment || segment.startsWith('.')) {
      return true;
    }
  }

  return false;
}

function isAllowedPublicSegments(segments, isDistDir = false) {
  if (hasUnsafeSegment(segments)) {
    return false;
  }

  if (segments.length === 1) {
    const fileName = segments[0];
    if (ALLOWED_ROOT_FILES.has(fileName)) {
      return true;
    }
    if (isDistDir && WORKBOX_BUNDLE_RE.test(fileName)) {
      return true;
    }
    return false;
  }

  return ALLOWED_PUBLIC_DIRS.has(segments[0]);
}

function sendError(res, statusCode, message) {
  res.writeHead(statusCode, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
  res.end(message);
}

function createRequestHandler(optionsOrPublicDir = PUBLIC_DIR) {
  const options = typeof optionsOrPublicDir === 'string'
    ? { publicDir: optionsOrPublicDir }
    : (optionsOrPublicDir || {});
  const publicDir = options.publicDir || PUBLIC_DIR;
  const env = options.env || process.env;

  const resolvedPublicDir = path.resolve(publicDir);
  const realPublicDir = fs.realpathSync(resolvedPublicDir);
  const isDistDir = resolvedPublicDir === DIST_DIR;

  return function requestHandler(req, res) {
    const rawUrl = typeof req.url === 'string' ? req.url : '/';
    const rawPath = rawUrl.split('?')[0].split('#')[0];

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendError(res, 400, '400 Bad Request');
      return;
    }

    if (decodedPath.includes('\0') || !decodedPath.startsWith('/')) {
      sendError(res, 400, '400 Bad Request');
      return;
    }

    if (decodedPath.includes('\\')) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    if (decodedPath === '/') {
      decodedPath = '/index.html';
    }

    const segments = decodedPath.slice(1).split('/');
    if (hasUnsafeSegment(segments)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    const ext = path.extname(segments[segments.length - 1]).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    const filePath = path.resolve(resolvedPublicDir, ...segments);
    if (!isWithinDir(filePath, resolvedPublicDir)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    const configuredTlsPaths = getConfiguredTlsPaths(env);
    if (configuredTlsPaths.has(filePath)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    if (!isAllowedPublicSegments(segments, isDistDir)) {
      sendError(res, 404, '404 Not Found');
      return;
    }

    if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, ext)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }
    const contentType = MIME_TYPES[ext];

    fs.realpath(filePath, (realErr, realPath) => {
      if (realErr) {
        if (realErr.code === 'ENOENT' || realErr.code === 'ENOTDIR') {
          sendError(res, 404, '404 Not Found');
        } else {
          sendError(res, 500, '500 Internal Server Error');
        }
        return;
      }

      if (!isWithinDir(realPath, realPublicDir) || configuredTlsPaths.has(realPath)) {
        sendError(res, 403, '403 Forbidden');
        return;
      }

      const realSegments = path.relative(realPublicDir, realPath).split(path.sep);
      if (!isAllowedPublicSegments(realSegments, isDistDir)) {
        sendError(res, 403, '403 Forbidden');
        return;
      }

      const realExt = path.extname(realPath).toLowerCase();
      if (BLOCKED_EXTENSIONS.has(realExt) || !Object.prototype.hasOwnProperty.call(MIME_TYPES, realExt)) {
        sendError(res, 403, '403 Forbidden');
        return;
      }

      fs.readFile(realPath, (err, content) => {
        if (err) {
          if (err.code === 'ENOENT' || err.code === 'EISDIR') {
            sendError(res, 404, '404 Not Found');
          } else {
            sendError(res, 500, '500 Internal Server Error');
          }
          return;
        }

        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': contentType,
          'Cache-Control': 'no-cache',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp'
        });
        res.end(content);
      });
    });
  };
}

const requestHandler = createRequestHandler({ publicDir: PUBLIC_DIR });

// Find local Wi-Fi / Ethernet LAN IP
function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ name, address: net.address });
      }
    }
  }
  return ips;
}

function loadTlsOptions({ env = process.env, publicDir = PUBLIC_DIR, logger = console } = {}) {
  const pfxEnvRaw = typeof env.TLS_PFX_PATH === 'string' && env.TLS_PFX_PATH.trim()
    ? env.TLS_PFX_PATH
    : (typeof env.AIRGAP_TLS_PFX === 'string' ? env.AIRGAP_TLS_PFX : '');
  const keyEnvRaw = typeof env.TLS_KEY_PATH === 'string' && env.TLS_KEY_PATH.trim()
    ? env.TLS_KEY_PATH
    : (typeof env.AIRGAP_TLS_KEY === 'string' ? env.AIRGAP_TLS_KEY : '');
  const certEnvRaw = typeof env.TLS_CERT_PATH === 'string' && env.TLS_CERT_PATH.trim()
    ? env.TLS_CERT_PATH
    : (typeof env.AIRGAP_TLS_CERT === 'string' ? env.AIRGAP_TLS_CERT : '');

  const pfxEnvPath = pfxEnvRaw.trim();
  const keyEnvPath = keyEnvRaw.trim();
  const certEnvPath = certEnvRaw.trim();

  if (pfxEnvPath) {
    const resolvedPfxPath = path.resolve(pfxEnvPath);
    if (isPathInsideDir(resolvedPfxPath, publicDir)) {
      logger.warn(
        `Warning: TLS_PFX_PATH (${resolvedPfxPath}) is inside PUBLIC_DIR (${path.resolve(publicDir)}). Move TLS credentials outside the web root; HTTP serving of this file is blocked.`
      );
    }

    if (!fs.existsSync(resolvedPfxPath)) {
      logger.warn(`Note: TLS_PFX_PATH file not found at "${resolvedPfxPath}". Running on HTTP only.`);
      return null;
    }

    try {
      const pfx = fs.readFileSync(resolvedPfxPath);
      const passphrase = typeof env.TLS_PFX_PASSPHRASE === 'string'
        ? env.TLS_PFX_PASSPHRASE
        : (typeof env.AIRGAP_TLS_PASSPHRASE === 'string'
          ? env.AIRGAP_TLS_PASSPHRASE
          : (typeof env.TLS_PASSPHRASE === 'string' ? env.TLS_PASSPHRASE : ''));
      return { pfx, passphrase };
    } catch (e) {
      logger.warn(`Note: Could not read TLS_PFX_PATH ("${resolvedPfxPath}"): ${e.message}. Running on HTTP only.`);
      return null;
    }
  }

  if (keyEnvPath || certEnvPath) {
    if (!keyEnvPath || !certEnvPath) {
      logger.warn('Note: Both TLS_KEY_PATH and TLS_CERT_PATH must be set for PEM TLS. Running on HTTP only.');
      return null;
    }

    const resolvedKeyPath = path.resolve(keyEnvPath);
    const resolvedCertPath = path.resolve(certEnvPath);

    if (isPathInsideDir(resolvedKeyPath, publicDir)) {
      logger.warn(
        `Warning: TLS_KEY_PATH (${resolvedKeyPath}) is inside PUBLIC_DIR (${path.resolve(publicDir)}). Move TLS credentials outside the web root; HTTP serving of this file is blocked.`
      );
    }
    if (isPathInsideDir(resolvedCertPath, publicDir)) {
      logger.warn(
        `Warning: TLS_CERT_PATH (${resolvedCertPath}) is inside PUBLIC_DIR (${path.resolve(publicDir)}). Move TLS credentials outside the web root; HTTP serving of this file is blocked.`
      );
    }

    if (!fs.existsSync(resolvedKeyPath) || !fs.existsSync(resolvedCertPath)) {
      logger.warn('Note: TLS_KEY_PATH or TLS_CERT_PATH file not found. Running on HTTP only.');
      return null;
    }

    try {
      const key = fs.readFileSync(resolvedKeyPath);
      const cert = fs.readFileSync(resolvedCertPath);
      return { key, cert };
    } catch (e) {
      logger.warn(`Note: Could not read TLS PEM credentials: ${e.message}. Running on HTTP only.`);
      return null;
    }
  }

  logger.log(
    'Note: HTTPS disabled. Set TLS_PFX_PATH (and optional TLS_PFX_PASSPHRASE) or TLS_KEY_PATH and TLS_CERT_PATH to enable HTTPS.'
  );
  return null;
}

function loadHttpsServer({ handler = requestHandler, env = process.env, publicDir = PUBLIC_DIR, logger = console } = {}) {
  const tlsOptions = loadTlsOptions({ env, publicDir, logger });
  if (!tlsOptions) {
    return null;
  }

  try {
    return https.createServer(tlsOptions, handler);
  } catch (e) {
    logger.warn(`Note: HTTPS credentials could not be loaded (${e.message}). Running on HTTP only.`);
    return null;
  }
}

function startServers({
  httpPort = HTTP_PORT,
  httpsPort = HTTPS_PORT,
  host = HOST,
  publicDir = PUBLIC_DIR,
  env = process.env,
  logger = console
} = {}) {
  const handler = createRequestHandler({ publicDir, env });

  // 1. Start HTTP Server
  const httpServer = http.createServer(handler);
  httpServer.listen(httpPort, host, () => {
    const addr = httpServer.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : httpPort;
    logger.log('\n======================================================');
    logger.log('📡 AIRGAP PROTOCOL - LOCAL HTTP SERVER ACTIVE');
    logger.log('======================================================');
    logger.log(`Bind Address:    ${host}:${actualPort}`);
    logger.log(`Local Access:    http://localhost:${actualPort}`);
    if (host === '0.0.0.0') {
      const lanIps = getLanIps();
      lanIps.forEach(ip => {
        logger.log(`LAN (${ip.name}): http://${ip.address}:${actualPort}`);
      });
    } else {
      logger.log('LAN Access:      Disabled by default (set ALLOW_LAN=1 or HOST=0.0.0.0 to enable)');
    }
  });

  // 2. Start HTTPS Server (only when TLS credentials are configured via environment variables)
  const httpsServer = loadHttpsServer({ handler, env, publicDir, logger });
  if (httpsServer) {
    httpsServer.listen(httpsPort, host, () => {
      const addr = httpsServer.address();
      const actualHttpsPort = typeof addr === 'object' && addr ? addr.port : httpsPort;
      logger.log('\n🔒 HTTPS SERVER ACTIVE (Camera + Torch Enabled)');
      logger.log(`Bind Address:    ${host}:${actualHttpsPort}`);
      logger.log(`Local Access:    https://localhost:${actualHttpsPort}`);
      if (host === '0.0.0.0') {
        const lanIps = getLanIps();
        lanIps.forEach(ip => {
          logger.log(`LAN (${ip.name}): https://${ip.address}:${actualHttpsPort}`);
        });
      }
      logger.log('======================================================\n');
    });
  }

  return { httpServer, httpsServer };
}

if (require.main === module) {
  startServers();
}

module.exports = {
  ALLOWED_PUBLIC_DIRS,
  ALLOWED_ROOT_FILES,
  BLOCKED_EXTENSIONS,
  CONTENT_SECURITY_POLICY,
  MIME_TYPES,
  PUBLIC_DIR,
  SECURITY_HEADERS,
  createRequestHandler,
  isAllowedPublicSegments,
  isBlockedFile,
  isPathInsideDir,
  isWithinDir,
  loadHttpsServer,
  loadTlsOptions,
  requestHandler,
  startServers
};
