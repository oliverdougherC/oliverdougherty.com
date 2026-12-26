# Image Transform

## Overview

The Image Transform utility morphs one image into another through pixel-level color matching and animated particle transitions. Given a source image and a target image, it computes a bijective mapping where each source pixel is assigned to a target position, then animates the pixels traveling from their source coordinates to their target coordinates while gradually shifting color.

The result is a fluid reconstruction animation where the source image dissolves and reforms into the target image.

## Architecture

```
Main thread (UtilitiesApp)
  |
  +-- transform.worker.ts (Web Worker)
```

- **Main thread** (`main.ts`): `UtilitiesApp` class handles all UI interactions, file selection, demo loading, progress reporting, and canvas rendering.
- **Transform worker** (`transform.worker.ts`): Receives `ImageBitmap` objects, decodes and scales them, then runs the full matching pipeline. Communicates via structured clone / transferable ArrayBuffers.

## Pipeline

The transform computation happens in four stages:

### 1. Decoding

The target sets the aspect ratio. The longest edge is capped at 448 pixels, with no upscaling of smaller targets. The source fills that frame with a centered crop. The previews show the same framing before Generate. Swap uses the original inputs and recalculates the crop in the opposite direction.

Raster uploads normally transfer directly to the worker. For SVGs and files that the bitmap decoder rejects, the browser renders the image preview into a bounded canvas and sends the pixels to the same worker. SVGs with only a viewBox get a viewport from the draw destination. The preview, print and transform all composite transparent areas onto white. Uploads stay local and the file limit is 20 MiB apiece.

### 2. Analysis

`analyzeTransformImages()` in `transformIntelligence.ts` computes per-pixel metadata for both images:

**Source image:**
- `sourceUsefulnessByIndex` — how "valuable" each source pixel is as a donor. Computed as:
  ```
  usefulness = contrast * 0.42 + rarity * 0.34 + (1 - nearWhite) * 0.24
  ```
  where `rarity = 1 - sqrt(bucketFrequency)`. Pixels in flat, near-white areas get heavily penalized (multiplied by 0.12 if nearWhite > 0.96 and contrast < 0.05).
- `sourceNearWhiteByIndex` — how close each pixel is to white, using brightness and chroma.

**Target image:**
- `targetNeedByIndex` — how much each target position "needs" a good donor pixel:
  ```
  need = (1 - nearWhite) * 0.28 + contrast * 0.72
  ```
- `targetPriorityByIndex` — processing order: `need * 0.82 + (1 - nearWhite) * 0.18`

**Local contrast** is computed using a 4-neighbor (up/down/left/right) average of per-channel normalized distances. Edge pixels use fewer neighbors.

**Color rarity** uses quantized bucket counts: `shift = 8 - quantizationBits`, then counts how many source pixels share each quantized color key. Rare colors yield higher rarity scores.

### 3. Ranking and Assignment

The matcher in `transformCore.ts` uses every source pixel exactly once. For grayscale sources, it sorts both images by brightness and pairs the darkest pixels first, working up to the lightest. A seeded shuffle distributes equal-brightness ties across flat areas to avoid stripes. The target supplies the shape, while the source supplies the available shades.

For color sources the matcher uses RGB distance and local detail.

1. Group identical RGB donors, order the groups by Morton code (interleaved RGB bits) and sort donors within each group by usefulness. A binary tree stores bounds for RGB, usefulness and near-white values in each subtree.
2. Process targets in descending priority, breaking ties by pixel index. Each selection consumes exactly one donor. Only the path from its group to the root needs updating.
3. For images with at least 4,096 pixels or at most 128 occupied source buckets, prefer the nearest occupied shell in quantized RGB space. Smaller, varied palettes consider all shells. The search skips a subtree when even its best possible score would lose. This replaces sorted bucket lists for every target color with storage proportional to the number of pixels and color groups.
4. Within a shell, minimize weighted RGB distance plus penalties for less useful donors and mismatches with white areas. The existing tie order keeps assignments deterministic.

**Weighted RGB distance** (`transformIntelligence.ts`): A CIE76-like perceptual metric that weights red/blue channels based on the mean red value:
```
distance = ((512 + redMean) * deltaR^2) / 256 + 4 * deltaG^2 + ((767 - redMean) * deltaB^2) / 256
```

### 4. Render Plan

After assignment, `buildTransformRenderPlan()` makes a small correction to each donor.

