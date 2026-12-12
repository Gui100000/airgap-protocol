/**
 * AirGap Protocol - Service Worker Unit Test Suite
 * Verifies fetch caching behavior in sw.js using a mocked Node.js vm context:
 * HTTP 200 caching, non-200 / falsy pass-through, navigation fallback, and static asset cache hits.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SW_PATH = path.join(__dirname, '..', 'sw.js');
const SW_SOURCE = fs.readFileSync(SW_PATH, 'utf8');

let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    failedTests++;
    throw new Error(message);
  }
}

function createResponse(status, body = '') {
  let cloneCount = 0;
  const clones = [];
  const response = {
    status,
    body,
    clone() {
      cloneCount++;
      const cloned = { status, body, isClone: true, cloneIndex: cloneCount };
      clones.push(cloned);
      return cloned;
    },
    get cloneCount() {
      return cloneCount;
    },
    get clones() {
      return clones;
    }
  };
  return response;
}

function createRequest(url, { method = 'GET', mode = 'cors', accept = '' } = {}) {
  return {
    url,
    method,
    mode,
    headers: {
      get(name) {
        if (name.toLowerCase() === 'accept') return accept;
        return null;
      }
    }
  };
}

function loadServiceWorker({ fetchImpl, matchImpl, openImpl } = {}) {
  const listeners = new Map();
  const openCalls = [];
  const putCalls = [];
  const matchCalls = [];
  const fetchCalls = [];

  const defaultCache = {
    addAll: async () => {},
    put: async (request, response) => {
      putCalls.push({ request, response });
    }
  };

  const caches = {
    open(cacheName) {
      openCalls.push(cacheName);
      if (openImpl) {
        return openImpl(cacheName, defaultCache);
      }
      return Promise.resolve(defaultCache);
    },
    match(request, options) {
      matchCalls.push({ request, options });
      if (matchImpl) {
        return matchImpl(request, options);
      }
      return Promise.resolve(undefined);
    },
    keys: async () => [],
    delete: async () => true
  };

  const fetch = (request) => {
    fetchCalls.push(request);
    if (fetchImpl) {
      return fetchImpl(request);
    }
    return Promise.resolve(createResponse(200, 'default'));
  };

  const self = {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    skipWaiting: () => {},
    clients: {
      claim: async () => {}
    }
  };
  self.self = self;

  const sandbox = {
    self,
    caches,
    fetch,
    URL,
    console
  };

  vm.runInNewContext(SW_SOURCE, sandbox, { filename: 'sw.js' });

  function dispatchFetch(request) {
    const fetchHandler = listeners.get('fetch');
    assert(typeof fetchHandler === 'function', 'sw.js must register a fetch listener');

    let responsePromise = null;
    let respondWithCalled = false;
    const event = {
      request,
      respondWith(promise) {
        respondWithCalled = true;
        responsePromise = promise;
      }
    };

    fetchHandler(event);
    return { respondWithCalled, responsePromise };
  }

  return {
    listeners,
    openCalls,
    putCalls,
    matchCalls,
    fetchCalls,
    dispatchFetch
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - SERVICE WORKER TEST SUITE');
  console.log('====================================================\n');

  // TEST 1: Navigation HTTP 200 caches clone asynchronously and returns networkResponse immediately
  process.stdout.write('• Testing: Navigation HTTP 200 caches response clone and returns immediately ... ');
  try {
    let resolveOpen;
    const openPromise = new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const networkResponse = createResponse(200, '<html>fresh</html>');
    const env = loadServiceWorker({
      fetchImpl: () => Promise.resolve(networkResponse),
      openImpl: (_name, cache) => openPromise.then(() => cache)
    });

    const request = createRequest('https://airgap.local/', { mode: 'navigate' });
    const { respondWithCalled, responsePromise } = env.dispatchFetch(request);

    assert(respondWithCalled === true, 'respondWith must be called for navigation GET');
    const returned = await responsePromise;
    assert(returned === networkResponse, 'Returned response must be the original networkResponse');
    assert(networkResponse.cloneCount === 1, `Expected 1 clone call, got ${networkResponse.cloneCount}`);
    assert(env.openCalls.length === 1 && env.openCalls[0] === 'airgap-cache-v2.4.0', 'Should open airgap-cache-v2.4.0');
    assert(env.putCalls.length === 0, 'cache.put should not block returning networkResponse');

    resolveOpen();
    await flushMicrotasks();

    assert(env.putCalls.length === 1, `Expected 1 cache.put call, got ${env.putCalls.length}`);
    assert(env.putCalls[0].request === request, 'cache.put must store under event.request');
    assert(env.putCalls[0].response === networkResponse.clones[0], 'cache.put must store the cloned response');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 2: HTML Accept header takes navigation branch and caches HTTP 200
  process.stdout.write('• Testing: HTML Accept header request caches HTTP 200 response ... ');
  try {
    const networkResponse = createResponse(200, '<html>page</html>');
    const env = loadServiceWorker({
      fetchImpl: () => Promise.resolve(networkResponse)
    });

    const request = createRequest('https://airgap.local/index.html', {
      mode: 'cors',
      accept: 'text/html,application/xhtml+xml'
    });
    const { responsePromise } = env.dispatchFetch(request);
    const returned = await responsePromise;
    await flushMicrotasks();

    assert(returned === networkResponse, 'Returned response must match networkResponse');
    assert(env.matchCalls.length === 0, 'HTML request should use network-first, not cache-first');
    assert(networkResponse.cloneCount === 1, 'HTTP 200 HTML response must be cloned once');
    assert(env.putCalls.length === 1, 'HTTP 200 HTML response must be written to cache');
    assert(env.putCalls[0].response === networkResponse.clones[0], 'Cached value must be the cloned response');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 3: Navigation non-200 and falsy responses pass through without caching
  process.stdout.write('• Testing: Navigation non-200 and falsy responses skip cache write ... ');
  try {
    const errResponse = createResponse(503, 'Service Unavailable');
    const envNon200 = loadServiceWorker({
      fetchImpl: () => Promise.resolve(errResponse)
    });

    const req1 = createRequest('https://airgap.local/', { mode: 'navigate' });
    const returned1 = await envNon200.dispatchFetch(req1).responsePromise;
    await flushMicrotasks();

    assert(returned1 === errResponse, 'Non-200 navigation response must pass through unchanged');
    assert(errResponse.cloneCount === 0, 'Non-200 response must not be cloned');
    assert(envNon200.openCalls.length === 0, 'Non-200 response must not open cache');
    assert(envNon200.putCalls.length === 0, 'Non-200 response must not call cache.put');

    const envFalsy = loadServiceWorker({
      fetchImpl: () => Promise.resolve(null)
    });
    const req2 = createRequest('https://airgap.local/', { mode: 'navigate' });
    const returned2 = await envFalsy.dispatchFetch(req2).responsePromise;
    await flushMicrotasks();

    assert(returned2 === null, 'Falsy navigation response must pass through unchanged');
    assert(envFalsy.openCalls.length === 0, 'Falsy response must not open cache');
    assert(envFalsy.putCalls.length === 0, 'Falsy response must not call cache.put');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 4: Navigation offline fallback returns cached ./index.html when fetch rejects
  process.stdout.write('• Testing: Navigation offline fallback on network failure ... ');
  try {
    const cachedIndex = createResponse(200, '<html>offline</html>');
    const env = loadServiceWorker({
      fetchImpl: () => Promise.reject(new Error('Network offline')),
      matchImpl: (req) => {
        if (req === './index.html') return Promise.resolve(cachedIndex);
        return Promise.resolve(undefined);
      }
    });

    const request = createRequest('https://airgap.local/some-route', { mode: 'navigate' });
    const returned = await env.dispatchFetch(request).responsePromise;

    assert(returned === cachedIndex, 'Offline navigation must fall back to cached ./index.html');
    assert(env.matchCalls.length === 1 && env.matchCalls[0].request === './index.html', 'Should look up ./index.html');
    assert(env.putCalls.length === 0, 'Offline fallback must not write to cache');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 5: Static asset cache hit returns cached response without calling fetch
  process.stdout.write('• Testing: Static asset cache hit uses ignoreSearch and skips fetch ... ');
  try {
    const cachedAsset = createResponse(200, 'body { color: #0f0; }');
    const env = loadServiceWorker({
      matchImpl: () => Promise.resolve(cachedAsset)
    });

    const request = createRequest('https://airgap.local/css/style.css?v=2.4.0', {
      mode: 'no-cors',
      accept: 'text/css'
    });
    const returned = await env.dispatchFetch(request).responsePromise;
    await flushMicrotasks();

    assert(returned === cachedAsset, 'Cache hit must return cached asset');
    assert(env.matchCalls.length === 1, 'Should call caches.match once');
    assert(
      env.matchCalls[0].request === request &&
      env.matchCalls[0].options &&
      env.matchCalls[0].options.ignoreSearch === true,
      'Static asset lookup must pass { ignoreSearch: true }'
    );
    assert(env.fetchCalls.length === 0, 'Cache hit must not call fetch');
    assert(env.putCalls.length === 0, 'Cache hit must not write to cache');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 6: Static asset cache miss with HTTP 200 caches clone asynchronously and returns networkResponse
  process.stdout.write('• Testing: Static asset cache miss HTTP 200 caches clone and returns immediately ... ');
  try {
    let resolveOpen;
    const openPromise = new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const networkAsset = createResponse(200, 'console.log("app");');
    const env = loadServiceWorker({
      matchImpl: () => Promise.resolve(undefined),
      fetchImpl: () => Promise.resolve(networkAsset),
      openImpl: (_name, cache) => openPromise.then(() => cache)
    });

    const request = createRequest('https://airgap.local/js/app.js', {
      mode: 'cors',
      accept: '*/*'
    });
    const returned = await env.dispatchFetch(request).responsePromise;

    assert(returned === networkAsset, 'Cache miss must return networkResponse');
    assert(env.fetchCalls.length === 1 && env.fetchCalls[0] === request, 'Should fetch missing static asset');
    assert(networkAsset.cloneCount === 1, 'HTTP 200 static asset must be cloned once');
    assert(env.openCalls.length === 1 && env.openCalls[0] === 'airgap-cache-v2.4.0', 'Should open airgap-cache-v2.4.0');
    assert(env.putCalls.length === 0, 'cache.put should remain async and not block response return');

    resolveOpen();
    await flushMicrotasks();

    assert(env.putCalls.length === 1, 'Expected 1 cache.put call for static asset');
    assert(env.putCalls[0].request === request, 'cache.put must store under event.request');
    assert(env.putCalls[0].response === networkAsset.clones[0], 'cache.put must store cloned static asset');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 7: Static asset cache miss with non-200 or falsy response skips caching
  process.stdout.write('• Testing: Static asset non-200 and falsy responses skip cache write ... ');
  try {
    const notFound = createResponse(404, 'Not Found');
    const env404 = loadServiceWorker({
      matchImpl: () => Promise.resolve(undefined),
      fetchImpl: () => Promise.resolve(notFound)
    });

    const req1 = createRequest('https://airgap.local/missing.png', { accept: 'image/png' });
    const returned1 = await env404.dispatchFetch(req1).responsePromise;
    await flushMicrotasks();

    assert(returned1 === notFound, '404 static asset must pass through unchanged');
    assert(notFound.cloneCount === 0, '404 response must not be cloned');
    assert(env404.openCalls.length === 0, '404 response must not open cache');
    assert(env404.putCalls.length === 0, '404 response must not call cache.put');

    const envUndefined = loadServiceWorker({
      matchImpl: () => Promise.resolve(undefined),
      fetchImpl: () => Promise.resolve(undefined)
    });

    const req2 = createRequest('https://airgap.local/empty.js', { accept: '*/*' });
    const returned2 = await envUndefined.dispatchFetch(req2).responsePromise;
    await flushMicrotasks();

    assert(returned2 === undefined, 'Undefined static asset response must pass through unchanged');
    assert(envUndefined.openCalls.length === 0, 'Undefined response must not open cache');
    assert(envUndefined.putCalls.length === 0, 'Undefined response must not call cache.put');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  // TEST 8: Non-GET requests are ignored by the fetch listener
  process.stdout.write('• Testing: Non-GET requests are ignored ... ');
  try {
    const env = loadServiceWorker();
    const request = createRequest('https://airgap.local/api/upload', { method: 'POST' });
    const { respondWithCalled } = env.dispatchFetch(request);

    assert(respondWithCalled === false, 'POST requests must not call event.respondWith');
    assert(env.fetchCalls.length === 0, 'POST requests must not invoke fetch');
    assert(env.matchCalls.length === 0, 'POST requests must not invoke caches.match');
    assert(env.openCalls.length === 0, 'POST requests must not open cache');

    console.log('✅ PASSED');
    passedTests++;
  } catch (e) {
    console.log('❌ FAILED:', e.message);
  }

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} Passed, ${failedTests} Failed`);
  console.log('====================================================\n');

  if (failedTests > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Test Suite Error:', err);
  process.exit(1);
});
