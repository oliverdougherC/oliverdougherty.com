import { resolveAudioPlaybackButtonLabel } from '@utilities/audioFourierUiState';

describe('audio playback UI state', () => {
  it('resolves play, pause, and replay labels from playback state', () => {
    expect(
      resolveAudioPlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isPlaying: false,
        isComplete: false,
      })
    ).toBe('Play');

    expect(
      resolveAudioPlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isPlaying: true,
        isComplete: false,
      })
    ).toBe('Pause');

    expect(
      resolveAudioPlaybackButtonLabel({
        hasResult: true,
        isProcessing: false,
        isPlaying: false,
        isComplete: true,
      })
    ).toBe('Replay');
  });
});
