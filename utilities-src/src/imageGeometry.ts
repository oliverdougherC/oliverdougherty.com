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

export function drawCover(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  bitmap: ImageBitmap,
  width: number,
  height: number
) {
  const crop = coverCrop(bitmap.width, bitmap.height, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  return context.getImageData(0, 0, width, height).data;
}
