import { coverCrop } from './imageGeometry';

// Two small ordered-dither prints. Scatter the inner edges into the gap so
// the idle view illustrates pixel movement without running the matcher.
const threshold = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function drawTransformPrint(canvas: HTMLCanvasElement, source: HTMLImageElement, target: HTMLImageElement) {
  const output = canvas.getContext('2d');
  const sample = document.createElement('canvas');
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context || !output) return;
  const side = canvas.height;
  const ratio = target.naturalWidth / target.naturalHeight;
  const width = sample.width = Math.max(1, Math.round(side * Math.min(1, ratio)));
  const height = sample.height = Math.max(1, Math.round(side / Math.max(1, ratio)));
  const gap = canvas.width - 2 * width;
  output.clearRect(0, 0, canvas.width, canvas.height);
  // Keep each pair's grain stable across swaps and redraws.
  let seed = 17;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  for (const image of [source, target]) {
    const crop = coverCrop(image.naturalWidth, image.naturalHeight, width, height);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    const left = image === source;
    output.fillStyle = left ? '#111111' : '#7050c0';
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const light = (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11) / 255;
        if (light > (threshold[(y % 4) * 4 + x % 4] + 0.5) / 16) continue;
        const edge = left ? x : width - x - 1;
        const scatter = Math.max(0, edge / width * 4 - 3);
        const offset = Math.round(scatter * scatter * noise() * (gap + width * 0.1));
        const px = left ? x + offset : canvas.width - width + x - offset;
        output.fillRect(px, y + Math.floor((side - height) / 2), 1, 1);
      }
    }
  }
  canvas.hidden = false;
}
