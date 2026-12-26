export type SelectionKind = 'source' | 'target';
export type StateKind = 'idle' | 'processing' | 'ready' | 'paused' | 'animating' | 'complete' | 'error';

export interface ImageSelection {
  kind: 'file' | 'demo';
  label: string;
  file?: File;
  url?: string;
}

export const TRANSFORM_DEMO_ASSET_URLS = {
  lucki: '../../assets/utilities/image-transform/lucki.jpeg',
  keef: '../../assets/utilities/image-transform/keef.jpeg',
  squirrel: '../../assets/utilities/image-transform/squirrel.webp',
  lightning: '../../assets/utilities/image-transform/lightning.webp',
  falls: '../../assets/utilities/image-transform/falls.webp',
  lighthouse: '../../assets/utilities/image-transform/lighthouse.webp'
} as const;

export const DEMOS: Record<string, { source: ImageSelection; target: ImageSelection }> = {
  'photo-340-5822': {
    source: { kind: 'demo', label: 'Squirrel', url: TRANSFORM_DEMO_ASSET_URLS.squirrel },
    target: { kind: 'demo', label: 'Lightning', url: TRANSFORM_DEMO_ASSET_URLS.lightning }
  },
  'photo-610-keef': {
    source: { kind: 'demo', label: 'Falls', url: TRANSFORM_DEMO_ASSET_URLS.falls },
    target: { kind: 'demo', label: 'Keef', url: TRANSFORM_DEMO_ASSET_URLS.keef }
  },
  'photo-474-lucki': {
    source: { kind: 'demo', label: 'Lighthouse', url: TRANSFORM_DEMO_ASSET_URLS.lighthouse },
    target: { kind: 'demo', label: 'Lucki', url: TRANSFORM_DEMO_ASSET_URLS.lucki }
  }
};

export function resolvePlaybackButtonLabel(options: {
  hasResult: boolean;
  isProcessing: boolean;
  isAnimating: boolean;
  reducedMotion: boolean;
  animationElapsedMs: number;
}) {
  if (
    !options.hasResult ||
    options.isProcessing ||
    options.isAnimating ||
    options.reducedMotion ||
    options.animationElapsedMs <= 0
  ) {
    return 'Play';
  }

  return 'Replay';
}
