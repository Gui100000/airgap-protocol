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

function isAllowedPublicSegments(segments, isDistDir = false) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return false;
  }

  for (const segment of segments) {
    if (!segment || segment.startsWith('.')) {
      return false;
    }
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
  res.writeHead(statusCode, { 'Content-Type': 'text/plain' });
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
    if (!isAllowedPublicSegments(segments, isDistDir)) {
      sendError(res, 403, '403 Forbidden');
      return;
    }

    const ext = path.extname(segments[segments.length - 1]).toLowerCase();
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

  // 2. Start HTTPS Server (if self-signed cert is present)
  let httpsServer = null;
  const pfxPath = path.join(__dirname, 'cert.pfx');
  if (fs.existsSync(pfxPath)) {
    try {
      const pfx = fs.readFileSync(pfxPath);
      httpsServer = https.createServer({ pfx, passphrase: '' }, requestHandler);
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
    } catch (e) {
      console.log('Note: HTTPS cert.pfx could not be loaded. Running on HTTP only.');
    }
  }

  return { httpServer, httpsServer };
}

if (require.main === module) {
  startServers();
}

module.exports = {
  ALLOWED_PUBLIC_DIRS,
  ALLOWED_ROOT_FILES,
  MIME_TYPES,
  createRequestHandler,
  isAllowedPublicSegments,
  isWithinDir,
  requestHandler,
  startServers
};
