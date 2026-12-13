/**
 * AirGap Protocol - Server Security & Public Asset Allowlist Test Suite
 * Verifies that server.js only serves explicit public web assets, preserves
 * required security headers, rejects dotfiles, traversal, symlink escapes,
 * malformed percent-encoding, and sensitive/non-allowlisted files.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const {
  MIME_TYPES,
  createRequestHandler,
  isWithinDir
} = require('../server.js');

const REPO_ROOT = path.resolve(__dirname, '..');

function request(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: 'GET'
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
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
    req.end();
  });
}

function listenEphemeral(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function runTests() {
  console.log('====================================================');
  console.log('🔒 AIRGAP PROTOCOL - SERVER SECURITY TEST SUITE');
  console.log('====================================================\n');

  let passed = 0;

  async function test(name, fn) {
    process.stdout.write(`• Testing: ${name} ... `);
    try {
      await fn();
      console.log('✅ PASSED');
      passed++;
    } catch (err) {
      console.log('❌ FAILED:', err.message);
      throw err;
    }
  }

  // 1. Static configuration checks
  await test('MIME_TYPES excludes .pfx and includes required web asset extensions', async () => {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(MIME_TYPES, '.pfx'), false, '.pfx must not be in MIME_TYPES');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(MIME_TYPES, '.key'), false, '.key must not be in MIME_TYPES');
    assert.ok(MIME_TYPES['.html'], '.html must be in MIME_TYPES');
    assert.ok(MIME_TYPES['.css'], '.css must be in MIME_TYPES');
    assert.ok(MIME_TYPES['.js'], '.js must be in MIME_TYPES');
    assert.ok(MIME_TYPES['.json'], '.json must be in MIME_TYPES');
    assert.ok(MIME_TYPES['.txt'], '.txt must be in MIME_TYPES');
    assert.ok(MIME_TYPES['.xml'], '.xml must be in MIME_TYPES');
  });

  await test('isWithinDir rejects sibling directories with matching prefix', async () => {
    const base = path.resolve('/tmp/airgap-root');
    const sibling = path.resolve('/tmp/airgap-root-evil/secret.js');
    const child = path.resolve('/tmp/airgap-root/js/app.js');
    assert.strictEqual(isWithinDir(sibling, base), false);
    assert.strictEqual(isWithinDir(base, base), false);
    assert.strictEqual(isWithinDir(child, base), true);
  });

  // 2. Live HTTP tests against the repository root
  const repoServer = await listenEphemeral(createRequestHandler(REPO_ROOT));
  try {
    await test('Public PWA routes and static assets return 200 with COOP/COEP/Cache-Control headers', async () => {
      const publicPaths = [
        { path: '/', contentType: 'text/html' },
        { path: '/index.html', contentType: 'text/html' },
        { path: '/robots.txt', contentType: 'text/plain' },
        { path: '/sitemap.xml', contentType: 'application/xml' },
        { path: '/js/app.js', contentType: 'application/javascript' }
      ];

      for (const entry of publicPaths) {
        const res = await request(repoServer.port, entry.path);
        assert.strictEqual(res.statusCode, 200, `Expected 200 for ${entry.path}, got ${res.statusCode}`);
        assert.ok(
          res.headers['content-type'] && res.headers['content-type'].includes(entry.contentType),
          `Expected Content-Type containing ${entry.contentType} for ${entry.path}, got ${res.headers['content-type']}`
        );
        assert.strictEqual(res.headers['cache-control'], 'no-cache', `Missing Cache-Control for ${entry.path}`);
        assert.strictEqual(res.headers['cross-origin-opener-policy'], 'same-origin', `Missing COOP for ${entry.path}`);
        assert.strictEqual(res.headers['cross-origin-embedder-policy'], 'require-corp', `Missing COEP for ${entry.path}`);
        assert.ok(res.body.length > 0, `Empty body for ${entry.path}`);
      }
    });

    await test('Non-public repo files, dotfiles, and traversal attempts return 403 or 404', async () => {
      const blockedProbes = [
        { path: '/server.js', marker: 'function requestHandler' },
        { path: '/.git/HEAD', marker: 'ref:' },
        { path: '/%2e%67%69%74/HEAD', marker: 'ref:' },
        { path: '/%2e%2e/server.js', marker: 'function requestHandler' },
        { path: '/assets/../server.js', marker: 'function requestHandler' },
        { path: '/assets/%2e%2e/server.js', marker: 'function requestHandler' },
        { path: '/assets\\..\\server.js', marker: 'function requestHandler' },
        { path: '/package.json', marker: '"airgap-protocol"' },
        { path: '/tsconfig.json', marker: 'compilerOptions' },
        { path: '/tests/test-fountain.js', marker: 'FountainCodec' },
        { path: '/generate_cert.ps1', marker: 'New-SelfSignedCertificate' },
        { path: '/key.key', marker: 'PRIVATE KEY' },
        { path: '/cert.pfx', marker: null }
      ];

      for (const probe of blockedProbes) {
        const res = await request(repoServer.port, probe.path);
        assert.ok(
          res.statusCode === 403 || res.statusCode === 404,
          `Expected 403 or 404 for ${probe.path}, got ${res.statusCode}`
        );
        if (probe.marker) {
          assert.strictEqual(
            res.body.toString('utf8').includes(probe.marker),
            false,
            `Response for ${probe.path} leaked marker "${probe.marker}"`
          );
        }
      }
    });

    await test('Malformed percent-encoding returns 400 Bad Request', async () => {
      for (const badPath of ['/%E0%A4%A', '/%ZZ', '/assets/%2']) {
        const res = await request(repoServer.port, badPath);
        assert.strictEqual(res.statusCode, 400, `Expected 400 for ${badPath}, got ${res.statusCode}`);
      }
    });

    await test('Missing files inside allowlisted directories return 404 Not Found', async () => {
      for (const missingPath of ['/js/does-not-exist.js', '/assets/missing-icon.png', '/css/missing.css']) {
        const res = await request(repoServer.port, missingPath);
        assert.strictEqual(res.statusCode, 404, `Expected 404 for ${missingPath}, got ${res.statusCode}`);
      }
    });
  } finally {
    await closeServer(repoServer.server);
  }

  // 3. Isolated fixture tests with inert canary files and symlinks
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'airgap-server-sec-'));
  const fixtureRoot = path.join(tmpBase, 'public');
  const siblingDir = path.join(tmpBase, 'public-sibling');

  fs.mkdirSync(path.join(fixtureRoot, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, 'css'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, '.git'), { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });

  fs.writeFileSync(path.join(fixtureRoot, 'index.html'), '<!doctype html><title>Canary</title>');
  fs.writeFileSync(path.join(fixtureRoot, 'manifest.json'), '{"name":"AirGap"}');
  fs.writeFileSync(path.join(fixtureRoot, 'manifest.webmanifest'), '{"name":"AirGap"}');
  fs.writeFileSync(path.join(fixtureRoot, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  fs.writeFileSync(path.join(fixtureRoot, 'css', 'style.css'), 'body { color: #0f0; }');
  fs.writeFileSync(path.join(fixtureRoot, 'assets', 'logo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(fixtureRoot, 'assets', 'icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(fixtureRoot, 'assets', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  fs.writeFileSync(path.join(fixtureRoot, 'server.js'), 'function requestHandler() {}');
  fs.writeFileSync(path.join(fixtureRoot, '.git', 'HEAD'), 'canary-git-head-marker');
  fs.writeFileSync(path.join(fixtureRoot, 'canary.key'), 'CANARY-KEY-MARKER-INERT');
  fs.writeFileSync(path.join(fixtureRoot, 'canary.pfx'), 'CANARY-PFX-MARKER-INERT');
  fs.writeFileSync(path.join(fixtureRoot, 'assets', 'canary.pfx'), 'CANARY-ASSETS-PFX-INERT');
  fs.writeFileSync(path.join(fixtureRoot, 'assets', '.hidden.js'), 'CANARY-HIDDEN-JS');
  fs.writeFileSync(path.join(siblingDir, 'escape.js'), 'CANARY-SIBLING-ESCAPE');

  fs.symlinkSync(path.join(siblingDir, 'escape.js'), path.join(fixtureRoot, 'assets', 'symlink-outside.js'));
  fs.symlinkSync(path.join(fixtureRoot, 'server.js'), path.join(fixtureRoot, 'assets', 'symlink-internal.js'));

  const fixtureServer = await listenEphemeral(createRequestHandler(fixtureRoot));
  try {
    await test('Inert canary probes and symlink escapes are blocked without leaking marker bytes', async () => {
      const fixturePublicPaths = [
        { path: '/', contentType: 'text/html' },
        { path: '/manifest.json', contentType: 'application/json' },
        { path: '/manifest.webmanifest', contentType: 'application/manifest+json' },
        { path: '/sw.js', contentType: 'application/javascript' },
        { path: '/css/style.css', contentType: 'text/css' },
        { path: '/assets/logo.jpg', contentType: 'image/jpeg' },
        { path: '/assets/icon-192.png', contentType: 'image/png' },
        { path: '/assets/icon.svg', contentType: 'image/svg+xml' }
      ];

      for (const entry of fixturePublicPaths) {
        const okRes = await request(fixtureServer.port, entry.path);
        assert.strictEqual(okRes.statusCode, 200, `Expected GET ${entry.path} to return 200, got ${okRes.statusCode}`);
        assert.ok(
          okRes.headers['content-type'] && okRes.headers['content-type'].includes(entry.contentType),
          `Expected Content-Type containing ${entry.contentType} for ${entry.path}, got ${okRes.headers['content-type']}`
        );
      }

      const probes = [
        { path: '/server.js', marker: 'function requestHandler' },
        { path: '/.git/HEAD', marker: 'canary-git-head-marker' },
        { path: '/%2e%67%69%74/HEAD', marker: 'canary-git-head-marker' },
        { path: '/canary.key', marker: 'CANARY-KEY-MARKER-INERT' },
        { path: '/canary.pfx', marker: 'CANARY-PFX-MARKER-INERT' },
        { path: '/assets/canary.pfx', marker: 'CANARY-ASSETS-PFX-INERT' },
        { path: '/assets/.hidden.js', marker: 'CANARY-HIDDEN-JS' },
        { path: '/assets/symlink-outside.js', marker: 'CANARY-SIBLING-ESCAPE' },
        { path: '/assets/symlink-internal.js', marker: 'function requestHandler' }
      ];

      for (const probe of probes) {
        const res = await request(fixtureServer.port, probe.path);
        assert.ok(
          res.statusCode === 403 || res.statusCode === 404,
          `Expected 403 or 404 for ${probe.path}, got ${res.statusCode}`
        );
        assert.strictEqual(
          res.body.toString('utf8').includes(probe.marker),
          false,
          `Response for ${probe.path} leaked canary marker "${probe.marker}"`
        );
      }
    });
  } finally {
    await closeServer(fixtureServer.server);
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  console.log(`\n🎉 ALL ${passed} SERVER SECURITY TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('\n💥 Server security test suite failed:', err);
  process.exit(1);
});
