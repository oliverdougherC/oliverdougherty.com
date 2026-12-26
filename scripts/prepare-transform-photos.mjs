// Optional authoring step. Only the metadata-free derivatives ship with the site.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const originals = process.argv[2];
if (!originals) throw new Error('Usage: node scripts/prepare-transform-photos.mjs <original-photo-directory>');
const destination = fileURLToPath(new URL('../assets/utilities/image-transform/', import.meta.url));

async function prepare(input, output, width, height, x, y) {
  const photo = sharp(path.join(originals, input)).autoOrient();
  const { autoOrient } = await photo.metadata();
  const scale = Math.min(autoOrient.width / width, autoOrient.height / height);
  const cropWidth = Math.round(width * scale);
  const cropHeight = Math.round(height * scale);
  const result = await photo.extract({
    left: Math.round((autoOrient.width - cropWidth) * x),
    top: Math.round((autoOrient.height - cropHeight) * y),
    width: cropWidth,
    height: cropHeight
  }).resize(width, height).webp({ quality: 86, effort: 5 }).toFile(path.join(destination, output));
  console.log(output, result.width, result.height, result.size);
}

// Keep the squirrel's feet and both falls in frame. Match each target exactly.
const lightning = await sharp(path.join(originals, 'IMG_5822.JPG')).metadata();
const keef = await sharp(path.join(destination, 'keef.jpeg')).metadata();
const lucki = await sharp(path.join(destination, 'lucki.jpeg')).metadata();
await prepare('a7rii_340.jpg', 'squirrel.webp', lightning.width, lightning.height, 0.5, 0.96);
await prepare('IMG_5822.JPG', 'lightning.webp', lightning.width, lightning.height, 0.5, 0.5);
await prepare('a7rii_610_crop.jpg', 'falls.webp', keef.width, keef.height, 0.72, 0.5);
await prepare('a7rii_474.jpg', 'lighthouse.webp', lucki.width / 2, lucki.height / 2, 0.5, 0.5);
