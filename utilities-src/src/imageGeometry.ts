// Sample only the visible part of a mismatched source. Never stretch a photo or
// allocate a canvas as wide as an extreme panorama scaled to a portrait target.
export function coverCrop(sourceWidth: number, sourceHeight: number, width: number, height: number) {
  const scale = Math.min(sourceWidth / width, sourceHeight / height);
  const cropWidth = Math.min(sourceWidth, width * scale);
  const cropHeight = Math.min(sourceHeight, height * scale);
  return {
    x: (sourceWidth - cropWidth) / 2,
    y: (sourceHeight - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight
  };
}

export type TransformImage = ImageBitmap | HTMLImageElement;

export function imageSize(image: TransformImage) {
  return 'naturalWidth' in image
    ? { width: image.naturalWidth, height: image.naturalHeight }
    : { width: image.width, height: image.height };
}

export function drawCover(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  image: TransformImage,
  width: number,
  height: number
) {
  const size = imageSize(image);
  // The matcher uses opaque RGB. Composite transparent artwork as it appears on the page.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  if ('naturalWidth' in image) {
    // An SVG with only a viewBox takes its viewport from the draw destination.
    // Scale the whole vector into that viewport and let the canvas clip the edges.
    const scale = Math.max(width / size.width, height / size.height);
    const w = size.width * scale;
    const h = size.height * scale;
    context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
  } else {
    const crop = coverCrop(size.width, size.height, width, height);
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  }
  return context.getImageData(0, 0, width, height).data;
}
