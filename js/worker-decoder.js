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
const DECODER_MAX_DECOMPRESSED_BYTES =
  typeof MAX_DECOMPRESSED_BYTES === 'number' ? MAX_DECOMPRESSED_BYTES : 100 * 1024 * 1024;

function isValidSha256(value) {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

let session = null;

function initSession(fileId, totalBlocksK, chunkSize) {
  if (!ProtocolEngine.isValidTransferBounds(totalBlocksK, chunkSize)) {
    throw new Error(
      `Invalid decoder session bounds: totalBlocksK=${totalBlocksK}, chunkSize=${chunkSize}`
    );
  }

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
    awaitingManifest: false,
    solvedRawBuffer: null
  };
}

async function finalizeDecodedSession() {
  if (!session || !session.manifest || !session.solvedRawBuffer || session.isComplete) {
    return;
  }

  session.isComplete = true;
  session.awaitingManifest = false;
  const durationMs = Date.now() - session.startTime;

  let reconstructed = session.solvedRawBuffer;
  session.solvedRawBuffer = null;

  // Slice to declared fileSize when valid (trims trailing fountain block padding)
  if (
    typeof session.manifest.fileSize === 'number' &&
    Number.isInteger(session.manifest.fileSize) &&
    session.manifest.fileSize >= 0 &&
    session.manifest.fileSize < reconstructed.byteLength
  ) {
    reconstructed = reconstructed.slice(0, session.manifest.fileSize);
  }

  // Decompress if flag set with bounded byte ceiling
  if (session.manifest.isCompressed) {
    const maxDecompressedBytes = Math.min(
      session.manifest.origSize || DECODER_MAX_DECOMPRESSED_BYTES,
      DECODER_MAX_DECOMPRESSED_BYTES
    );
    reconstructed = await ProtocolEngine.decompress(reconstructed, maxDecompressedBytes);
  }

  if (reconstructed.byteOffset !== 0 || reconstructed.byteLength !== reconstructed.buffer.byteLength) {
    reconstructed = reconstructed.slice(0);
  }

  // Compute SHA-256 and strictly verify against valid 64-char hex manifest hash (never default to true)
  const reconstructedSha = await ProtocolEngine.computeSHA256(reconstructed);
  const manifestPresent = Boolean(session.manifest);
  const manifestHashValid = manifestPresent && isValidSha256(session.manifest.sha256);
  const expectedSha256 = manifestHashValid ? session.manifest.sha256.toLowerCase() : null;
  const hashMatched = Boolean(expectedSha256) && reconstructedSha.toLowerCase() === expectedSha256;

  self.postMessage({
    type: 'DECODING_COMPLETE',
    payload: {
      reconstructedBuffer: reconstructed.buffer,
      fileName: session.manifest.fileName,
      fileSize: reconstructed.byteLength,
      mimeType: session.manifest.mimeType || 'application/octet-stream',
      sha256: reconstructedSha,
      expectedSha256,
      hashMatched,
      manifestPresent,
      manifestHashValid,
      totalPacketsReceived: session.packetsReceived,
      durationMs
    }
  }, [reconstructed.buffer]);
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
          if (!manifest || !ProtocolEngine.isValidTransferBounds(manifest.totalBlocksK, manifest.chunkSize)) {
            self.postMessage({ type: 'PACKET_CORRUPTED' });
            return;
          }

          if (manifest.origSize !== undefined && manifest.origSize !== null && manifest.origSize !== 0) {
            if (
              typeof manifest.origSize !== 'number' ||
              !Number.isInteger(manifest.origSize) ||
              manifest.origSize < 0 ||
              manifest.origSize > DECODER_MAX_DECOMPRESSED_BYTES
            ) {
              self.postMessage({
                type: 'DECODER_ERROR',
                payload: { error: `Invalid manifest origSize: ${manifest.origSize}` }
              });
              return;
            }
          }

          if (!session || session.fileId !== packet.fileId) {
            initSession(packet.fileId, manifest.totalBlocksK, manifest.chunkSize);
          }
          session.manifest = manifest;
          self.postMessage({
            type: 'MANIFEST_ACQUIRED',
            payload: {
              fileId: packet.fileId,
              fileName: manifest.fileName,
              fileSize: manifest.fileSize,
              mimeType: manifest.mimeType,
              sha256: manifest.sha256,
              chunkSize: manifest.chunkSize,
              totalBlocksK: manifest.totalBlocksK,
              isCompressed: manifest.isCompressed
            }
          });

          if (session.awaitingManifest && !session.isComplete) {
            await finalizeDecodedSession();
          }
          return;
        }

        // Data Packet (Systematic or Fountain)
        if (!ProtocolEngine.isValidTransferBounds(packet.totalBlocksK, packet.payloadLen)) {
          self.postMessage({ type: 'PACKET_CORRUPTED' });
          return;
        }

        if (!session || session.fileId !== packet.fileId) {
          // Initialize solver on the fly with packet metadata
          initSession(packet.fileId, packet.totalBlocksK, packet.payloadLen);
        }

        const now = Date.now();
        session.packetsReceived++;
        session.lastFrameTime = now;

        if (session.isComplete || session.awaitingManifest) {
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

          const blockStatesCopy = session.solver.blockStates.slice();
          self.postMessage(
            {
              type: 'DECODER_PROGRESS',
              payload: {
                fileId: session.fileId,
                resolvedCount: solverStatus.resolvedCount,
                totalBlocksK: solverStatus.totalBlocksK,
                rank: solverStatus.rank,
                progressRatio: solverStatus.progressRatio,
                packetsReceived: session.packetsReceived,
                isComplete: solverStatus.isComplete,
                blockStates: blockStatesCopy
              }
            },
            [blockStatesCopy.buffer]
          );
        }

        // Check completion (gated on both solver completion and manifest presence)
        if (solverStatus.isComplete && !session.isComplete) {
          session.solvedRawBuffer = session.solver.reconstructBuffer();

          if (!session.manifest) {
            session.awaitingManifest = true;
            self.postMessage({
              type: 'WAITING_FOR_MANIFEST',
              payload: {
                fileId: session.fileId,
                resolvedCount: solverStatus.resolvedCount,
                totalBlocksK: solverStatus.totalBlocksK,
                packetsReceived: session.packetsReceived
              }
            });
            return;
          }

          await finalizeDecodedSession();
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
