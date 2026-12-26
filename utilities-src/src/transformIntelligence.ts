import type { PreparedImageData } from './types';

export interface TransformImageAnalysis {
  sourceUsefulnessByIndex: Float32Array;
  sourceNearWhiteByIndex: Float32Array;
  targetNeedByIndex: Float32Array;
  targetNearWhiteByIndex: Float32Array;
  targetPriorityByIndex: Float32Array;
}

import { clamp } from './math';

function quantizeColorKey(red: number, green: number, blue: number, shift: number) {
  return ((red >> shift) << 16) | ((green >> shift) << 8) | (blue >> shift);
}

// Integer approximation of BT.601 luma on 8-bit RGB.
export function luma(red: number, green: number, blue: number) {
  return (77 * red + 150 * green + 29 * blue + 128) >> 8;
}

function channelDistance(left: number, right: number) {
  return Math.abs(left - right) / 255;
}

function computeNearWhite(red: number, green: number, blue: number) {
  const brightness = (red + green + blue) / (255 * 3);
  const chroma = (Math.max(red, green, blue) - Math.min(red, green, blue)) / 255;
  return clamp(((brightness - 0.84) / 0.16) * (1 - chroma * 0.65), 0, 1);
}

function computeLocalContrast(pixels: Uint8ClampedArray, width: number, height: number) {
  const localContrastByIndex = new Float32Array(width * height);
  const rowStride = width * 4;

  if (width < 2 || height < 2) {
    return localContrastByIndex;
  }

  for (let y = 1; y < height - 1; y += 1) {
    const rowBaseOffset = y * rowStride;
    const aboveRowOffset = rowBaseOffset - rowStride;
    const belowRowOffset = rowBaseOffset + rowStride;

    for (let x = 1; x < width - 1; x += 1) {
      const offset = rowBaseOffset + x * 4;
      const pixelIndex = y * width + x;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      const contrast =
        (channelDistance(red, pixels[offset - 4]) +
          channelDistance(green, pixels[offset - 3]) +
          channelDistance(blue, pixels[offset - 2])) /
          3 +
        (channelDistance(red, pixels[offset + 4]) +
          channelDistance(green, pixels[offset + 5]) +
          channelDistance(blue, pixels[offset + 6])) /
          3 +
        (channelDistance(red, pixels[aboveRowOffset + x * 4]) +
          channelDistance(green, pixels[aboveRowOffset + x * 4 + 1]) +
          channelDistance(blue, pixels[aboveRowOffset + x * 4 + 2])) /
          3 +
        (channelDistance(red, pixels[belowRowOffset + x * 4]) +
          channelDistance(green, pixels[belowRowOffset + x * 4 + 1]) +
          channelDistance(blue, pixels[belowRowOffset + x * 4 + 2])) /
          3;
      localContrastByIndex[pixelIndex] = contrast / 4;
    }
  }

  for (let x = 1; x < width - 1; x += 1) {
    const pixelIndex = x;
    const offset = x * 4;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const contrast =
      (channelDistance(red, pixels[offset - 4]) +
        channelDistance(green, pixels[offset - 3]) +
        channelDistance(blue, pixels[offset - 2])) /
        3 +
      (channelDistance(red, pixels[offset + 4]) +
        channelDistance(green, pixels[offset + 5]) +
        channelDistance(blue, pixels[offset + 6])) /
        3 +
      (channelDistance(red, pixels[rowStride + x * 4]) +
        channelDistance(green, pixels[rowStride + x * 4 + 1]) +
        channelDistance(blue, pixels[rowStride + x * 4 + 2])) /
        3;
    localContrastByIndex[pixelIndex] = contrast / 3;
  }

  for (let x = 1; x < width - 1; x += 1) {
    const y = height - 1;
    const pixelIndex = y * width + x;
    const offset = y * rowStride + x * 4;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const contrast =
      (channelDistance(red, pixels[offset - 4]) +
        channelDistance(green, pixels[offset - 3]) +
        channelDistance(blue, pixels[offset - 2])) /
        3 +
      (channelDistance(red, pixels[offset + 4]) +
        channelDistance(green, pixels[offset + 5]) +
        channelDistance(blue, pixels[offset + 6])) /
        3 +
      (channelDistance(red, pixels[offset - rowStride]) +
        channelDistance(green, pixels[offset - rowStride + 1]) +
        channelDistance(blue, pixels[offset - rowStride + 2])) /
        3;
    localContrastByIndex[pixelIndex] = contrast / 3;
  }

  for (let y = 1; y < height - 1; y += 1) {
    const pixelIndex = y * width;
    const offset = y * rowStride;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const contrast =
      (channelDistance(red, pixels[offset + 4]) +
        channelDistance(green, pixels[offset + 5]) +
        channelDistance(blue, pixels[offset + 6])) /
        3 +
      (channelDistance(red, pixels[offset - rowStride]) +
        channelDistance(green, pixels[offset - rowStride + 1]) +
        channelDistance(blue, pixels[offset - rowStride + 2])) /
        3 +
      (channelDistance(red, pixels[offset + rowStride]) +
        channelDistance(green, pixels[offset + rowStride + 1]) +
        channelDistance(blue, pixels[offset + rowStride + 2])) /
        3;
    localContrastByIndex[pixelIndex] = contrast / 3;
  }

  for (let y = 1; y < height - 1; y += 1) {
    const x = width - 1;
    const pixelIndex = y * width + x;
    const offset = y * rowStride + x * 4;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const contrast =
      (channelDistance(red, pixels[offset - 4]) +
        channelDistance(green, pixels[offset - 3]) +
        channelDistance(blue, pixels[offset - 2])) /
        3 +
      (channelDistance(red, pixels[offset - rowStride]) +
        channelDistance(green, pixels[offset - rowStride + 1]) +
        channelDistance(blue, pixels[offset - rowStride + 2])) /
        3 +
      (channelDistance(red, pixels[offset + rowStride]) +
        channelDistance(green, pixels[offset + rowStride + 1]) +
        channelDistance(blue, pixels[offset + rowStride + 2])) /
        3;
    localContrastByIndex[pixelIndex] = contrast / 3;
  }

  const tlPixelIndex = 0;
  const tlOffset = 0;
  localContrastByIndex[tlPixelIndex] =
    ((channelDistance(pixels[tlOffset], pixels[tlOffset + 4]) +
      channelDistance(pixels[tlOffset + 1], pixels[tlOffset + 5]) +
      channelDistance(pixels[tlOffset + 2], pixels[tlOffset + 6])) /
      3 +
      (channelDistance(pixels[tlOffset], pixels[rowStride]) +
        channelDistance(pixels[tlOffset + 1], pixels[rowStride + 1]) +
        channelDistance(pixels[tlOffset + 2], pixels[rowStride + 2])) /
        3) /
      2;

  const trX = width - 1;
  const trOffset = trX * 4;
  localContrastByIndex[trX] =
    ((channelDistance(pixels[trOffset], pixels[trOffset - 4]) +
      channelDistance(pixels[trOffset + 1], pixels[trOffset - 3]) +
      channelDistance(pixels[trOffset + 2], pixels[trOffset - 2])) /
      3 +
      (channelDistance(pixels[trOffset], pixels[rowStride + trX * 4]) +
        channelDistance(pixels[trOffset + 1], pixels[rowStride + trX * 4 + 1]) +
        channelDistance(pixels[trOffset + 2], pixels[rowStride + trX * 4 + 2])) /
        3) /
      2;

  const blY = height - 1;
  const blOffset = blY * rowStride;
  localContrastByIndex[blY * width] =
    ((channelDistance(pixels[blOffset], pixels[blOffset + 4]) +
      channelDistance(pixels[blOffset + 1], pixels[blOffset + 5]) +
      channelDistance(pixels[blOffset + 2], pixels[blOffset + 6])) /
      3 +
      (channelDistance(pixels[blOffset], pixels[blOffset - rowStride]) +
        channelDistance(pixels[blOffset + 1], pixels[blOffset - rowStride + 1]) +
        channelDistance(pixels[blOffset + 2], pixels[blOffset - rowStride + 2])) /
        3) /
      2;

  const brY = height - 1;
  const brX = width - 1;
  const brOffset = brY * rowStride + brX * 4;
  localContrastByIndex[brY * width + brX] =
    ((channelDistance(pixels[brOffset], pixels[brOffset - 4]) +
      channelDistance(pixels[brOffset + 1], pixels[brOffset - 3]) +
      channelDistance(pixels[brOffset + 2], pixels[brOffset - 2])) /
      3 +
      (channelDistance(pixels[brOffset], pixels[brOffset - rowStride]) +
        channelDistance(pixels[brOffset + 1], pixels[brOffset - rowStride + 1]) +
        channelDistance(pixels[brOffset + 2], pixels[brOffset - rowStride + 2])) /
        3) /
      2;

  return localContrastByIndex;
}

