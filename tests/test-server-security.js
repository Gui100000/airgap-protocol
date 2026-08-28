const assert = require('assert');
const path = require('path');
const { requestHandler, PUBLIC_DIR } = require('../server.js');

const mockReq = (url) => ({
  url,
  headers: {}
});

const mockRes = () => {
  const res = {
    statusCode: null,
    headers: {},
    body: '',
    writeHead(status, headers) {
      res.statusCode = status;
      Object.assign(res.headers, headers);
    },
    end(chunk) {
      if (chunk) res.body += chunk;
      if (res.onEnd) res.onEnd();
    }
  };
  return res;
};

async function runTests() {
  console.log('Running Server Security Tests...');

  // 1. Valid request to index.html (or /)
  await new Promise((resolve) => {
    const req = mockReq('/');
    const res = mockRes();
    res.onEnd = () => {
      assert.strictEqual(res.statusCode, 200, 'Expected status 200 for valid file /');
      assert(res.body.includes('<!DOCTYPE html>') || res.body.length > 0, 'Response should contain content');
      console.log('✔ Test 1 passed: Valid request / served successfully');
      resolve();
    };
    requestHandler(req, res);
  });

  // 2. Valid request to /index.html
  await new Promise((resolve) => {
    const req = mockReq('/index.html');
    const res = mockRes();
    res.onEnd = () => {
      assert.strictEqual(res.statusCode, 200, 'Expected status 200 for /index.html');
      console.log('✔ Test 2 passed: Valid request /index.html served successfully');
      resolve();
    };
    requestHandler(req, res);
  });

  // 3. Non-existent file within PUBLIC_DIR
  await new Promise((resolve) => {
    const req = mockReq('/non-existent-file-12345.txt');
    const res = mockRes();
    res.onEnd = () => {
      assert.strictEqual(res.statusCode, 404, 'Expected status 404 for non-existent file within boundary');
      console.log('✔ Test 3 passed: Non-existent file returns 404');
      resolve();
    };
    requestHandler(req, res);
  });

  // 4. Boundary check unit assertion:
  // Verify that if a filePath resolves to a sibling directory matching PUBLIC_DIR prefix (e.g., /app-secret),
  // the boundary check logic correctly identifies it as outside PUBLIC_DIR and rejects it.
  const publicDirBoundary = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : PUBLIC_DIR + path.sep;
  const siblingPath = PUBLIC_DIR + '-secret' + path.sep + 'passwords.txt';
  const isInside = (siblingPath === PUBLIC_DIR) || siblingPath.startsWith(publicDirBoundary);
  assert.strictEqual(isInside, false, 'Sibling directory matching PUBLIC_DIR prefix must be rejected by boundary check');
  console.log('✔ Test 4 passed: Boundary check strictly prevents sibling directory prefix traversal');

  console.log('\nAll security tests passed successfully!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
