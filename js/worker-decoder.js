/**
 * AirGap Protocol - Background Web Worker for Fountain Decoder
 * Real-time Belief Propagation, GF(2) Matrix Gaussian Elimination,
 * Decompression and Cryptographic SHA-256 Verification.
 */

if (typeof importScripts === 'function') {
  importScripts('./protocol.js', './fountain.js');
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

  // Decompress if flag set, then trim to exact fileSize
  if (session.manifest.isCompressed) {
    reconstructed = await ProtocolEngine.decompress(reconstructed);
  }
  if (typeof session.manifest.fileSize === 'number') {
    reconstructed = reconstructed.slice(0, session.manifest.fileSize);
  } else if (reconstructed.byteOffset !== 0 || reconstructed.byteLength !== reconstructed.buffer.byteLength) {
    reconstructed = reconstructed.slice(0);
  }

  // Compute SHA-256 and strictly verify against manifest hash (never default to true)
  const reconstructedSha = await ProtocolEngine.computeSHA256(reconstructed);
  const expectedSha = typeof session.manifest.sha256 === 'string' && session.manifest.sha256.length > 0
    ? session.manifest.sha256
    : null;
  const hashMatched = expectedSha !== null && (reconstructedSha.toLowerCase() === expectedSha.toLowerCase());

  self.postMessage({
    type: 'DECODING_COMPLETE',
    payload: {
      reconstructedBuffer: reconstructed.buffer,
      fileName: session.manifest.fileName,
      fileSize: reconstructed.byteLength,
      mimeType: session.manifest.mimeType || 'application/octet-stream',
      sha256: reconstructedSha,
      expectedSha256: expectedSha,
      hashMatched,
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
                chunkSize: manifest.chunkSize,
                isCompressed: manifest.isCompressed
              }
            });

            if (session.awaitingManifest && !session.isComplete) {
              await finalizeDecodedSession();
            }
          }
          return;
        }

        // Data Packet (Systematic or Fountain)
        if (!session || session.fileId !== packet.fileId) {
          // Initialize solver on the fly with packet metadata
          initSession(packet.fileId, packet.totalBlocksK, packet.payloadLen);
        }

        session.packetsReceived++;
        session.lastFrameTime = Date.now();

        if (session.isComplete || session.awaitingManifest) {
          return;
        }

        const solverStatus = session.solver.addPacket(packet.packetIndex, packet.payload, packet.fileId);

        // Emit telemetry update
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

        // Check completion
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
