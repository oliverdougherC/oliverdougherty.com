import { DEMOS } from './uiState';
import { buildBuiltInTransformCacheKey } from './transformCache';

// Keep literal URLs so Vite emits immutable files without importing their data.
const caches: Record<string, string> = {
  'photo-340-5822': new URL('./data/precomputed-transforms/photo-340-5822-balanced.json', import.meta.url).href,
  'photo-610-keef': new URL('./data/precomputed-transforms/photo-610-keef-balanced.json', import.meta.url).href,
  'photo-474-lucki': new URL('./data/precomputed-transforms/photo-474-lucki-balanced.json', import.meta.url).href
};

export const PRECOMPUTED_BUILT_IN_TRANSFORM_ASSETS: Record<string, string> = Object.fromEntries(
  Object.entries(caches).map(([id, url]) => {
    const { source, target } = DEMOS[id];
    return [buildBuiltInTransformCacheKey(source, target, 'balanced')!, url];
  })
);
