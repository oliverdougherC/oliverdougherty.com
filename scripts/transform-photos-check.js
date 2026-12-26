#!/usr/bin/env node

const assert = require('node:assert/strict');
const path = require('node:path');
const sharp = require('sharp');
const { chromium, firefox, webkit } = require('playwright');
const { markAnimationsSeen, startLocalStaticServer, waitForServer } = require('./lib/playwright-static');

const ROOT = path.resolve(__dirname, '..');
const MAX_DIMENSION = 448;
const PHOTOS = [
  ['photo-340-5822', 'squirrel.webp', 'lightning.webp'],
  ['photo-610-keef', 'falls.webp', 'keef.jpeg'],
  ['photo-474-lucki', 'lighthouse.webp', 'lucki.jpeg']
];

async function generate(page, button = 'transformGenerateBtn') {
  const previous = await page.locator('#utilitiesApp').getAttribute('data-last-request-id');
  const started = await page.evaluate(id => {
    const now = performance.now();
    document.getElementById(id).click();
    return now;
  }, button);
  const ready = await page.waitForFunction(({ previous, started }) => {
    const root = document.getElementById('utilitiesApp');
    if (document.getElementById('transformStatusChip').textContent === 'Error') throw Error(root.dataset.transformStatusMessage);
    return root.dataset.lastRequestId && root.dataset.lastRequestId !== previous &&
      !document.getElementById('transformTimeline').disabled && performance.now() - started;
  }, { previous, started });
  return Math.round(await ready.jsonValue());
}

async function assertFit(page, width, height) {
  await page.setViewportSize({ width, height });
  const problems = await page.evaluate(async () => {
    await document.fonts.ready;
    // The global reduced-motion rule still creates short CSS transitions.
    // First the rail changes size, then container units resize its images.
    for (let pass = 0; pass < 2; pass++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const transitions = document.getAnimations().filter(animation => animation instanceof CSSTransition);
      await Promise.allSettled(transitions.map(animation => animation.finished));
    }
    const errors = [];
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth + 1 || root.scrollHeight > innerHeight + 1) errors.push('page scroll');
    for (const element of document.querySelectorAll('[data-demo-key], #transformGenerateBtn, #transformTimeline, #transformResultCanvas, #transformBackgroundBtn, #transformDuration')) {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      if (!width || !height || left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1 ||
          (element.matches('[data-demo-key]') && element.scrollWidth > element.clientWidth + 1)) {
        errors.push(element.dataset.demoKey || element.id);
      }
    }
    const canvas = document.getElementById('transformResultCanvas');
    const ratio = canvas.width / canvas.height;
    const aligned = (a, b) => ['left', 'right', 'top', 'bottom'].every(edge => Math.abs(a[edge] - b[edge]) <= 1);
    const output = canvas.getBoundingClientRect();
    const overlay = document.getElementById('transformOverlayCanvas').getBoundingClientRect();
    if (Math.abs(output.width - ratio * output.height) > 2 || !aligned(output, overlay)) {
      errors.push(['result frame', output.toJSON(), overlay.toJSON(), ratio]);
    }
    for (const image of [document.getElementById('transformSourcePreview'), document.getElementById('transformTargetPreview')]) {
      const rect = image.getBoundingClientRect();
      const frame = image.closest('.dropzone-preview');
      const bounds = frame.getBoundingClientRect();
      if (Math.min(rect.width, rect.height) < 24 || Math.abs(rect.width - ratio * rect.height) > 2 ||
          !aligned(rect, bounds) || getComputedStyle(image).objectFit !== 'cover') {
        errors.push([image.id, rect.toJSON(), bounds.toJSON(), ratio]);
      }
    }
    return errors;
  });
  assert.deepEqual(problems, [], `${width}×${height} overflow or incorrect crop: ${JSON.stringify(problems)}`);
}

