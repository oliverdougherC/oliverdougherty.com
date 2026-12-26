import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import { DEMOS } from '@utilities/uiState';
import { PRECOMPUTED_BUILT_IN_TRANSFORM_ASSETS } from '@utilities/builtInTransformAssets';
import { buildBuiltInTransformCacheKey, hydratePrecomputedBuiltInTransform } from '@utilities/transformCache';
import { getPreset } from '@utilities/presets';
import { resolveOutputDimensions } from '@utilities/transformCore';
import { coverCrop } from '@utilities/imageGeometry';

const photoKeys = ['photo-340-5822', 'photo-610-keef', 'photo-474-lucki'];

it('keeps the three numbered buttons and the shipped forward-only caches in sync', async () => {
  const document = new JSDOM(readFileSync('pages/utilities/index.html', 'utf8')).window.document;
  const controls = [...document.querySelectorAll<HTMLButtonElement>('[data-demo-key]')];
  expect(controls.map(el => el.dataset.demoKey)).toEqual(photoKeys);
  expect(controls.map(el => el.dataset.demoKey)).toEqual(Object.keys(DEMOS));
  expect(controls.filter(el => el.getAttribute('aria-pressed') === 'true').map(el => el.dataset.demoKey)).toEqual([photoKeys[0]]);
  expect(controls.map(el => el.textContent?.trim())).toEqual(['1', '2', '3']);
  expect(controls.map(el => el.getAttribute('aria-label'))).toEqual(['Preset 1', 'Preset 2', 'Preset 3']);
  expect(document.getElementById('transformPreset')).toBeNull();
  expect(document.getElementById('transformPairMenu')).toBeNull();
  expect(Object.keys(PRECOMPUTED_BUILT_IN_TRANSFORM_ASSETS)).toHaveLength(controls.length);
  for (const control of controls) {
    const id = control.dataset.demoKey!;
    const { source, target } = DEMOS[id];
    const [a, b] = await Promise.all([source, target].map(img => sharp(path.resolve('pages/utilities', img.url!)).metadata()));
    expect(a.width * b.height).toBe(b.width * a.height);
    expect(a.exif).toBeUndefined();
    const preset = getPreset('balanced');
    const key = buildBuiltInTransformCacheKey(source, target, preset.id)!;
    const file = id + '-balanced.json';
    expect(PRECOMPUTED_BUILT_IN_TRANSFORM_ASSETS[key]).toContain(file);
    expect(PRECOMPUTED_BUILT_IN_TRANSFORM_ASSETS[buildBuiltInTransformCacheKey(target, source, preset.id)!]).toBeUndefined();
    const json = JSON.parse(readFileSync('utilities-src/src/data/precomputed-transforms/' + file, 'utf8'));
    const { metadata } = hydratePrecomputedBuiltInTransform(json, key);
    const size = resolveOutputDimensions(b.width, b.height, preset.maxDimension);
    expect(metadata).toMatchObject({
      outputWidth: size.width, outputHeight: size.height, pixelCount: size.width * size.height,
      sourceOriginalWidth: a.width, sourceOriginalHeight: a.height, targetOriginalWidth: b.width,
      targetOriginalHeight: b.height, presetId: preset.id, quantizationBits: preset.quantizationBits
    });
  }
});

it('centers landscape, portrait and extreme uploads without stretching', () => {
  expect(coverCrop(900, 300, 100, 200)).toEqual({ x: 375, y: 0, width: 150, height: 300 });
  expect(coverCrop(300, 900, 200, 100)).toEqual({ x: 0, y: 375, width: 300, height: 150 });
  expect(coverCrop(500, 500, 200, 200)).toEqual({ x: 0, y: 0, width: 500, height: 500 });
  expect(coverCrop(8000, 1, 1, 100).width).toBeCloseTo(0.01);
});
