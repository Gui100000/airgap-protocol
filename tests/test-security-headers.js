/**
 * AirGap Protocol - Security Headers & CSP Regression Test Suite
 * Verifies that both the <meta> CSP in index.html and HTTP response headers
 * from server.js enforce strict script-src, clickjacking, and MIME-sniffing protections
 * while preserving Rust/WebAssembly compatibility.
 */

const assert = require('assert');
const http = require('http');
const { requestHandler } = require('../server.js');

function extractMetaCsp(html) {
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    if (/http-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(tag)) {
      const contentMatch = tag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (contentMatch) {
        return contentMatch[1] ?? contentMatch[2] ?? '';
      }
    }
  }
  return '';
}

function extractDirective(csp, directiveName) {
  const directives = csp
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const directive of directives) {
    const tokens = directive.split(/\s+/);
    if (tokens[0].toLowerCase() === directiveName.toLowerCase()) {
      return tokens.slice(1);
    }
  }
  return null;
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body
          });
        });
      }
    );
    req.on('error', reject);
  });
}

async function runTests() {
  console.log('====================================================');
  console.log('🔒 AIRGAP PROTOCOL - SECURITY HEADERS & CSP SUITE');
  console.log('====================================================\n');

  const server = http.createServer(requestHandler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Verify GET /index.html CSP meta tag and HTTP security headers
    const res = await httpGet(port, '/index.html');
    assert.strictEqual(res.statusCode, 200, `Expected 200 for /index.html, got ${res.statusCode}`);

    const metaCsp = extractMetaCsp(res.body);
    assert.ok(metaCsp.length > 0, 'Expected <meta http-equiv="Content-Security-Policy"> in index.html');

    const headerCsp = res.headers['content-security-policy'] || '';
    const xcto = res.headers['x-content-type-options'] || '';
    const xfo = res.headers['x-frame-options'] || '';
    const coop = res.headers['cross-origin-opener-policy'] || '';
    const coep = res.headers['cross-origin-embedder-policy'] || '';

    assert.ok(headerCsp.length > 0, 'Expected Content-Security-Policy HTTP header');
    assert.strictEqual(xcto.toLowerCase(), 'nosniff', `Expected X-Content-Type-Options: nosniff, got "${xcto}"`);
    assert.strictEqual(xfo.toUpperCase(), 'DENY', `Expected X-Frame-Options: DENY, got "${xfo}"`);
    assert.strictEqual(coop, 'same-origin', `Expected Cross-Origin-Opener-Policy: same-origin, got "${coop}"`);
    assert.strictEqual(coep, 'require-corp', `Expected Cross-Origin-Embedder-Policy: require-corp, got "${coep}"`);

    const metaScriptSrc = extractDirective(metaCsp, 'script-src');
    const headerScriptSrc = extractDirective(headerCsp, 'script-src');
    assert.ok(metaScriptSrc, 'Expected script-src directive in <meta> CSP');
    assert.ok(headerScriptSrc, 'Expected script-src directive in HTTP CSP header');

    for (const [label, tokens] of [
      ['<meta> script-src', metaScriptSrc],
      ['HTTP header script-src', headerScriptSrc]
    ]) {
      assert.ok(tokens.includes("'self'"), `${label} must include 'self'`);
      assert.ok(tokens.includes("'wasm-unsafe-eval'"), `${label} must include 'wasm-unsafe-eval' for Rust/WASM`);
      assert.ok(!tokens.includes("'unsafe-inline'"), `${label} must not allow 'unsafe-inline'`);
      assert.ok(!tokens.includes("'unsafe-eval'"), `${label} must not allow 'unsafe-eval'`);
    }

    // Verify hardening directives in both <meta> and HTTP CSP
    assert.deepStrictEqual(extractDirective(metaCsp, 'base-uri'), ["'self'"], "<meta> CSP must set base-uri 'self'");
    assert.deepStrictEqual(extractDirective(metaCsp, 'object-src'), ["'none'"], "<meta> CSP must set object-src 'none'");
    assert.strictEqual(
      extractDirective(metaCsp, 'frame-ancestors'),
      null,
      '<meta> CSP must not set frame-ancestors (ignored by browsers with console warnings)'
    );

    assert.deepStrictEqual(
      extractDirective(headerCsp, 'frame-ancestors'),
      ["'none'"],
      "HTTP CSP header must set frame-ancestors 'none'"
    );
    assert.deepStrictEqual(
      extractDirective(headerCsp, 'base-uri'),
      ["'self'"],
      "HTTP CSP header must set base-uri 'self'"
    );
    assert.deepStrictEqual(
      extractDirective(headerCsp, 'object-src'),
      ["'none'"],
      "HTTP CSP header must set object-src 'none'"
    );

    console.log('✅ PASSED: GET /index.html enforces strict <meta> & HTTP CSP and security headers');

    // 2. Verify GET / also serves index.html with security headers
    const rootRes = await httpGet(port, '/');
    assert.strictEqual(rootRes.statusCode, 200, `Expected 200 for /, got ${rootRes.statusCode}`);
    assert.strictEqual(rootRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(rootRes.headers['x-frame-options'], 'DENY');
    assert.ok(rootRes.headers['content-security-policy']);
    console.log('✅ PASSED: GET / serves security headers');

    // 3. Verify 404 error responses also include security headers
    const notFoundRes = await httpGet(port, '/does-not-exist-security-check');
    assert.strictEqual(notFoundRes.statusCode, 404, `Expected 404, got ${notFoundRes.statusCode}`);
    assert.strictEqual(notFoundRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(notFoundRes.headers['x-frame-options'], 'DENY');
    assert.ok(notFoundRes.headers['content-security-policy']);
    console.log('✅ PASSED: 404 responses include security headers');

    console.log('\n====================================================');
    console.log('📊 SECURITY HEADER TESTS: ALL PASSED');
    console.log('====================================================');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error(`❌ FAILED: ${err.message}`);
  process.exit(1);
});