async function checkPair(page, output, [key, source, target]) {
  const cacheRequests = [];
  const responses = [];
  page.on('request', request => {
    if (/-balanced(?:-[\w-]+)?\.json/.test(request.url())) cacheRequests.push(request.url());
  });
  page.on('response', response => {
    const name = path.basename(new URL(response.url()).pathname);
    if ([source, target].includes(name) || name.startsWith(`${key}-balanced`)) responses.push(response);
  });
  await page.goto('/pages/utilities/index.html?full=1#image-transform');
  await page.waitForSelector('#transformGenerateBtn:enabled');
  assert.equal(await page.locator('#transformPreset').count(), 0);
  assert.equal(await page.locator('[data-demo-key]').count(), PHOTOS.length);
  assert.equal(await page.locator('[data-demo-key][aria-pressed="true"]').getAttribute('data-demo-key'), PHOTOS[0][0]);
  const placeholder = page.locator('#transformResultPlaceholder');
  await placeholder.locator('#transformPrint[aria-hidden="true"]').waitFor({ state: 'visible' });
  assert.match(await placeholder.innerText(), /generate/i, 'The initial prompt should point to Generate');
  assert.equal(await page.locator('#utilitiesApp').getByRole('button', { name: /generate/i }).count(), 1);
  if (key !== PHOTOS[0][0]) {
    assert.equal(responses.length, 0, 'The default pair should not preload other photos');
    await page.locator(`[data-demo-key="${key}"]`).press('Enter');
  }
  assert.equal(await page.locator('[data-demo-key][aria-pressed="true"]').getAttribute('data-demo-key'), key);
  const previews = await page.locator('#transformSourcePreview, #transformTargetPreview').evaluateAll(images =>
    Promise.all(images.map(async image => {
      await image.decode();
      return [new URL(image.src).pathname.split('/').pop(), image.naturalWidth, image.naturalHeight];
    })));
  assert.deepEqual(previews.map(image => image[0]), [source, target]);
  const [[, sw, sh], [, tw, th]] = previews;
  assert(Math.abs(sw - sh * tw / th) <= 1, `${key}: derivatives have different aspect ratios`);
  assert.equal(cacheRequests.length, 0, 'Selecting a pair should only load its thumbnails');
  const readyMs = await generate(page);
  assert(await placeholder.isHidden(), 'Generation should replace the initial prompt and artwork');
  assert.equal(cacheRequests.length, 1);
  assert(cacheRequests[0].includes(`/${key}-balanced`));
  assert.equal(responses.length, 3, 'A cold prepared result should reuse the two preview images');
  assert.equal(await page.textContent('#transformDuration'), 'Cached');
  const scale = Math.min(1, MAX_DIMENSION / Math.max(tw, th));
  const size = [Math.round(tw * scale), Math.round(th * scale)];
  assert.deepEqual(await page.locator('#transformResultCanvas').evaluate(canvas => [canvas.width, canvas.height]), size);
  const bytes = (await Promise.all(responses.map(async response => (await response.body()).length)))
    .reduce((sum, length) => sum + length, 0);
  console.log(`${key} ${size.join('×')}: first Generate to ready ${readyMs} ms, ${bytes} local response body bytes including previews`);

  const frames = new Set();
  for (const percent of [0, 50, 100]) {
    const frame = await page.evaluate(percent => {
      const timeline = document.getElementById('transformTimeline');
      timeline.value = String(percent * 10);
      timeline.dispatchEvent(new Event('input', { bubbles: true }));
      const sample = document.createElement('canvas');
      sample.width = sample.height = 32;
      sample.getContext('2d').drawImage(document.getElementById('transformResultCanvas'), 0, 0, 32, 32);
      return sample.toDataURL();
    }, percent);
    frames.add(frame);
    assert.equal(await page.textContent('#transformTimelinePosition'), `${percent}%`);
    await page.screenshot({ path: path.join(output, `${key}-${percent}.png`) });
  }
  assert.equal(frames.size, 3, `${key}: scrubbing should change the rendered image`);
  for (const [width, height] of [[1440, 900], [1280, 500], [800, 600]]) await assertFit(page, width, height);
  const reverseMs = await generate(page, 'transformSwapBtn');
  assert.match(await page.textContent('#transformDuration'), /^\d+ ms$/);
  assert.equal(cacheRequests.length, 1, 'Reversing the photo pair should use the worker');
  assert.equal(await page.locator('[data-demo-key][aria-pressed="true"]').count(), 0);
  console.log(`${key} reversed: ${reverseMs} ms to ready, ${await page.textContent('#transformDuration')} worker time`);
}

async function checkCompactPresets(page) {
  for (const [width, height, number] of [[390, 690, 2], [568, 440, 3]]) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: `Preset ${number}`, exact: true }).click();
    assert(await page.locator('#transformTimeline').isDisabled(), 'New selection must invalidate the old result');
    assert(await page.locator('#transformResultPlaceholder').isVisible(), 'The initial prompt should return for each new pair');
    await generate(page);
    assert.equal(await page.textContent('#transformDuration'), 'Cached');
    await assertFit(page, width, height);
    await assertFit(page, 1440, 900);
    assert.equal(await page.locator('[data-demo-key][aria-pressed="true"]').getAttribute('data-demo-key'), PHOTOS[number - 1][0]);
    await page.click(`[data-demo-key="${PHOTOS[0][0]}"]`);
    assert.equal(await page.getByRole('button', { name: 'Preset 1' }).getAttribute('aria-pressed'), 'true');
  }
}

