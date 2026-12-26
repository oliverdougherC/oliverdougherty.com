import {
  analyzeTransformImages,
  luma,
  weightedRgbDistance,
  weightedRgbDistanceBound,
  type TransformImageAnalysis
} from './transformIntelligence';
import type {
  PreparedImageData,
  TransformComputationResult,
  TransformMatcherStats,
  TransformStageTimingsMs
} from './types';

export class TransformError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransformError';
  }
}

export class TransformDimensionMismatchError extends TransformError {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly targetWidth: number;
  readonly targetHeight: number;

  constructor(source: PreparedImageData, target: PreparedImageData) {
    super(
      `Source and target working dimensions must match. Source is ${source.width}x${source.height}; target is ${target.width}x${target.height}.`
    );
    this.name = 'TransformDimensionMismatchError';
    this.sourceWidth = source.width;
    this.sourceHeight = source.height;
    this.targetWidth = target.width;
    this.targetHeight = target.height;
  }
}

export interface TransformHooks {
  onProgress?: (completed: number, total: number) => void;
  onStageProgress?: (
    stage: 'analyzing' | 'ranking' | 'assigning',
    progress: number,
    message: string
  ) => void;
  isCancelled?: () => boolean;
}

export interface MatchingSearchContext {
  sourcePacked: Uint32Array;
  targetPacked: Uint32Array;
  analysis?: TransformImageAnalysis;
  shift: number;
  donors: DonorTree;
}

interface PackedMatchComputation {
  assignment: Uint32Array;
  matcherStats: TransformMatcherStats;
  assignMs: number;
}

const PROGRESS_REPORT_INTERVAL = 256;
const SCORE_USEFULNESS_NEED = 50_000;
const SCORE_NEAR_WHITE_NEED = 34_000;
const SCORE_USEFULNESS_FLAT_BRIGHT = 14_000;
// The largest RGB score is below 10 × 255², and the usefulness/white
// adjustments add at most 48,000 or subtract 50,000. One shell always
// outranks any score difference within this range.
const SHELL_WEIGHT = 1_000_000;

function nowMs() {
  return performance.now();
}

export interface ResolvedDimensions {
  width: number;
  height: number;
}

