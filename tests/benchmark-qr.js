const { QREngine } = require('../js/qr-engine.js');
const { performance } = require('perf_hooks');

console.log('=== QR Engine Performance & Memoization Benchmark ===');

const testSizes = [64, 180, 256, 380, 512, 768];
const eccLevels = ['L', 'M', 'Q', 'H'];
const ITERATIONS = 1000;

// Warmup
for (let i = 0; i < 50; i++) {
  const dummyData = new Uint8Array(128);
  QREngine.generate(dummyData, { ecc: 'M' });
}

const start = performance.now();

for (let iter = 0; iter < ITERATIONS; iter++) {
  for (const size of testSizes) {
    const dummyData = new Uint8Array(size);
    for (let i = 0; i < size; i++) dummyData[i] = (i * 37) & 0xff;

    for (const ecc of eccLevels) {
      QREngine.generate(dummyData, { ecc });
    }
  }
}

const totalTime = performance.now() - start;
const totalOperations = ITERATIONS * testSizes.length * eccLevels.length;
console.log(`Total QRs generated: ${totalOperations}`);
console.log(`Total time: ${totalTime.toFixed(2)} ms`);
console.log(`Avg time per QR: ${(totalTime / totalOperations).toFixed(4)} ms`);
