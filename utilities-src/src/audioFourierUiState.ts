export function resolveAudioPlaybackButtonLabel(options: {
  hasResult: boolean;
  isProcessing: boolean;
  isPlaying: boolean;
  isComplete: boolean;
}) {
  if (options.isPlaying) {
    return 'Pause';
  }

  if (!options.hasResult || options.isProcessing) {
    return 'Play';
  }

  if (options.isComplete) {
    return 'Replay';
  }

  return 'Play';
}
