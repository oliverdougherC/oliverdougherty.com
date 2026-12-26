import { analyzeTransformImages, luma, type TransformImageAnalysis } from './transformIntelligence';
import type { PreparedImageData } from './types';

export interface TransformRenderPlan {
  finalPixels: Uint8ClampedArray;
  tintStrengthByTarget: Float32Array;
  cheatedTargetPixels: Uint8Array;
}

const MAX_BLEND = 0.16;
const MAX_CHANNEL_CHANGE = 32;

export function buildTransformRenderPlan(
  source: PreparedImageData,
  target: PreparedImageData,
  assignment: Uint32Array,
  quantizationBits: number,
  analysis: TransformImageAnalysis = analyzeTransformImages(source, target, quantizationBits)
): TransformRenderPlan {
  const finalPixels = new Uint8ClampedArray(target.pixels.length);
  const tintStrengthByTarget = new Float32Array(assignment.length);
  const cheatedTargetPixels = new Uint8Array(assignment.length);

  for (let i = 0; i < assignment.length; i++) {
    const from = assignment[i] * 4;
    const to = i * 4;
    const r = source.pixels[from], g = source.pixels[from + 1], b = source.pixels[from + 2];
    const tr = target.pixels[to], tg = target.pixels[to + 1], tb = target.pixels[to + 2];

    // Preserve target brightness, but only borrow as much color as the donor
    // already has. Black, white and gray can change tone without gaining a hue.
    const donorRange = Math.max(r, g, b) - Math.min(r, g, b);
    const targetRange = Math.max(tr, tg, tb) - Math.min(tr, tg, tb);
    const chroma = targetRange > donorRange ? donorRange / targetRange : 1;
    const gray = luma(tr, tg, tb) * (1 - chroma);
    const dr = gray + tr * chroma - r;
    const dg = gray + tg * chroma - g;
    const db = gray + tb * chroma - b;
    const gap = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));

    // Leave close matches alone. Reserve the strongest correction for edges,
    // with an absolute limit even on opposite ends of the brightness scale.
    const strength = gap <= 6 ? 0 : Math.min(
      (0.12 + (MAX_BLEND - 0.12) * analysis.targetNeedByIndex[i]) * Math.min(1, (gap - 6) / 48),
      MAX_CHANNEL_CHANGE / gap
    );
    tintStrengthByTarget[i] = strength;
    cheatedTargetPixels[i] = strength > 0.08 ? 1 : 0;
    finalPixels[to] = Math.round(r + dr * strength);
    finalPixels[to + 1] = Math.round(g + dg * strength);
    finalPixels[to + 2] = Math.round(b + db * strength);
    finalPixels[to + 3] = 255;
  }

  return { finalPixels, tintStrengthByTarget, cheatedTargetPixels };
}