1. Limit the target's RGB range (largest channel minus smallest) to the donor's range by moving its channels toward the target luma. Black, white and gray donors stay neutral even when the target is saturated.
2. Leave a match alone if the largest channel difference is at most six levels. Increase the blend linearly over the next 48 levels. The maximum varies from 12% to 16% with target need, giving edges slightly more contrast.
3. Reduce the blend further if any channel would change by more than 32 levels out of 255. Store the final RGB and blend weight for playback. The correction flag marks weights above 8%.

The mean blend weights for presets 1, 2 and 3 are 7.9%, 8.1% and 10.8%. These are averages across all pixels, including exact matches. Large palette differences remain visible in the result.

## Control panel and playback

Presets 1, 2 and 3 use the same buttons at every size. Preset 1 is selected on entry. The source and target previews follow the working crop. Short windows place them side by side, and narrow full-site views move them above the output. Before Generate, a black and violet halftone print illustrates the selected photos. It samples the loaded previews locally without running the matcher or downloading a cache.

After generation, playback starts automatically and advances `#transformTimeline`.
The native range uses 0–1000 to select animation phase, with a percentage readout.
Pointer-down pauses immediately; dragging or keyboard changes render the selected
frame in either direction. Releasing the input never resumes automatically. Resume
continues from that position; at 100%, Replay starts again. Reset or invalidating a
result disables and resets the range. Reduced-motion generation shows the final frame
immediately; manual seeking and an explicit Play action remain available.

Playback speed is adjustable from the instrument bar stepper next to Reset: minus and
plus buttons move through 0.10x, 0.25x, 0.50x, 1.00x (default), 1.50x, and 2.00x, with the
current value shown between them and the end buttons disabling at the bounds. Speed is a
multiplier on the preset's base duration; changing it mid-playback keeps the current phase
and only alters the rate, and pausing, seeking, and replay operate on the base (1x)
timeline throughout.

A background toggle to the left of the instrument stats flips the animation stage between the
default light background and black, reusing the shared moon/sun `theme-toggle-icon` masks. Only the
stage is affected; the timeline, playback controls, stats, and progress below it stay on the
normal workbench background. The state lives on the panel's `data-stage-background` attribute;
the canvas image itself is unaffected.

The same deterministic renderer is used for automatic playback and seeking. Each
render resets its scratch buffers, so visiting a phase produces the same pixels
regardless of the order in which frames were visited.

## Animation System

The animation (`transformAnimation.ts`) interpolates each source pixel from its original position to its assigned target position:

- **Easing**: `easeInOutCubic` for position interpolation
- **Color correction** starts at 28% and interpolates linearly from the source color to the corrected final color over the remaining 72% of playback.
- **Draw priority**: When multiple pixels land on the same screen position during transit, a priority system determines which renders on top:
  - Stationary pixels (source == target) get priority 4
  - Pixels with shorter travel distance get higher priority
  - Higher tint strength slightly increases priority
  - Source index provides stable tie-breaking

The renderer computes each pixel's collision priority once and reuses a single ImageData during playback. It aims for 60 frames per second over 3.2 seconds at 1×. The matcher runs in a CPU worker. Every assignment affects the available choices for the next pixel, so a parallel GPU implementation would need a different conflict-resolution strategy. Canvas 2D playback already sustained about 60 frames per second locally in Chromium on these three pairs.

## Automatic detail and built-in pairs

Image Transform uses one working profile with a 448px longest edge and five bits per RGB channel for bucket selection. The full eight-bit channels still contribute to scoring. The internal `balanced` ID keeps the cache and worker protocol stable. Fast and Detailed remain available for internal comparison. Fourier's Analysis selector is independent.

| Demo key | Source | Target | Working size |
| --- | --- | --- | --- |
| photo-340-5822 | squirrel.webp | lightning.webp | 403 × 448 |
| photo-610-keef | falls.webp | keef.jpeg | 410 × 448 |
| photo-474-lucki | lighthouse.webp | lucki.jpeg | 437 × 448 |

The new photos were supplied by the site owner. The squirrel's soft background makes the lightning edges stand out. The waterfall trades dark foliage and vertical highlights for larger color blocks. The lighthouse starts with a broad blue sky and a narrow silhouette. The final frames retain colors from the source by design.

![Three rows showing the squirrel, falls and lighthouse pairs at 0%, 50% and 100%](./screenshots/image-transform-pairs.jpg)

### Rebuilding

The four metadata-free WebPs total 445,170 bytes. Ordinary builds use the committed derivatives. To reframe them, put `a7rii_340.jpg`, `IMG_5822.JPG`, `a7rii_610_crop.jpg` and `a7rii_474.jpg` together outside the repository. The script reads the existing Keef and Lucki target dimensions, keeps the squirrel's feet and centers the two waterfalls. It leaves the originals alone.

