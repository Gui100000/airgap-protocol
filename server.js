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
const TLS_DIR = process.env.AIRGAP_TLS_DIR
  ? path.resolve(process.env.AIRGAP_TLS_DIR)
  : path.resolve(__dirname);

const BLOCKED_EXTENSIONS = new Set(['.pfx', '.key', '.crt', '.pem']);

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

function isWithinDir(targetPath, baseDir) {
  const rel = path.relative(baseDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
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

function createRequestHandler(publicDir = PUBLIC_DIR) {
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

    if (!isAllowedPublicSegments(segments, isDistDir)) {
      sendError(res, 404, '404 Not Found');
      return;
    }

    if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, ext)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }
    const contentType = MIME_TYPES[ext];

    const filePath = path.resolve(resolvedPublicDir, ...segments);
    if (!isWithinDir(filePath, resolvedPublicDir)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    fs.realpath(filePath, (realErr, realPath) => {
      if (realErr) {
        if (realErr.code === 'ENOENT' || realErr.code === 'ENOTDIR') {
          sendError(res, 404, '404 Not Found');
        } else {
          sendError(res, 500, '500 Internal Server Error');
        }
        return;
      }

      if (!isWithinDir(realPath, realPublicDir)) {
        sendError(res, 403, '403 Forbidden');
        return;
      }

      const realSegments = path.relative(realPublicDir, realPath).split(path.sep);
      if (!isAllowedPublicSegments(realSegments, isDistDir)) {
        sendError(res, 403, '403 Forbidden');
        return;
      }

      const realExt = path.extname(realPath).toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, realExt)) {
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

const requestHandler = createRequestHandler(PUBLIC_DIR);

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

function loadHttpsServer() {
  const certPath = process.env.AIRGAP_TLS_CERT
    ? path.resolve(process.env.AIRGAP_TLS_CERT)
    : path.join(TLS_DIR, 'cert.crt');
  const keyPath = process.env.AIRGAP_TLS_KEY
    ? path.resolve(process.env.AIRGAP_TLS_KEY)
    : path.join(TLS_DIR, 'key.key');
  const pfxPath = process.env.AIRGAP_TLS_PFX
    ? path.resolve(process.env.AIRGAP_TLS_PFX)
    : path.join(TLS_DIR, 'cert.pfx');
  const explicitPfxOnly = Boolean(
    process.env.AIRGAP_TLS_PFX && !process.env.AIRGAP_TLS_CERT && !process.env.AIRGAP_TLS_KEY
  );

  // 1. Prefer PEM certificate + key outside dist/ unless AIRGAP_TLS_PFX was explicitly requested
  if (!explicitPfxOnly && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      const cert = fs.readFileSync(certPath);
      const key = fs.readFileSync(keyPath);
      return https.createServer({ cert, key }, requestHandler);
    } catch (err) {
      console.warn('Note: Failed to load PEM certificate/key:', err.message);
    }
  }

  // 2. Fallback to PKCS#12 (.pfx) with optional passphrase env var
  if (fs.existsSync(pfxPath)) {
    const pfx = fs.readFileSync(pfxPath);
    const configuredPassphrase =
      process.env.AIRGAP_TLS_PASSPHRASE ?? process.env.TLS_PASSPHRASE;
    const passphrases =
      configuredPassphrase !== undefined ? [configuredPassphrase] : ['', 'airgap'];

    for (const passphrase of passphrases) {
      try {
        return https.createServer({ pfx, passphrase }, requestHandler);
      } catch (_err) {
        // Try next passphrase candidate
      }
    }
    console.log('Note: HTTPS cert.pfx could not be loaded. Running on HTTP only.');
  }

  return null;
}

function startServers() {
  // 1. Start HTTP Server
  const httpServer = http.createServer(requestHandler);
  httpServer.listen(HTTP_PORT, HOST, () => {
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : HTTP_PORT;
    console.log('\n======================================================');
    console.log('📡 AIRGAP PROTOCOL - LOCAL HTTP SERVER ACTIVE');
    console.log('======================================================');
    console.log(`Bind Address:    ${HOST}:${port}`);
    console.log(`Local Access:    http://localhost:${port}`);
    if (HOST === '0.0.0.0') {
      const lanIps = getLanIps();
      lanIps.forEach(ip => {
        console.log(`LAN (${ip.name}): http://${ip.address}:${port}`);
      });
    } else {
      console.log('LAN Access:      Disabled by default (set ALLOW_LAN=1 or HOST=0.0.0.0 to enable)');
    }
  });

  // 2. Start HTTPS Server (if self-signed PEM or PFX cert is present outside dist/)
  const httpsServer = loadHttpsServer();
  if (httpsServer) {
    httpsServer.listen(HTTPS_PORT, HOST, () => {
      const addr = httpsServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : HTTPS_PORT;
      console.log('\n🔒 HTTPS SERVER ACTIVE (Camera + Torch Enabled)');
      console.log(`Bind Address:    ${HOST}:${port}`);
      console.log(`Local Access:    https://localhost:${port}`);
      if (HOST === '0.0.0.0') {
        const lanIps = getLanIps();
        lanIps.forEach(ip => {
          console.log(`LAN (${ip.name}): https://${ip.address}:${port}`);
        });
      }
      console.log('======================================================\n');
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
  CONTENT_SECURITY_POLICY,
  MIME_TYPES,
  PUBLIC_DIR,
  SECURITY_HEADERS,
  createRequestHandler,
  isAllowedPublicSegments,
  isWithinDir,
  loadHttpsServer,
  requestHandler,
  startServers
};
