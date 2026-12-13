const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HTTP_PORT = Number(process.env.HTTP_PORT) || 8080;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 8443;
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
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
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

function requestHandler(req, res) {
  let reqPath = req.url.split('?')[0];
  if (reqPath === '/') reqPath = '/index.html';

  // Sanitize against Path Traversal (CWE-22 / CWE-23)
  const safeRelativePath = path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, '');
  const filePath = path.resolve(PUBLIC_DIR, '.' + safeRelativePath);

  // Strictly enforce that requested path is within PUBLIC_DIR boundary
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
    res.end('403 Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
    res.end('403 Forbidden');
    return;
  }

  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
        res.end('404 Not Found');
      } else {
        res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
        res.end('500 Internal Server Error');
      }
    } else {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp'
      });
      res.end(content);
    }
  });
}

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

if (require.main === module) {
  // 1. Start HTTP Server
  const httpServer = http.createServer(requestHandler);
  httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log('\n======================================================');
    console.log('📡 AIRGAP PROTOCOL - LOCAL HTTP SERVER ACTIVE');
    console.log('======================================================');
    console.log(`Local Access:    http://localhost:${HTTP_PORT}`);
    const lanIps = getLanIps();
    lanIps.forEach(ip => {
      console.log(`LAN (${ip.name}): http://${ip.address}:${HTTP_PORT}`);
    });
  });

  // 2. Start HTTPS Server (if self-signed PEM or PFX cert is present outside dist/)
  const httpsServer = loadHttpsServer();
  if (httpsServer) {
    httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log('\n🔒 HTTPS SERVER ACTIVE (Camera + Torch Enabled)');
      console.log(`Local Access:    https://localhost:${HTTPS_PORT}`);
      const lanIps = getLanIps();
      lanIps.forEach(ip => {
        console.log(`LAN (${ip.name}): https://${ip.address}:${HTTPS_PORT}`);
      });
      console.log('======================================================\n');
    });
  }
}

module.exports = {
  requestHandler,
  SECURITY_HEADERS,
  CONTENT_SECURITY_POLICY,
  PUBLIC_DIR
};
