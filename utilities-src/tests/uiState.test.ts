import { DEMOS, resolvePlaybackButtonLabel } from '@utilities/uiState';

describe('utilities UI state', () => {
  it.each([
    ['photo-340-5822', 'Squirrel', 'squirrel.webp', 'Lightning', 'lightning.webp'],
    ['photo-610-keef', 'Falls', 'falls.webp', 'Keef', 'keef.jpeg'],
    ['photo-474-lucki', 'Lighthouse', 'lighthouse.webp', 'Lucki', 'lucki.jpeg']
  ])('maps %s to the requested photos in order', (key, source, sourceFile, target, targetFile) => {
    const base = '../../assets/utilities/image-transform/';
    expect(DEMOS[key]).toMatchObject({
      source: { label: source, url: base + sourceFile },
      target: { label: target, url: base + targetFile }
    });
  });

  it('switches the primary transport button from play to replay after motion has begun', () => {
    expect(
      resolvePlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isAnimating: false,
        reducedMotion: false,
        animationElapsedMs: 0
      })
    ).toBe('Play');

    expect(
      resolvePlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isAnimating: false,
        reducedMotion: false,
        animationElapsedMs: 1
      })
    ).toBe('Replay');

    expect(
      resolvePlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isAnimating: false,
        reducedMotion: false,
        animationElapsedMs: 3200
      })
    ).toBe('Replay');
  });
});
