import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { DEMOS } from '@utilities/uiState';

it('rebuilds only selected demo caches and preserves all previous files on failure', async () => {
  // Exercise the actual CLI in a disposable project. Never point a test at tracked caches.
  const root = mkdtempSync(join(tmpdir(), 'demo-cache-test-'));
  try {
    const script = 'scripts/generate-built-in-transform-cache.mjs';
    const output = join(root, 'utilities-src/src/data/precomputed-transforms');
    const images = join(root, 'assets/utilities/image-transform');
    mkdirSync(images, { recursive: true });
    mkdirSync(output, { recursive: true });
    cpSync(script, join(root, script));
    cpSync('utilities-src/src', join(root, 'utilities-src/src'), {
      recursive: true, filter: path => !path.endsWith('data')
    });
    symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
    const image = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#555' } }).png().toBuffer();
    for (const { source, target } of Object.values(DEMOS)) {
      for (const { url } of [source, target]) writeFileSync(resolve(root, 'pages/utilities', url!), image);
    }
    const run = (demos = '') => spawnSync(process.execPath, [script], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, TRANSFORM_CACHE_DEMOS: demos, TRANSFORM_CACHE_PRESETS: 'balanced' }
    });
    const files = Object.keys(DEMOS).map(key => key + '-balanced.json').sort();
    const contents = () => files.map(file => readFileSync(join(output, file), 'utf8'));
    const full = run();
    expect(full.status, full.stderr).toBe(0);
    expect(readdirSync(output).sort()).toEqual(files);
    for (const data of contents()) expect(JSON.parse(data).metadata.pixelCount).toBe(6);
    for (const file of files) writeFileSync(join(output, file), file);
    const filtered = run('photo-340-5822');
    expect(filtered.status, filtered.stderr).toBe(0);
    const before = contents();
    expect(before).toEqual(files.map(file => file.startsWith('photo-340-5822') ? expect.stringContaining('assignment') : file));
    expect(run('missing-demo').status).not.toBe(0);
    expect(run('photo-340-5822,missing-demo').status).not.toBe(0);
    expect(contents()).toEqual(before);

    // A failure publishing the second pair must roll back the first.
    const blocked = join(output, 'photo-610-keef-balanced.json');
    const first = join(output, 'photo-340-5822-balanced.json');
    const original = readFileSync(first);
    writeFileSync(first, 'prior cache');
    rmSync(blocked);
    mkdirSync(blocked);
    expect(run().status).not.toBe(0);
    expect(readFileSync(first, 'utf8')).toBe('prior cache');
    rmSync(blocked, { recursive: true });
    writeFileSync(blocked, 'photo-610-keef-balanced.json');
    writeFileSync(first, original);

    writeFileSync(join(images, 'keef.jpeg'), 'invalid');
    expect(run().status).not.toBe(0);
    expect(contents()).toEqual(before);
    rmSync(join(images, 'keef.jpeg'));
    expect(run().status).not.toBe(0);
    expect(contents()).toEqual(before);
    writeFileSync(join(root, 'outside.png'), image);
    symlinkSync(join(root, 'outside.png'), join(images, 'keef.jpeg'));
    expect(run().stderr).toMatch(/escapes image directory/);
    expect(contents()).toEqual(before);
    expect(readdirSync(output).sort()).toEqual(files);
    expect(readdirSync(join(root, 'utilities-src/src/data'))).toEqual(['precomputed-transforms']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