```sh
node scripts/prepare-transform-photos.mjs /path/to/originals
npm run utilities:cache:build
npm run utilities:build
npm run build:deploy
STATIC_ROOT="$PWD/dist" REQUIRE_DEPLOY_ARTIFACT=1 node scripts/transform-preparation-check.js
```

For a focused rebuild use `TRANSFORM_CACHE_DEMOS=photo-340-5822 npm run utilities:cache:build`. The generator resolves real paths inside `assets/utilities/image-transform`, rejects unknown filters, stages the complete selection and rolls back earlier replacements if publication fails. It leaves unrelated entries alone. Regenerate after changing a photo, the profile, the matcher or the render plan. Offline timings are zeroed so repeated generation produces identical bytes.

### Loading and validation

Generate tries memory first and then the selected pair's file. The prepared path reuses decoded previews when available. A cache key includes the profile and the ordered source and target URLs. A reverse pair, upload or failed cache uses live matching. The optional cache has an eight-second deadline. Changing inputs, cancelling or leaving the tool invalidates pending work.

Version 2 stores seven bytes per target pixel before base64 encoding. Three bytes hold the source index and three hold exact final RGB. The remaining byte stores the tint used for collision priority, rounded to 1/255. This precision change can affect overlapping pixels during motion. Opacity and the correction flag are reconstructed. Hydration checks the key, version, dimensions, record count, checksum and one-to-one mapping. The instrument shows **Cached** on hits and worker time on live generation.

The three cache files total 5,228,850 bytes. Generate requests only the selected pair’s file.

### Measurements

Median of three local Node 26.13.1 runs per pair on the same Sharp-decoded derivatives at 448px and five bits. The core timings cover analysis, ranking and assignment. Browser decoding, transfer and animation are separate. All three assignment buffers matched the previous matcher byte for byte.

| Pair | Previous core | New core | Cache bytes | Gzip estimate |
| --- | ---: | ---: | ---: | ---: |
| Squirrel → Lightning | 1,781 ms | 740 ms | 1,685,810 | 1,161 KB |
| Falls → Keef | 2,497 ms | 652 ms | 1,715,068 | 1,192 KB |
| Lighthouse → Lucki | 855 ms | 416 ms | 1,827,972 | 1,127 KB |

Packaged browser results from a local static server with a fresh page per pair and previews decoded before Generate. Bytes include both images and the uncompressed cache response. These timings exclude public network latency.

| Pair | Total response bytes | Chromium | WebKit |
| --- | ---: | ---: | ---: |
| Squirrel → Lightning | 1,866,962 | 38 ms | 43 ms |
| Falls → Keef | 2,129,710 | 39 ms | 39 ms |
| Lighthouse → Lucki | 2,015,203 | 30 ms | 46 ms |

Run `BROWSER=chromium node scripts/transform-photos-check.js` against the built site with the same environment variables above. The check also accepts `firefox` and `webkit`. It reports first Generate to ready after preview decode, response sizes including previews, and reverse-worker time. Screenshots go to `output/playwright/transform-photos/<browser>/`.

## File Reference

| File | Purpose |
|------|---------|
| `main.ts` | `UtilitiesApp` class — UI controller, file handling, demo loading, animation loop |
| `transformCore.ts` | RGB search tree, ranking and donor assignment |
| `transformIntelligence.ts` | Image analysis: contrast, near-white, usefulness, need, weighted RGB distance |
| `transformAnimation.ts` | Animation state creation and per-frame pixel rendering |
| `transformRenderPlan.ts` | Final pixel computation, tint strength calculation |
| `transformCache.ts` | Serialization/deserialization of precomputed transforms, in-memory cache |
| `transform.worker.ts` | Web Worker entry — bitmap decoding, pipeline orchestration |
| `workerRuntime.ts` | Shared worker request handler with bitmap preparation and cancellation |
| `workerTypes.ts` | Worker message type definitions |
| `presets.ts` | Working profile and internal comparison profiles |
| `uiState.ts` | Demo pair definitions, state types, playback button logic |
| `types.ts` | Shared type definitions (TransformPreset, PreparedImageData, TransformMetadata, etc.) |
| `builtInTransformAssets.ts` | Precomputed transform asset imports |
| `math.ts` | `clamp()` and other math utilities |
| `bufferUtils.ts` | ArrayBuffer slicing and conversion helpers |
