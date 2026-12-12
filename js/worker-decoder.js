/**
 * AirGap Protocol - Background Web Worker for Fountain Decoder
 * Real-time Belief Propagation, GF(2) Matrix Gaussian Elimination,
 * Decompression and Cryptographic SHA-256 Verification.
 */

if (typeof importScripts === 'function') {
  importScripts('./protocol.js', './fountain.js');
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const TELEMETRY_THROTTLE_MS = 50;

function isValidSha256(value) {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

let session = null;

function initSession(fileId, totalBlocksK, chunkSize) {
  session = {
    fileId,
    totalBlocksK,
    chunkSize,
    manifest: null,
    solver: new GF2Solver(totalBlocksK, chunkSize),
    packetsReceived: 0,
    startTime: Date.now(),
    lastFrameTime: Date.now(),
    lastProgressPostTime: -Infinity,
    lastPostedResolvedCount: 0,
    lastPostedRank: 0,
    hasEmittedFirstResolved: false,
    isComplete: false,
    isVerified: false,
    rawReconstructed: null
  };
}

async function finalizeSession(currentSession) {
  const durationMs = Date.now() - currentSession.startTime;

  // Work on a copy so buffered raw data remains intact if a late manifest arrives
  let reconstructed = new Uint8Array(currentSession.rawReconstructed);

  // Decompress or trim using manifest metadata when present
  if (currentSession.manifest && currentSession.manifest.isCompressed) {
    reconstructed = await ProtocolEngine.decompress(reconstructed);
  } else if (
    currentSession.manifest &&
    typeof currentSession.manifest.fileSize === 'number' &&
    Number.isFinite(currentSession.manifest.fileSize) &&
    currentSession.manifest.fileSize >= 0 &&
    currentSession.manifest.fileSize <= reconstructed.byteLength
  ) {
    reconstructed = reconstructed.subarray(0, currentSession.manifest.fileSize);
  }

  // Ensure a standalone exact-length ArrayBuffer for hashing and transfer
  const outputBytes = reconstructed.slice();

  // Compute SHA-256 and fail closed unless manifest exists with a valid 64-char hex hash
  const reconstructedSha = await ProtocolEngine.computeSHA256(outputBytes);
  const manifestPresent = Boolean(currentSession.manifest);
  const manifestHashValid = manifestPresent && isValidSha256(currentSession.manifest.sha256);
  const expectedSha256 = manifestHashValid ? currentSession.manifest.sha256.toLowerCase() : null;
  const hashMatched = Boolean(expectedSha256) && reconstructedSha.toLowerCase() === expectedSha256;

  if (hashMatched) {
    currentSession.isVerified = true;
    currentSession.rawReconstructed = null;
  }

  self.postMessage({
    type: 'DECODING_COMPLETE',
    payload: {
      reconstructedBuffer: outputBytes.buffer,
      fileName: currentSession.manifest ? currentSession.manifest.fileName : `airgap-received-${currentSession.fileId}.bin`,
      fileSize: outputBytes.byteLength,
      mimeType: currentSession.manifest ? currentSession.manifest.mimeType : 'application/octet-stream',
      sha256: reconstructedSha,
      expectedSha256,
      hashMatched,
      manifestPresent,
      manifestHashValid,
      totalPacketsReceived: currentSession.packetsReceived,
      durationMs
    }
  }, [outputBytes.buffer]);
}

self.onmessage = async function(e) {
  const { type, payload } = e.data;

  switch (type) {
    case 'RESET_DECODER':
      session = null;
      self.postMessage({ type: 'DECODER_RESET_DONE' });
      break;

    case 'PROCESS_PACKET':
      try {
        const rawBytes = new Uint8Array(payload.rawBuffer);
        const packet = ProtocolEngine.deserializePacket(rawBytes);

        if (!packet) {
          self.postMessage({ type: 'PACKET_CORRUPTED' });
          return;
        }

        // Handle Manifest Packet
        if (packet.flags & FLAGS.MANIFEST) {
          const manifest = ProtocolEngine.deserializeManifest(packet.payload);
          if (manifest) {
            if (!session || session.fileId !== packet.fileId) {
              initSession(packet.fileId, manifest.totalBlocksK, manifest.chunkSize);
            }
            session.manifest = manifest;
            self.postMessage({
              type: 'MANIFEST_ACQUIRED',
              payload: {
                fileName: manifest.fileName,
                fileSize: manifest.fileSize,
                mimeType: manifest.mimeType,
                sha256: manifest.sha256,
                totalBlocksK: manifest.totalBlocksK,
                isCompressed: manifest.isCompressed
              }
            });

            // If data packets already completed before this manifest arrived, verify now
            if (session.isComplete && !session.isVerified && session.rawReconstructed) {
              await finalizeSession(session);
            }
          }
          return;
        }

        // Data Packet (Systematic or Fountain)
        if (!session || session.fileId !== packet.fileId) {
          // Initialize solver on the fly with packet metadata
          initSession(packet.fileId, packet.totalBlocksK, packet.payloadLen);
        }

        const now = Date.now();
        session.packetsReceived++;
        session.lastFrameTime = now;

        if (session.isComplete) {
          return;
        }

        const prevResolvedCount = session.solver.resolvedCount;
        const prevRank = session.solver.rank;
        const solverStatus = session.solver.addPacket(packet.packetIndex, packet.payload, packet.fileId);

        // Emit throttled telemetry update (50 ms cadence, skip no-op/redundant packets, immediate flush on first resolved or completion)
        const packetAdvanced =
          solverStatus.resolvedCount !== prevResolvedCount ||
          solverStatus.rank !== prevRank;
        const progressChanged =
          solverStatus.resolvedCount !== session.lastPostedResolvedCount ||
          solverStatus.rank !== session.lastPostedRank;
        const isFirstResolved = !session.hasEmittedFirstResolved && solverStatus.resolvedCount > 0;
        const shouldForceEmit = solverStatus.isComplete || isFirstResolved;
        const throttleElapsed = (now - session.lastProgressPostTime) >= TELEMETRY_THROTTLE_MS;

        if (((packetAdvanced && progressChanged) || solverStatus.isComplete) && (shouldForceEmit || throttleElapsed)) {
          session.lastProgressPostTime = now;
          session.lastPostedResolvedCount = solverStatus.resolvedCount;
          session.lastPostedRank = solverStatus.rank;
          if (solverStatus.resolvedCount > 0) {
            session.hasEmittedFirstResolved = true;
          }

          self.postMessage({
            type: 'DECODER_PROGRESS',
            payload: {
              fileId: session.fileId,
              resolvedCount: solverStatus.resolvedCount,
              totalBlocksK: solverStatus.totalBlocksK,
              rank: solverStatus.rank,
              progressRatio: solverStatus.progressRatio,
              packetsReceived: session.packetsReceived,
              isComplete: solverStatus.isComplete
            }
          });
        }

        // Check completion
        if (solverStatus.isComplete && !session.isComplete) {
          session.isComplete = true;
          session.rawReconstructed = session.solver.reconstructBuffer();
          await finalizeSession(session);
        }
      } catch (err) {
        self.postMessage({
          type: 'DECODER_ERROR',
          payload: { error: err.message }
        });
      }
      break;
  }
};
