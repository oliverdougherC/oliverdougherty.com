import type { TransformPreset } from './types';

export interface TransformAnimationInput {
  width: number;
  height: number;
  sourcePixels: Uint8ClampedArray;
  finalPixels: Uint8ClampedArray;
  assignment: Uint32Array;
  tintStrengthByTarget: Float32Array;
  cheatedTargetPixels: Uint8Array;
  preset: TransformPreset;
}

export interface TransformAnimationState {
  width: number;
  height: number;
  sourcePixels: Uint8ClampedArray;
  finalPixels: Uint8ClampedArray;
  targetIndexBySource: Uint32Array;
  drawPriorityBySource: Float64Array;
  positionPriorityScratch: Float32Array;
  sourceXBySource: Uint16Array;
  sourceYBySource: Uint16Array;
  targetXBySource: Uint16Array;
  targetYBySource: Uint16Array;
}

import { clamp } from './math';

const STATIONARY_PIXEL_PRIORITY = 4;
const DISTANCE_PRIORITY_OFFSET = 1;
const TINT_PRIORITY_WEIGHT = 0.01;
const STABLE_TIE_BREAKER_SCALE = 1_000_000;

function easeInOutCubic(value: number) {
  return value < 0.5 ? 4 * value * value * value : 1 - Math.pow(-2 * value + 2, 3) / 2;
}

function smoothstep(value: number, start: number, end: number) {
  if (start === end) {
    return value >= end ? 1 : 0;
  }

  const normalized = clamp((value - start) / (end - start), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

function buildTargetIndexBySource(assignment: Uint32Array) {
  const targetIndexBySource = new Uint32Array(assignment.length);

  for (let targetIndex = 0; targetIndex < assignment.length; targetIndex += 1) {
    targetIndexBySource[assignment[targetIndex]] = targetIndex;
  }

  return targetIndexBySource;
}

function mixChannel(sourceValue: number, finalValue: number, tintPhase: number) {
  return Math.round(sourceValue + (finalValue - sourceValue) * tintPhase);
}

export function createTransformAnimationState(input: TransformAnimationInput): TransformAnimationState {
  const targetIndexBySource = buildTargetIndexBySource(input.assignment);
  const drawPriorityBySource = new Float64Array(targetIndexBySource.length);
  const sourceXBySource = new Uint16Array(targetIndexBySource.length);
  const sourceYBySource = new Uint16Array(targetIndexBySource.length);
  const targetXBySource = new Uint16Array(targetIndexBySource.length);
  const targetYBySource = new Uint16Array(targetIndexBySource.length);

  for (let sourceIndex = 0; sourceIndex < targetIndexBySource.length; sourceIndex += 1) {
    const targetIndex = targetIndexBySource[sourceIndex];
    sourceXBySource[sourceIndex] = sourceIndex % input.width;
    sourceYBySource[sourceIndex] = Math.floor(sourceIndex / input.width);
    targetXBySource[sourceIndex] = targetIndex % input.width;
    targetYBySource[sourceIndex] = Math.floor(targetIndex / input.width);

    // Travel distance and tie breaking never change when scrubbing or replaying.
    const travelDistance = Math.abs(targetXBySource[sourceIndex] - sourceXBySource[sourceIndex])
      + Math.abs(targetYBySource[sourceIndex] - sourceYBySource[sourceIndex]);
    drawPriorityBySource[sourceIndex] =
      (sourceIndex === targetIndex ? STATIONARY_PIXEL_PRIORITY : 0) +
      DISTANCE_PRIORITY_OFFSET / (travelDistance + 1) +
      input.tintStrengthByTarget[targetIndex] * TINT_PRIORITY_WEIGHT +
      sourceIndex / (targetIndexBySource.length * STABLE_TIE_BREAKER_SCALE);
  }

  return {
    width: input.width,
    height: input.height,
    sourcePixels: input.sourcePixels,
    finalPixels: input.finalPixels,
    targetIndexBySource,
    drawPriorityBySource,
    positionPriorityScratch: new Float32Array(input.assignment.length),
    sourceXBySource,
    sourceYBySource,
    targetXBySource,
    targetYBySource
  };
}

export function renderTransformAnimationPixels(
  state: TransformAnimationState,
  phase: number,
  destination: Uint8ClampedArray<ArrayBufferLike>
) {
  if (destination.length !== state.finalPixels.length) {
    throw new Error('Animation destination buffer must match the final pixel buffer length.');
  }

  const resolvedPhase = clamp(phase, 0, 1);

  if (resolvedPhase <= 0) {
    destination.set(state.sourcePixels);
    return destination;
  }

  if (resolvedPhase >= 1) {
    destination.set(state.finalPixels);
    return destination;
  }

  destination.fill(0);
  state.positionPriorityScratch.fill(-1);

  const easedPhase = easeInOutCubic(resolvedPhase);
  // The render plan has already applied the donor-specific tint to finalPixels.
  const tintPhase = smoothstep(resolvedPhase, 0.28, 1);

  for (let sourceIndex = 0; sourceIndex < state.targetIndexBySource.length; sourceIndex += 1) {
    const targetIndex = state.targetIndexBySource[sourceIndex];
    const sourceX = state.sourceXBySource[sourceIndex];
    const sourceY = state.sourceYBySource[sourceIndex];
    const targetX = state.targetXBySource[sourceIndex];
    const targetY = state.targetYBySource[sourceIndex];
    const currentX = Math.round(sourceX + (targetX - sourceX) * easedPhase);
    const currentY = Math.round(sourceY + (targetY - sourceY) * easedPhase);
    // The eased phase is in [0, 1], so both coordinates stay within the image.
    const destinationIndex = currentY * state.width + currentX;
    const drawPriority = state.drawPriorityBySource[sourceIndex];

    if (drawPriority < state.positionPriorityScratch[destinationIndex]) {
      continue;
    }

    state.positionPriorityScratch[destinationIndex] = drawPriority;

    const sourceOffset = sourceIndex * 4;
    const targetOffset = targetIndex * 4;
    const writeOffset = destinationIndex * 4;

    destination[writeOffset] = mixChannel(state.sourcePixels[sourceOffset], state.finalPixels[targetOffset], tintPhase);
    destination[writeOffset + 1] = mixChannel(
      state.sourcePixels[sourceOffset + 1],
      state.finalPixels[targetOffset + 1],
      tintPhase
    );
    destination[writeOffset + 2] = mixChannel(
      state.sourcePixels[sourceOffset + 2],
      state.finalPixels[targetOffset + 2],
      tintPhase
    );
    destination[writeOffset + 3] = 255;
  }

  return destination;
}
