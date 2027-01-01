/**
 * Sentinel-2 yearly composite 2021 by ESA WorldCover (10 m, CC BY 4.0), from its public AWS bucket.
 * Only the built-in 1:16 overview is read (148 m per pixel, ~3 MB per square degree), for the
 * configured regions. Stored as 8-bit square-root-scaled images in sentinel/ of the cache. Resumable.
 *
 * Usage: node fetch-sentinel.mjs [west south east north]
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fromUrl } from 'geotiff';
import sharp from 'sharp';
import { CACHE, PLAN, config, isoOf, outlines, plan } from './config.mjs';

const OUT = `${CACHE}sentinel/`;
const CELL = 750, shapes = outlines();
const WORKERS = 6, PARALLEL = 6;
mkdirSync(OUT, { recursive: true });
const pad = (v, n) => String(Math.abs(v)).padStart(n, '0');
const nameOf = (la, lo) => `${la < 0 ? 'S' : 'N'}${pad(la, 2)}${lo < 0 ? 'W' : 'E'}${pad(lo, 3)}`;

/** Degree squares (south-west corners) that hold land of the covered countries. */
function cells() {
  const out = new Set();
  for (const f of shapes) for (const { box: [w, s, e, n], countries } of config.regions) {
    if (!countries.has(isoOf(f.properties))) continue;
    const add = (x, y) => { if (x >= w && x < e && y >= s && y < n) out.add(`${Math.floor(y)},${Math.floor(x)}`); };
    for (const [ring] of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) {
      ring.forEach(([x, y], i) => { const [px, py] = ring[Math.max(0, i - 1)], k = Math.ceil(Math.hypot(x - px, y - py) * 8) || 1; for (let j = 0; j <= k; j++) add(px + ((x - px) * j) / k, py + ((y - py) * j) / k); });
      const ys = ring.map((p) => p[1]);
      for (let la = Math.max(s, Math.floor(Math.min(...ys))); la <= Math.min(n, Math.max(...ys)); la++) {
        const xs = [];
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if (ring[i][1] > la + 0.5 !== ring[j][1] > la + 0.5) xs.push(ring[i][0] + ((ring[j][0] - ring[i][0]) * (la + 0.5 - ring[i][1])) / (ring[j][1] - ring[i][1]));
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.floor(xs[i]); c <= xs[i + 1]; c++) add(c, la + 0.5);
      }
    }
  }
  return [...out].map((k) => k.split(',').map(Number));
}

async function load(la, lo) {
  const id = nameOf(la, lo), file = `${OUT}${id}.webp`;
  const url = `https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/rgbnir/2021/${id.slice(0, 3)}/ESA_WorldCover_10m_2021_v200_${id}_S2RGBNIR.tif`;
  for (let attempt = 0; ; attempt++) {
    try {
      const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
      if (head.status === 404 || head.status === 403) { writeFileSync(`${OUT}${id}.none`, ''); return; } // all sea
      const img = await (await fromUrl(url)).getImage(4);
      if (img.getWidth() !== CELL || img.getHeight() !== CELL) throw new Error(`unexpected size ${img.getWidth()}`);
      const d = await img.readRasters({ samples: [0, 1, 2], interleave: true }), px = Buffer.alloc(CELL * CELL * 3);
      for (let i = 0; i < px.length; i++) px[i] = Math.min(255, Math.round(255 * Math.sqrt(d[i] / 9000)));
      await sharp(px, { raw: { width: CELL, height: CELL, channels: 3 } }).webp({ quality: 95, effort: 2, smartSubsample: true }).toFile(file);
      return;
    } catch (err) {
      if (attempt === 4) throw new Error(`${id}: ${err.message}`);
      await sleep(1000 * 2 ** attempt);
    }
  }
}

if (process.argv[2] === '--part') {
  let input = '';
  for await (const c of process.stdin) input += c;
  const todo = JSON.parse(input);
  await Promise.all(Array.from({ length: PARALLEL }, async () => { for (let c; (c = todo.shift()); ) await load(...c); }));
} else if (!shapes) {
  console.log('Sentinel-2: known once the country outlines (step "sources") are downloaded');
  process.exitCode = PLAN ? 0 : 1;
} else {
  const [w, s, e, n] = process.argv.length > 5 ? process.argv.slice(2).map(Number) : [-180, -90, 180, 90];
  const all = cells().filter(([la, lo]) => lo >= w && lo < e && la >= s && la < n);
  const todo = all.filter((c) => !existsSync(`${OUT}${nameOf(...c)}.webp`) && !existsSync(`${OUT}${nameOf(...c)}.none`)), t0 = Date.now();
  plan('Sentinel-2 squares', all.length, todo.length, todo.length * 2.8);
  console.log(`${all.length} squares, ${todo.length} to download`);
  const codes = await Promise.all(Array.from({ length: WORKERS }, (_, i) => new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--part'], { stdio: ['pipe', 'inherit', 'inherit'] });
    p.stdin.end(JSON.stringify(todo.filter((_, j) => j % WORKERS === i)));
    p.on('exit', done);
  })));
  console.log(`${Math.round((Date.now() - t0) / 1000)} s, ${codes.some(Boolean) ? 'some failed - run again' : 'all done'}`);
  process.exitCode = codes.some(Boolean) ? 1 : 0;
}