export function resolveOutputDimensions(width: number, height: number, maxDimension: number): ResolvedDimensions {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new TransformError('Images must have valid dimensions.');
  }

  if (width <= maxDimension && height <= maxDimension) {
    return { width, height };
  }

  const scale = Math.min(maxDimension / width, maxDimension / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

export function packRgbPixels(pixels: Uint8ClampedArray) {
  if (pixels.length % 4 !== 0) {
    throw new TransformError('Pixel data must be RGBA-aligned.');
  }

  const packed = new Uint32Array(pixels.length / 4);
  for (let offset = 0, index = 0; offset < pixels.length; offset += 4, index += 1) {
    packed[index] = (pixels[offset] << 16) | (pixels[offset + 1] << 8) | pixels[offset + 2];
  }
  return packed;
}

function bucketKey(rgb: number, shift: number) {
  const red = ((rgb >> 16) & 0xff) >> shift;
  const green = ((rgb >> 8) & 0xff) >> shift;
  const blue = (rgb & 0xff) >> shift;
  return (red << 16) | (green << 8) | blue;
}

// Tie order for the original exhaustive search: walk outward then visit
// red, green and blue faces of each shell, with ascending channel indices.
function shellOrder(source: number, target: number, shift: number) {
  const r = (source >>> 16) >> shift;
  const g = ((source >>> 8) & 255) >> shift;
  const b = (source & 255) >> shift;
  const dr = Math.abs(r - ((target >>> 16) >> shift));
  const dg = Math.abs(g - (((target >>> 8) & 255) >> shift));
  const db = Math.abs(b - ((target & 255) >> shift));
  const shell = Math.max(dr, dg, db);
  const face = dr === shell ? (r << 16) | (g << 8) | b
    : dg === shell ? (1 << 24) | (g << 16) | (r << 8) | b
    : (2 << 24) | (b << 16) | (r << 8) | g;
  return shell * 0x4000000 + face;
}

function validateMatchingInputs(sourcePacked: Uint32Array, targetPacked: Uint32Array, quantizationBits: number) {
  if (sourcePacked.length !== targetPacked.length) {
    throw new TransformError('Source and target images must have the same pixel count.');
  }

  if (sourcePacked.length === 0) {
    throw new TransformError('Images must contain at least one pixel.');
  }

  if (quantizationBits < 4 || quantizationBits > 8) {
    throw new TransformError('Quantization bits must stay between 4 and 8.');
  }
}

function scoreCandidateDistance(context: MatchingSearchContext, sourceIndex: number, targetIndex: number) {
  let distance = weightedRgbDistance(context.sourcePacked[sourceIndex], context.targetPacked[targetIndex]);

  if (context.analysis) {
    const donorUsefulness = context.analysis.sourceUsefulnessByIndex[sourceIndex];
    const donorNearWhite = context.analysis.sourceNearWhiteByIndex[sourceIndex];
    const targetNeed = context.analysis.targetNeedByIndex[targetIndex];
    const targetFlatBright = context.analysis.targetNearWhiteByIndex[targetIndex] * (1 - targetNeed);

    distance += (1 - donorUsefulness) * targetNeed * SCORE_USEFULNESS_NEED;
    distance += donorNearWhite * targetNeed * SCORE_NEAR_WHITE_NEED;
    distance += donorUsefulness * targetFlatBright * SCORE_USEFULNESS_FLAT_BRIGHT;
  }

  return distance;
}

// Interleave the RGB bits so close colors are also close in the leaf array.
function spreadChannel(value: number) {
  let bits = value & 255;
  bits = (bits | (bits << 8)) & 0x0f00f;
  bits = (bits | (bits << 4)) & 0xc30c3;
  return (bits | (bits << 2)) & 0x249249;
}

function mortonCode(rgb: number) {
  return (spreadChannel(rgb >>> 16) << 2) | (spreadChannel(rgb >>> 8) << 1) | spreadChannel(rgb);
}

// The previous matcher sorted every occupied source bucket for each target
// bucket and retained all those lists. This tree instead indexes live colors
// once. Each leaf is one exact RGB group, with donors sorted by usefulness.
// Internal bounds are refitted along just one path after consuming a donor.
class DonorTree {
  private readonly order: Uint32Array;
  private readonly start: Uint32Array;
  private readonly end: Uint32Array;
  private readonly bucketOrder: Uint32Array;
  private readonly groupOrder: Uint32Array;
  private readonly useNearestShell: boolean;
  private readonly leafBase: number;
  private readonly minR: Int16Array;
  private readonly minG: Int16Array;
  private readonly minB: Int16Array;
  private readonly maxR: Int16Array;
  private readonly maxG: Int16Array;
  private readonly maxB: Int16Array;
  private readonly minUse: Float32Array;
  private readonly maxUse: Float32Array;
  private readonly minWhite: Float32Array;
  private readonly stack: Int32Array;
  private readonly deferred: Float64Array;
  private bestLeaf = 0;
  private bestShell = 0;
  private bestScore = 0;
  private red = 0;
  private green = 0;
  private blue = 0;
  private useWeight = 0;
  private whiteWeight = 0;
  evaluated = 0;

  constructor(
    private readonly source: Uint32Array,
    private readonly target: Uint32Array,
    private readonly shift: number,
    private readonly analysis?: TransformImageAnalysis
  ) {
    const bucketFirst = new Map<number, number>();
    const codes = new Uint32Array(source.length);
    const order = new Uint32Array(source.length);
    this.order = order;
    for (let i = 0; i < source.length; i++) {
      const key = bucketKey(source[i], shift);
      if (!bucketFirst.has(key)) bucketFirst.set(key, i);
      order[i] = i;
      codes[i] = mortonCode(source[i]);
    }
    // Preserve the matcher's shell policy. Small, varied palettes search
    // across all shells. Large images and sparse palettes favor the closest one.
    this.useNearestShell = source.length >= 4096 || bucketFirst.size <= 128;
    const usefulness = analysis?.sourceUsefulnessByIndex;
    order.sort((a, b) => codes[a] - codes[b] || (usefulness ? usefulness[a] - usefulness[b] : 0) || a - b);

    let groupCount = 1;
    for (let i = 1; i < order.length; i++) {
      if (source[order[i - 1]] !== source[order[i]]) groupCount++;
    }
    const depth = Math.ceil(Math.log2(groupCount));
    this.stack = new Int32Array(depth + 1);
    this.deferred = new Float64Array(depth + 1);
    this.leafBase = 2 ** depth;
    const size = this.leafBase * 2;
    this.start = new Uint32Array(groupCount);
    this.end = new Uint32Array(groupCount);
    this.bucketOrder = new Uint32Array(groupCount);
    this.groupOrder = new Uint32Array(groupCount);
    this.minR = new Int16Array(size).fill(256);
    this.minG = new Int16Array(size).fill(256);
    this.minB = new Int16Array(size).fill(256);
    this.maxR = new Int16Array(size).fill(-1);
    this.maxG = new Int16Array(size).fill(-1);
    this.maxB = new Int16Array(size).fill(-1);
    this.minUse = new Float32Array(size).fill(1);
    this.maxUse = new Float32Array(size);
    this.minWhite = new Float32Array(size).fill(1);
    let offset = 0;
    for (let group = 0; group < groupCount; group++) {
      const node = this.leafBase + group;
      const first = order[offset];
      const rgb = source[first];
      let earliest = first;
      this.start[group] = offset++;
      while (offset < order.length && source[order[offset]] === rgb) {
        earliest = Math.min(earliest, order[offset++]);
      }
      this.end[group] = offset;
      this.bucketOrder[group] = bucketFirst.get(bucketKey(rgb, shift))!;
      this.groupOrder[group] = earliest;
      this.minR[node] = this.maxR[node] = (rgb >> 16) & 255;
      this.minG[node] = this.maxG[node] = (rgb >> 8) & 255;
      this.minB[node] = this.maxB[node] = rgb & 255;
      this.minUse[node] = usefulness?.[first] ?? 0.5;
      this.maxUse[node] = usefulness?.[order[offset - 1]] ?? 0.5;
      this.minWhite[node] = analysis?.sourceNearWhiteByIndex[first] ?? 0;
    }
    for (let node = this.leafBase - 1; node > 0; node--) this.refit(node);
  }

  private refit(node: number) {
    const a = node * 2;
    const b = a + 1;
    this.minR[node] = Math.min(this.minR[a], this.minR[b]);
    this.maxR[node] = Math.max(this.maxR[a], this.maxR[b]);
    this.minG[node] = Math.min(this.minG[a], this.minG[b]);
    this.maxG[node] = Math.max(this.maxG[a], this.maxG[b]);
    this.minB[node] = Math.min(this.minB[a], this.minB[b]);
    this.maxB[node] = Math.max(this.maxB[a], this.maxB[b]);
    this.minUse[node] = Math.min(this.minUse[a], this.minUse[b]);
    this.maxUse[node] = Math.max(this.maxUse[a], this.maxUse[b]);
    this.minWhite[node] = Math.min(this.minWhite[a], this.minWhite[b]);
  }

  private comesFirst(group: number, best: number) {
    if (this.useNearestShell) {
      const delta = this.bucketOrder[group] - this.bucketOrder[best];
      if (delta !== 0) return delta < 0;
    } else {
      const target = (this.red << 16) | (this.green << 8) | this.blue;
      const delta = shellOrder(this.source[this.groupOrder[group]], target, this.shift)
        - shellOrder(this.source[this.groupOrder[best]], target, this.shift);
      if (delta !== 0) return delta < 0;
    }
    return this.groupOrder[group] < this.groupOrder[best];
  }

  // A node cannot contain a closer shell than the nearest point of its box.
  // Bound the two red-mean terms separately and favor the best possible donor.
  // At a leaf every bound is exact. Only strict losers may be discarded.
  private visit(node: number) {
    const minR = this.minR[node];
    if (minR > 255) return Infinity;
    const maxR = this.maxR[node];
    const minG = this.minG[node];
    const maxG = this.maxG[node];
    const minB = this.minB[node];
    const maxB = this.maxB[node];
    const red = this.red;
    const green = this.green;
    const blue = this.blue;
    const shift = this.shift;
    const shell = this.useNearestShell ? Math.max(
      0, (minR >> shift) - (red >> shift), (red >> shift) - (maxR >> shift),
      (minG >> shift) - (green >> shift), (green >> shift) - (maxG >> shift),
      (minB >> shift) - (blue >> shift), (blue >> shift) - (maxB >> shift)
    ) : 0;
    if (shell > this.bestShell) return Infinity;
    const dr = Math.max(0, minR - red, red - maxR);
    const dg = Math.max(0, minG - green, green - maxG);
    const db = Math.max(0, minB - blue, blue - maxB);
    const distance = weightedRgbDistanceBound(dr, dg, db, (minR + red) >> 1, (maxR + red) >> 1);
    const score = distance + this.useWeight * (this.useWeight < 0 ? this.maxUse[node] : this.minUse[node])
      + this.whiteWeight * this.minWhite[node];
    if (node >= this.leafBase) this.evaluated++;
    if (shell === this.bestShell && score > this.bestScore) return Infinity;
    if (node >= this.leafBase) {
      const group = node - this.leafBase;
      const best = this.bestLeaf - this.leafBase;
      if (shell < this.bestShell || score < this.bestScore || this.comesFirst(group, best)) {
        this.bestLeaf = node;
        this.bestShell = shell;
        this.bestScore = score;
      }
      return Infinity;
    }
    // Keep shells disjoint. Exact candidate comparisons above use the original score.
    return shell * SHELL_WEIGHT + score;
  }

  take(targetIndex: number) {
    const rgb = this.target[targetIndex];
    this.red = (rgb >> 16) & 255;
    this.green = (rgb >> 8) & 255;
    this.blue = rgb & 255;
    const need = this.analysis?.targetNeedByIndex[targetIndex] ?? 0;
    const flat = (this.analysis?.targetNearWhiteByIndex[targetIndex] ?? 0) * (1 - need);
    this.useWeight = Math.fround(-need * SCORE_USEFULNESS_NEED + flat * SCORE_USEFULNESS_FLAT_BRIGHT);
    this.whiteWeight = Math.fround(need * SCORE_NEAR_WHITE_NEED);
    this.bestLeaf = 0;
    this.bestShell = Infinity;
    this.bestScore = Infinity;
    this.search();
    if (!this.bestLeaf) throw new TransformError('No unused pixels remained during matching.');
    return this.consume(this.bestLeaf);
  }

  // Depth-first branch and bound. Keep one pending sibling per level and
  // discard it as soon as a better leaf makes its bound unreachable.
  private search() {
    let count = 0;
    let node = 1;
    if (this.leafBase === 1) {
      this.visit(node);
      return;
    }
    while (true) {
      const a = node * 2;
      const b = a + 1;
      const left = this.visit(a);
      const right = this.visit(b);
      if (left < Infinity || right < Infinity) {
        if (left < Infinity && right < Infinity) {
          this.stack[count] = left <= right ? b : a;
          this.deferred[count++] = Math.max(left, right);
        }
        node = left <= right ? a : b;
        continue;
      }
      const cutoff = this.bestShell * SHELL_WEIGHT + this.bestScore;
      while (count > 0 && this.deferred[count - 1] > cutoff) count--;
      if (!count) break;
      node = this.stack[--count];
    }
  }

  private consume(node: number) {
    const group = node - this.leafBase;
    const offset = this.useWeight < 0 ? --this.end[group] : this.start[group]++;
    if (this.start[group] === this.end[group]) {
      this.minR[node] = this.minG[node] = this.minB[node] = 256;
      this.maxR[node] = this.maxG[node] = this.maxB[node] = -1;
      this.minUse[node] = this.minWhite[node] = 1;
      this.maxUse[node] = 0;
    } else if (this.analysis) {
      const use = this.analysis.sourceUsefulnessByIndex;
      this.minUse[node] = use[this.order[this.start[group]]];
      this.maxUse[node] = use[this.order[this.end[group] - 1]];
    }
    for (node >>= 1; node > 0; node >>= 1) this.refit(node);
    return this.order[offset];
  }
}

export function createMatchingSearchContext(
  sourcePacked: Uint32Array,
  targetPacked: Uint32Array,
  quantizationBits: number,
  analysis?: TransformImageAnalysis
): MatchingSearchContext {
  validateMatchingInputs(sourcePacked, targetPacked, quantizationBits);
  const shift = 8 - quantizationBits;
  return { sourcePacked, targetPacked, shift, analysis, donors: new DonorTree(sourcePacked, targetPacked, shift, analysis) };
}

export function resolveTargetOrder(targetLength: number, analysis?: TransformImageAnalysis) {
  const order = new Uint32Array(targetLength);
  for (let index = 0; index < targetLength; index++) order[index] = index;
  if (analysis) {
    const priority = analysis.targetPriorityByIndex;
    order.sort((left, right) => priority[right] - priority[left] || left - right);
  }
  return order;
}

export function findBestAvailableSourceIndex(context: MatchingSearchContext, targetIndex: number, used: Uint8Array) {
  let bestIndex = -1;
  let bestDistance = Infinity;
  for (let sourceIndex = 0; sourceIndex < context.sourcePacked.length; sourceIndex++) {
    if (used[sourceIndex]) continue;
    const distance = scoreCandidateDistance(context, sourceIndex, targetIndex);
    const { sourcePacked, targetPacked, shift } = context;
    if (distance < bestDistance || (distance === bestDistance &&
      shellOrder(sourcePacked[sourceIndex], targetPacked[targetIndex], shift) <
      shellOrder(sourcePacked[bestIndex], targetPacked[targetIndex], shift))) {
      bestDistance = distance;
      bestIndex = sourceIndex;
    }
  }
  return bestIndex;
}

// Counting sort by brightness. Shuffle ties deterministically so broad, flat
// target colors spread the available grays across the region instead of banding.
function brightnessOrder(pixels: Uint32Array) {
  const order = new Uint32Array(pixels.length);
  const levels = new Uint8Array(pixels.length);
  const offsets = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i++) {
    const rgb = pixels[i];
    levels[i] = luma(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
    offsets[levels[i]]++;
  }
  for (let i = 1; i < offsets.length; i++) offsets[i] += offsets[i - 1];
  for (let i = 0; i < pixels.length; i++) order[--offsets[levels[i]]] = i;
  let seed = 17;
  for (let level = 0; level < offsets.length; level++) {
    const start = offsets[level];
    const end = offsets[level + 1] ?? order.length;
    for (let i = end - 1; i > start; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = start + Math.floor(seed / 4294967296 * (i - start + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }
  }
  return order;
}

function rankImages(source: Uint32Array, target: Uint32Array, bits: number, analysis?: TransformImageAnalysis) {
  // With no source hue, RGB proximity can give saturated blue a lighter
  // donor than white. Pair the two brightness distributions directly.
  if (analysis && source.every(rgb => rgb === (rgb & 255) * 0x010101)) {
    validateMatchingInputs(source, target, bits);
    const order = brightnessOrder(source);
    let next = 0;
    return { donors: { take: () => order[next++], evaluated: order.length }, targetOrder: brightnessOrder(target) };
  }
  const { donors } = createMatchingSearchContext(source, target, bits, analysis);
  return { donors, targetOrder: resolveTargetOrder(target.length, analysis) };
}

function computePackedPixelAssignment(
  donors: Pick<DonorTree, 'take' | 'evaluated'>,
  targetOrder: Uint32Array,
  hooks?: TransformHooks
): PackedMatchComputation {
  const assignment = new Uint32Array(targetOrder.length);

  const assignStartedAt = nowMs();
  for (let orderedIndex = 0; orderedIndex < targetOrder.length; orderedIndex += 1) {
    if (hooks?.isCancelled?.()) {
      throw new TransformError('Transform cancelled.');
    }

    const targetIndex = targetOrder[orderedIndex];
    assignment[targetIndex] = donors.take(targetIndex);

    const completed = orderedIndex + 1;
    if (completed === targetOrder.length || completed % PROGRESS_REPORT_INTERVAL === 0) {
      hooks?.onProgress?.(completed, targetOrder.length);
      hooks?.onStageProgress?.(
        'assigning',
        completed / targetOrder.length,
        `Assigning donors… ${completed}/${targetOrder.length}`
      );
    }
  }
  const assignMs = nowMs() - assignStartedAt;

  return {
    assignment,
    matcherStats: {
      fallbackCount: 0,
      shortlistHitRate: 1,
      shortlistHitCount: targetOrder.length,
      shortlistRequestCount: targetOrder.length,
      evaluatedCandidateCount: donors.evaluated,
      evaluatedGroupCount: donors.evaluated,
      averageGroupsPerTarget: donors.evaluated / targetOrder.length
    },
    assignMs
  };
}

export function matchPackedPixels(
  sourcePacked: Uint32Array,
  targetPacked: Uint32Array,
  quantizationBits: number,
  hooks?: TransformHooks,
  analysis?: TransformImageAnalysis
) {
  const { donors, targetOrder } = rankImages(sourcePacked, targetPacked, quantizationBits, analysis);
  return computePackedPixelAssignment(donors, targetOrder, hooks).assignment;
}

export function buildResultPixels(source: PreparedImageData, assignment: Uint32Array) {
  const result = new Uint8ClampedArray(source.pixels.length);
  for (let targetIndex = 0; targetIndex < assignment.length; targetIndex += 1) {
    const sourceOffset = assignment[targetIndex] * 4;
    const targetOffset = targetIndex * 4;
    result[targetOffset] = source.pixels[sourceOffset];
    result[targetOffset + 1] = source.pixels[sourceOffset + 1];
    result[targetOffset + 2] = source.pixels[sourceOffset + 2];
    result[targetOffset + 3] = 255;
  }
  return result;
}

export function transformPreparedImages(
  source: PreparedImageData,
  target: PreparedImageData,
  quantizationBits: number,
  hooks?: TransformHooks
): TransformComputationResult {
  if (source.width !== target.width || source.height !== target.height) {
    throw new TransformDimensionMismatchError(source, target);
  }

  const totalStartedAt = nowMs();
  hooks?.onStageProgress?.('analyzing', 0, 'Analyzing image structure…');
  const analyzeStartedAt = nowMs();
  const analysis = analyzeTransformImages(source, target, quantizationBits);
  const analyzeMs = nowMs() - analyzeStartedAt;
  hooks?.onStageProgress?.('analyzing', 1, 'Image analysis complete.');

  const sourcePacked = packRgbPixels(source.pixels);
  const targetPacked = packRgbPixels(target.pixels);
  hooks?.onStageProgress?.('ranking', 0, 'Prioritizing target regions…');
  const rankStartedAt = nowMs();
  const { donors, targetOrder } = rankImages(sourcePacked, targetPacked, quantizationBits, analysis);
  const rankMs = nowMs() - rankStartedAt;
  hooks?.onStageProgress?.('ranking', 1, 'Target prioritization complete.');
  const packedMatch = computePackedPixelAssignment(donors, targetOrder, hooks);
  hooks?.onStageProgress?.('assigning', 1, 'Donor assignment complete.');

  const timingsMs: TransformStageTimingsMs = {
    decode: 0,
    analyze: analyzeMs,
    rank: rankMs,
    assign: packedMatch.assignMs,
    total: nowMs() - totalStartedAt
  };

  return {
    source,
    target,
    assignment: packedMatch.assignment,
    analysis,
    pixelCount: packedMatch.assignment.length,
    timingsMs,
    matcherStrategy: 'single-optimized',
    matcherStats: packedMatch.matcherStats,
    workerCount: 1
  };
}