async function checkUploads(page) {
  // A centered square should stay square after a wide source is cropped to a
  // tall target, and vice versa. Stretching or fitting the entire image fails.
  for (const [kind, width, height] of [['Source', 960, 320], ['Target', 320, 960]]) {
    const create = { width, height, channels: 3, background: 'green' };
    const marker = { create: { width: 32, height: 32, channels: 3, background: 'red' } };
    const buffer = await sharp({ create }).composite([{ input: marker, gravity: 'centre' }]).png().toBuffer();
    await page.setInputFiles(`#transform${kind}Input`, { name: `${kind}.png`, mimeType: 'image/png', buffer });
  }
  const short = Math.round(MAX_DIMENSION / 3);
  for (const [button, size] of [['transformGenerateBtn', [short, MAX_DIMENSION]], ['transformSwapBtn', [MAX_DIMENSION, short]]]) {
    await generate(page, button);
    await assertFit(page, 1024, 600);
    const result = await page.locator('#transformSourceCanvas').evaluate(canvas => {
      const { width, height } = canvas;
      const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      let across = 0;
      let down = 0;
      for (let x = 0; x < width; x++) across += pixels[(Math.floor(height / 2) * width + x) * 4] > 127;
      for (let y = 0; y < height; y++) down += pixels[(y * width + Math.floor(width / 2)) * 4] > 127;
      return { width, height, across, down };
    });
    assert.deepEqual([result.width, result.height], size);
    const markerSize = MAX_DIMENSION * 32 / 320;
    assert(Math.abs(result.across - markerSize) < 2 && Math.abs(result.down - markerSize) < 2, JSON.stringify(result));
  }
  await page.click(`[data-demo-key="${PHOTOS[0][0]}"]`);
  assert(await page.locator('#transformTimeline').isDisabled(), 'Previous upload result should clear');
  await generate(page);
  assert.equal(await page.textContent('#transformDuration'), 'Cached');
}

async function checkVectorUploads(page) {
  // Neither black shape is visible if the decoder composites transparency onto black.
  const logo = await sharp({ create: { width: 64, height: 64, channels: 4, background: 'transparent' } })
    .composite([{ input: { create: { width: 24, height: 24, channels: 4, background: 'black' } }, gravity: 'centre' }])
    .png().toBuffer();
  for (const dimensions of ['width="96" height="64"', '']) {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${dimensions} viewBox="0 0 96 64">
      <rect x="36" width="24" height="64" fill="black"/></svg>`);
    await page.setInputFiles('#transformSourceInput', { name: 'stripe.svg', mimeType: 'image/svg+xml', buffer: svg });
    await page.setInputFiles('#transformTargetInput', { name: 'logo.png', mimeType: 'image/png', buffer: logo });
    for (const button of ['transformGenerateBtn', 'transformSwapBtn']) {
      await generate(page, button);
      const label = `${dimensions || 'viewBox only'} / ${button}`;
      const samples = await page.evaluate(() => ['Source', 'Target', 'Result'].map(kind => {
        const canvas = document.getElementById(`transform${kind}Canvas`);
        const context = canvas.getContext('2d');
        const pixel = (x, y) => [...context.getImageData(x * canvas.width, y * canvas.height, 1, 1).data];
        return { corner: pixel(0.05, 0.05), center: pixel(0.5, 0.5), stripe: pixel(0.5, 0.1)[0] };
      }));
      const [source, target, result] = samples;
      for (const input of [source, target]) {
        assert.deepEqual(input.corner, [255, 255, 255, 255], `${label}: transparent background should be white`);
        assert.deepEqual(input.center, [0, 0, 0, 255], `${label}: black artwork should survive decoding`);
      }
      assert.deepEqual([source.stripe, target.stripe], button === 'transformGenerateBtn' ? [0, 255] : [255, 0], label);
      assert(await page.locator('#transformResultCanvas').isVisible() && await page.locator('#transformResultPlaceholder').isHidden(),
        `${label}: the result should replace the placeholder`);
      assert(result.corner[0] > result.center[0] && Math.abs(result.stripe - target.stripe) < 128,
        `${label}: expected the target shape against a light background`);
    }
  }
}

async function checkPhotoPairs(browser, baseURL) {
  const output = path.join(ROOT, 'output/playwright/transform-photos', browser.browserType().name());
  for (const pair of PHOTOS) {
    const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try {
      await markAnimationsSeen(page.context());
      await checkPair(page, output, pair);
      if (pair === PHOTOS[0]) {
        await checkCompactPresets(page);
        await checkUploads(page);
        await checkVectorUploads(page);
      }
    } finally {
      await page.close();
    }
  }
}

async function run() {
  const server = await startLocalStaticServer({ url: 'http://127.0.0.1:0', cwd: ROOT });
  const type = { chromium, firefox, webkit }[process.env.BROWSER || 'chromium'];
  let browser;
  try {
    assert(type, `Unknown BROWSER=${process.env.BROWSER}`);
    await waitForServer(server.url);
    browser = await type.launch();
    await checkPhotoPairs(browser, server.url);
  } finally {
    await browser?.close();
    server.kill();
  }
}

module.exports = { checkPhotoPairs };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
