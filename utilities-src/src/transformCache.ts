import type { TransformPresetId } from './types';
import { getPreset } from './presets';
import type { TransformRenderPlan } from './transformRenderPlan';
import type { ImageSelection } from './uiState';
import type { WorkerSuccessMessage } from './workerTypes';
import { arrayBufferLikeToArrayBuffer, copyArrayBuffer } from './bufferUtils';

export interface CachedBuiltInTransform {
  message: WorkerSuccessMessage;
  finalPixels: ArrayBuffer;
  tintStrengthByTarget: ArrayBuffer;
  cheatedTargetPixels: ArrayBuffer;
}

export interface SerializedPrecomputedBuiltInTransform {
  metadata: WorkerSuccessMessage['metadata'];
  version: 2;
  checksum: number;
  key: string;
  assignment: string;
}

export interface HydratedPrecomputedBuiltInTransform {
  metadata: WorkerSuccessMessage['metadata'];
  assignment: ArrayBuffer;
  finalPixels: ArrayBuffer;
  tintStrengthByTarget: ArrayBuffer;
  cheatedTargetPixels: ArrayBuffer;
}

function arrayBufferToBase64(buffer: ArrayBufferLike) {
  const bytes = new Uint8Array(arrayBufferLikeToArrayBuffer(buffer));
  // Buffer is available during Node cache generation; browser builds use btoa.
  // The 32KB fallback chunks stay below V8's ~65K apply/spread argument limit.
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }

  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function base64ToArrayBuffer(value: string) {
  if (typeof Buffer !== 'undefined') {
    const bytes = Buffer.from(value, 'base64');
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

export function buildBuiltInTransformCacheKey(
  sourceSelection: ImageSelection | null,
  targetSelection: ImageSelection | null,
  presetId: TransformPresetId
) {
  if (
    !sourceSelection ||
    !targetSelection ||
    sourceSelection.kind !== 'demo' ||
    targetSelection.kind !== 'demo' ||
    !sourceSelection.url ||
    !targetSelection.url
  ) {
    return null;
  }

  return `${presetId}\u001f${sourceSelection.url}\u001f${targetSelection.url}`;
}

export function cloneWorkerSuccessMessage(
  message: WorkerSuccessMessage,
  requestId: number = message.requestId
): WorkerSuccessMessage {
  return {
    ...message,
    requestId,
    source: {
      ...message.source,
      pixels: copyArrayBuffer(message.source.pixels)
    },
    target: {
      ...message.target,
      pixels: copyArrayBuffer(message.target.pixels)
    },
    assignment: copyArrayBuffer(message.assignment)
  };
}

export function createCachedBuiltInTransform(
  message: WorkerSuccessMessage,
  renderPlan: TransformRenderPlan
): CachedBuiltInTransform {
  return {
    message: cloneWorkerSuccessMessage(message),
    finalPixels: copyArrayBuffer(renderPlan.finalPixels.buffer),
    tintStrengthByTarget: copyArrayBuffer(renderPlan.tintStrengthByTarget.buffer),
    cheatedTargetPixels: copyArrayBuffer(renderPlan.cheatedTargetPixels.buffer)
  };
}

export function cloneCachedBuiltInTransform(
  cached: CachedBuiltInTransform,
  requestId: number = cached.message.requestId
): CachedBuiltInTransform {
  return {
    message: cloneWorkerSuccessMessage(cached.message, requestId),
    finalPixels: copyArrayBuffer(cached.finalPixels),
    tintStrengthByTarget: copyArrayBuffer(cached.tintStrengthByTarget),
    cheatedTargetPixels: copyArrayBuffer(cached.cheatedTargetPixels)
  };
}

// One record per target: 24-bit donor index, final RGB, and one byte of
// collision priority tint. Final colors and the one-to-one mapping are exact.
const RECORD_BYTES = 7;

// Catch accidental damage to colors or tints even when the mapping is intact.
function recordChecksum(bytes: Uint8Array) {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
  return hash >>> 0;
}

export function serializePrecomputedBuiltInTransform(
  message: WorkerSuccessMessage,
  renderPlan: TransformRenderPlan,
  key: string
): SerializedPrecomputedBuiltInTransform {
  const donors = new Uint32Array(message.assignment);
  const bytes = new Uint8Array(donors.length * RECORD_BYTES);
  for (let i = 0, offset = 0; i < donors.length; i++, offset += RECORD_BYTES) {
    bytes[offset] = donors[i];
    bytes[offset + 1] = donors[i] >>> 8;
    bytes[offset + 2] = donors[i] >>> 16;
    bytes[offset + 3] = renderPlan.finalPixels[i * 4];
    bytes[offset + 4] = renderPlan.finalPixels[i * 4 + 1];
    bytes[offset + 5] = renderPlan.finalPixels[i * 4 + 2];
    bytes[offset + 6] = Math.round(renderPlan.tintStrengthByTarget[i] * 255);
  }
  return {
    version: 2,
    checksum: recordChecksum(bytes),
    key,
    metadata: message.metadata,
    assignment: arrayBufferToBase64(bytes.buffer)
  };
}

export function hydratePrecomputedBuiltInTransform(
  serialized: SerializedPrecomputedBuiltInTransform,
  expectedKey: string
): HydratedPrecomputedBuiltInTransform {
  const { metadata, assignment, key, version } = serialized;
  const { outputWidth, outputHeight, pixelCount, presetId, timingsMs } = metadata;
  const preset = getPreset(presetId);
  if (
    version !== 2 || !expectedKey || key !== expectedKey || !key.startsWith(presetId + '\u001f') ||
    !preset || metadata.quantizationBits !== preset.quantizationBits ||
    ![outputWidth, outputHeight].every(n => Number.isInteger(n) && n > 0 && n <= preset.maxDimension) ||
    pixelCount !== outputWidth * outputHeight || typeof assignment !== 'string' ||
    assignment.length !== 4 * Math.ceil(pixelCount * RECORD_BYTES / 3) ||
    ![metadata.shortlistHitRate, metadata.averageGroupsPerTarget, timingsMs.decode, timingsMs.analyze,
      timingsMs.rank, timingsMs.assign, timingsMs.total].every(Number.isFinite)
  ) throw new Error('Incompatible demo cache.');

  const bytes = new Uint8Array(base64ToArrayBuffer(assignment));
  if (bytes.length !== pixelCount * RECORD_BYTES) throw new Error('Truncated demo cache.');
  const donors = new Uint32Array(pixelCount);
  const finalPixels = new Uint8ClampedArray(pixelCount * 4);
  const tints = new Float32Array(pixelCount);
  const corrected = new Uint8Array(pixelCount);
  const seen = new Uint8Array(pixelCount);
  for (let i = 0, offset = 0; i < pixelCount; i++, offset += RECORD_BYTES) {
    const donor = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    if (donor >= pixelCount || seen[donor]) throw new Error('Invalid demo pixel assignment.');
    seen[donor] = 1;
    donors[i] = donor;
    finalPixels[4 * i] = bytes[offset + 3];
    finalPixels[4 * i + 1] = bytes[offset + 4];
    finalPixels[4 * i + 2] = bytes[offset + 5];
    finalPixels[4 * i + 3] = 255;
    tints[i] = bytes[offset + 6] / 255;
    corrected[i] = tints[i] > 0.08 ? 1 : 0;
  }
  if (recordChecksum(bytes) !== serialized.checksum) throw new Error('Corrupt demo cache.');
  return {
    metadata,
    assignment: donors.buffer,
    finalPixels: finalPixels.buffer,
    tintStrengthByTarget: tints.buffer,
    cheatedTargetPixels: corrected.buffer
  };
}