function buildSourceBucketCounts(source: PreparedImageData, quantizationBits: number) {
  const shift = 8 - quantizationBits;
  const counts = new Map<number, number>();

  for (let pixelIndex = 0; pixelIndex < source.width * source.height; pixelIndex += 1) {
    const offset = pixelIndex * 4;
    const key = quantizeColorKey(
      source.pixels[offset],
      source.pixels[offset + 1],
      source.pixels[offset + 2],
      shift
    );
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return { counts, shift };
}

export function weightedRgbDistanceFromChannels(
  leftRed: number,
  leftGreen: number,
  leftBlue: number,
  rightRed: number,
  rightGreen: number,
  rightBlue: number
) {
  const redMean = (leftRed + rightRed) >> 1;
  return weightedRgbDistanceBound(leftRed - rightRed, leftGreen - rightGreen, leftBlue - rightBlue, redMean, redMean);
}

// The red weight increases with mean red, while the blue weight decreases.
// Equal endpoints give the exact distance for one color.
export function weightedRgbDistanceBound(
  deltaRed: number, deltaGreen: number, deltaBlue: number, minRedMean: number, maxRedMean: number
) {
  return (
    (((512 + minRedMean) * deltaRed * deltaRed) >> 8) +
    4 * deltaGreen * deltaGreen +
    (((767 - maxRedMean) * deltaBlue * deltaBlue) >> 8)
  );
}

export function weightedRgbDistance(left: number, right: number) {
  return weightedRgbDistanceFromChannels(
    (left >> 16) & 0xff,
    (left >> 8) & 0xff,
    left & 0xff,
    (right >> 16) & 0xff,
    (right >> 8) & 0xff,
    right & 0xff
  );
}

export function analyzeTransformImages(
  source: PreparedImageData,
  target: PreparedImageData,
  quantizationBits: number
): TransformImageAnalysis {
  const sourceBucketCounts = buildSourceBucketCounts(source, quantizationBits);
  const sourceContrastByIndex = computeLocalContrast(source.pixels, source.width, source.height);
  const targetContrastByIndex = computeLocalContrast(target.pixels, target.width, target.height);
  const sourceUsefulnessByIndex = new Float32Array(source.width * source.height);
  const sourceNearWhiteByIndex = new Float32Array(source.width * source.height);
  const targetNeedByIndex = new Float32Array(target.width * target.height);
  const targetNearWhiteByIndex = new Float32Array(target.width * target.height);
  const targetPriorityByIndex = new Float32Array(target.width * target.height);

  for (let pixelIndex = 0; pixelIndex < sourceUsefulnessByIndex.length; pixelIndex += 1) {
    const offset = pixelIndex * 4;
    const red = source.pixels[offset];
    const green = source.pixels[offset + 1];
    const blue = source.pixels[offset + 2];
    const nearWhite = computeNearWhite(red, green, blue);
    const bucketKey = quantizeColorKey(red, green, blue, sourceBucketCounts.shift);
    const bucketFrequency = (sourceBucketCounts.counts.get(bucketKey) ?? 1) / sourceUsefulnessByIndex.length;
    const rarity = 1 - Math.sqrt(bucketFrequency);
    let usefulness = clamp(
      sourceContrastByIndex[pixelIndex] * 0.42 + rarity * 0.34 + (1 - nearWhite) * 0.24,
      0.02,
      1
    );

    if (nearWhite > 0.96 && sourceContrastByIndex[pixelIndex] < 0.05) {
      usefulness *= 0.12;
    } else if (nearWhite > 0.82) {
      usefulness *= 0.4;
    }

    sourceNearWhiteByIndex[pixelIndex] = nearWhite;
    sourceUsefulnessByIndex[pixelIndex] = clamp(usefulness, 0.02, 1);
  }

  for (let pixelIndex = 0; pixelIndex < targetNeedByIndex.length; pixelIndex += 1) {
    const offset = pixelIndex * 4;
    const red = target.pixels[offset];
    const green = target.pixels[offset + 1];
    const blue = target.pixels[offset + 2];
    const nearWhite = computeNearWhite(red, green, blue);
    let need = clamp((1 - nearWhite) * 0.28 + targetContrastByIndex[pixelIndex] * 0.72, 0, 1);

    if (nearWhite > 0.86 && targetContrastByIndex[pixelIndex] < 0.08) {
      need *= 0.18;
    }

    targetNearWhiteByIndex[pixelIndex] = nearWhite;
    targetNeedByIndex[pixelIndex] = need;
    targetPriorityByIndex[pixelIndex] = need * 0.82 + (1 - nearWhite) * 0.18;
  }

  return {
    sourceUsefulnessByIndex,
    sourceNearWhiteByIndex,
    targetNeedByIndex,
    targetNearWhiteByIndex,
    targetPriorityByIndex
  };
}
