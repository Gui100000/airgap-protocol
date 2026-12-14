/**
 * AirGap Protocol - TLS Key Hygiene & Server Security Verification Suite
 * Verifies that private keys/certificates are absent from the repository,
 * static HTTP serving blocks certificate/key files and dotfiles,
 * and HTTPS credentials are loaded cleanly from environment variables.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const { MIME_TYPES, startServers } = require('../server.js');

const REPO_ROOT = path.resolve(__dirname, '..');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: reqPath }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
  });
}

function httpsGet(port, reqPath, ca) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      { hostname: '127.0.0.1', port, path: reqPath, ca },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
      }
    );
    req.on('error', reject);
  });
}

function waitListening(server) {
  return new Promise((resolve, reject) => {
    if (server.listening) {
      resolve(server.address().port);
      return;
    }
    server.once('listening', () => resolve(server.address().port));
    server.once('error', reject);
  });
}

function closeServer(server) {
  if (!server) return Promise.resolve();
  return new Promise(resolve => server.close(() => resolve()));
}

function createSilentLogger() {
  const logs = [];
  const warns = [];
  return {
    logs,
    warns,
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warns.push(args.join(' '))
  };
}

function hasOpenSsl() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function runTest(name, fn) {
  process.stdout.write(`• Testing: ${name} ... `);
  try {
    await fn();
    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
    failedTests++;
  }
}

async function runTests() {
  console.log('====================================================');
  console.log('🔒 AIRGAP PROTOCOL - TLS HYGIENE VERIFICATION SUITE');
  console.log('====================================================\n');

  await runTest('No certificate or private key files in repository root', async () => {
    for (const filename of ['cert.pfx', 'key.key', 'cert.crt']) {
      const fullPath = path.join(REPO_ROOT, filename);
      assert(!fs.existsSync(fullPath), `${filename} must not exist in repository root`);
    }
    assert(!Object.prototype.hasOwnProperty.call(MIME_TYPES, '.pfx'), '.pfx must not be registered in MIME_TYPES');
  });

  await runTest('Static HTTP server blocks TLS files and dotfiles with 403 while serving index.html', async () => {
    const logger = createSilentLogger();
    const { httpServer, httpsServer } = startServers({
      httpPort: 0,
      httpsPort: 0,
      publicDir: REPO_ROOT,
      env: {},
      logger
    });

    try {
      assert(httpsServer === null, 'HTTPS server must be skipped when TLS env vars are unset');
      assert(
        logger.logs.some(msg => msg.includes('HTTPS disabled')),
        'Expected clear log message explaining HTTPS is disabled'
      );

      const httpPort = await waitListening(httpServer);

      const blockedPaths = [
        '/cert.pfx',
        '/CERT.PFX',
        '/%63ert.pfx',
        '/key.key',
        '/cert.pem',
        '/cert.crt',
        '/.gitignore',
        '/.env',
        '/%2egitignore',
        '/.git/HEAD',
        '/sub/.hidden'
      ];

      for (const blockedPath of blockedPaths) {
        const res = await httpGet(httpPort, blockedPath);
        assert(res.statusCode === 403, `Expected 403 for ${blockedPath}, got ${res.statusCode}`);
      }

      const indexRes = await httpGet(httpPort, '/');
      assert(indexRes.statusCode === 200, `Expected 200 for /, got ${indexRes.statusCode}`);
      assert(
        indexRes.headers['content-type'] === 'text/html; charset=utf-8',
        `Unexpected content-type: ${indexRes.headers['content-type']}`
      );
      assert(
        indexRes.headers['cross-origin-opener-policy'] === 'same-origin',
        'Missing COOP header'
      );
      assert(
        indexRes.headers['cross-origin-embedder-policy'] === 'require-corp',
        'Missing COEP header'
      );
    } finally {
      await closeServer(httpServer);
      await closeServer(httpsServer);
    }
  });

  await runTest('TLS_PFX_PATH inside PUBLIC_DIR logs warning and is refused over HTTP', async () => {
    const tempPublicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airgap-pub-'));
    try {
      fs.writeFileSync(path.join(tempPublicDir, 'index.html'), '<html>ok</html>');
      const customKeystore = path.join(tempPublicDir, 'keystore.bin');
      fs.writeFileSync(customKeystore, 'not-a-valid-pfx');

      const logger = createSilentLogger();
      const { httpServer, httpsServer } = startServers({
        httpPort: 0,
        httpsPort: 0,
        publicDir: tempPublicDir,
        env: { TLS_PFX_PATH: customKeystore },
        logger
      });

      try {
        const httpPort = await waitListening(httpServer);
        assert(httpsServer === null, 'Invalid PFX must not crash server and must skip HTTPS');
        assert(
          logger.warns.some(msg => msg.includes('inside PUBLIC_DIR')),
          'Expected warning when TLS_PFX_PATH points inside PUBLIC_DIR'
        );

        const leakRes = await httpGet(httpPort, '/keystore.bin');
        assert(
          leakRes.statusCode === 403,
          `Expected 403 for configured TLS file inside PUBLIC_DIR, got ${leakRes.statusCode}`
        );

        const okRes = await httpGet(httpPort, '/');
        assert(okRes.statusCode === 200, 'HTTP server must remain healthy when TLS loading fails');
      } finally {
        await closeServer(httpServer);
        await closeServer(httpsServer);
      }
    } finally {
      fs.rmSync(tempPublicDir, { recursive: true, force: true });
    }
  });

  await runTest('Runtime TLS config loads PEM and PFX credentials outside PUBLIC_DIR and handles missing passphrase cleanly', async () => {
    if (!hasOpenSsl()) {
      console.log('(skipped OpenSSL runtime TLS check - openssl not installed)');
      return;
    }

    const tempCertDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airgap-certs-'));
    try {
      const keyPath = path.join(tempCertDir, 'key.key');
      const certPath = path.join(tempCertDir, 'cert.crt');
      const pfxPath = path.join(tempCertDir, 'cert.pfx');
      const passphrase = 'test-runtime-passphrase';

      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-nodes',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=IP:127.0.0.1,DNS:localhost'
        ],
        { stdio: 'ignore' }
      );

      const certCa = fs.readFileSync(certPath);

      execFileSync(
        'openssl',
        [
          'pkcs12',
          '-export',
          '-out',
          pfxPath,
          '-inkey',
          keyPath,
          '-in',
          certPath,
          '-passout',
          `pass:${passphrase}`
        ],
        { stdio: 'ignore' }
      );

      // 1. Missing passphrase for encrypted PFX should not crash HTTP server
      {
        const logger = createSilentLogger();
        const { httpServer, httpsServer } = startServers({
          httpPort: 0,
          httpsPort: 0,
          publicDir: REPO_ROOT,
          env: { TLS_PFX_PATH: pfxPath },
          logger
        });
        try {
          const httpPort = await waitListening(httpServer);
          assert(httpsServer === null, 'HTTPS must not start when PFX passphrase is missing/wrong');
          const res = await httpGet(httpPort, '/');
          assert(res.statusCode === 200, 'HTTP server must still serve requests when PFX passphrase is missing');
        } finally {
          await closeServer(httpServer);
          await closeServer(httpsServer);
        }
      }

      // 2. Valid PFX + passphrase outside PUBLIC_DIR
      {
        const logger = createSilentLogger();
        const { httpServer, httpsServer } = startServers({
          httpPort: 0,
          httpsPort: 0,
          publicDir: REPO_ROOT,
          env: { TLS_PFX_PATH: pfxPath, TLS_PFX_PASSPHRASE: passphrase },
          logger
        });
        try {
          await waitListening(httpServer);
          assert(httpsServer !== null, 'HTTPS server must start with valid TLS_PFX_PATH and TLS_PFX_PASSPHRASE');
          const httpsPort = await waitListening(httpsServer);
          const res = await httpsGet(httpsPort, '/', certCa);
          assert(res.statusCode === 200, `Expected 200 over HTTPS (PFX), got ${res.statusCode}`);
        } finally {
          await closeServer(httpServer);
          await closeServer(httpsServer);
        }
      }

      // 3. Valid PEM key + cert outside PUBLIC_DIR
      {
        const logger = createSilentLogger();
        const { httpServer, httpsServer } = startServers({
          httpPort: 0,
          httpsPort: 0,
          publicDir: REPO_ROOT,
          env: { TLS_KEY_PATH: keyPath, TLS_CERT_PATH: certPath },
          logger
        });
        try {
          await waitListening(httpServer);
          assert(httpsServer !== null, 'HTTPS server must start with valid TLS_KEY_PATH and TLS_CERT_PATH');
          const httpsPort = await waitListening(httpsServer);
          const res = await httpsGet(httpsPort, '/', certCa);
          assert(res.statusCode === 200, `Expected 200 over HTTPS (PEM), got ${res.statusCode}`);
        } finally {
          await closeServer(httpServer);
          await closeServer(httpsServer);
        }
      }
    } finally {
      fs.rmSync(tempCertDir, { recursive: true, force: true });
    }
  });

  await runTest('generate_cert.ps1 has no hardcoded passphrase and writes outside repository root', async () => {
    const scriptContent = fs.readFileSync(path.join(REPO_ROOT, 'generate_cert.ps1'), 'utf8');
    assert(!scriptContent.includes("'airgap'"), 'generate_cert.ps1 must not hardcode the airgap passphrase');
    assert(scriptContent.includes('$Passphrase'), 'generate_cert.ps1 must accept or prompt for a passphrase');
    assert(scriptContent.includes('$OutputDir'), 'generate_cert.ps1 must support a user-specified OutputDir');
    assert(
      !scriptContent.includes("Join-Path $PSScriptRoot 'cert.pfx'"),
      'generate_cert.ps1 must not write cert.pfx into $PSScriptRoot'
    );
  });

  console.log('\n====================================================');
  console.log(`TLS HYGIENE SUITE SUMMARY: ${passedTests} passed, ${failedTests} failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Unhandled error in TLS hygiene suite:', err);
  process.exit(1);
});
