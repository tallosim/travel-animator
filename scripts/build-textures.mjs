/**
 * NASA Blue Marble (topography + bathymetry) -> earth/<level>/<col>_<row>.webp
 *
 * Equirectangular quadtree. A level-L tile covers 180/2^L degrees and is 1350 px wide, so
 * level 3 is NASA's 2 km image pixel for pixel and level 5 its 500 m image:
 *   levels 0-3  whole world
 *   level  4    whole world, open-ocean tiles left out (1 km per pixel)
 *   level  5    the configured regions (500 m per pixel), into nasa-5/ of the cache: the base on
 *               which build-detail.mjs puts Sentinel-2 detail for levels 5 to 7
 *
 * NASA photographed tidal flats and muddy shallows as they look from space: brown, like land.
 * Wherever OpenStreetMap says there is water, such pixels get the colour of shallow sea.
 * Its coastlines are also far finer than the photo, so the alpha channel stores the distance to
 * the shore, from which the globe's shader draws a sharp edge at any zoom (src/engine/globe.ts).
 *
 * Usage: node build-textures.mjs            everything, a few source images at a time
 *        node build-textures.mjs C1         one source image, left in earth-new/ of the cache
 */
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CACHE, OUTPUT, config } from './config.mjs';
import { PX, REACH, shoreline } from './shoreline.mjs';

const SRC = `${CACHE}nasa/${config.imagery.month}/`, FINAL = `${OUTPUT}earth/`;
// Built aside and swapped in at the end, so a failed run never leaves the app without a map.
const OUT = `${CACHE}earth-new/`;
const BASE5 = `${CACHE}nasa-5/`;
const DETAIL = config.regions.map((r) => r.imageryBox); // west, south, east, north
const QUALITY = [85, 84, 82, 80, 76, 74];
const SHALLOW = [26, 71, 128];
const CURVE = [[0, 0.5], [24, 0.45], [40, 0.45], [56, 0.45], [72, 0.46], [88, 0.475], [104, 0.5], [120, 0.535], [136, 0.56], [256, 0.58]]; // blue level -> green/blue
const SOURCES = ['global', ...[...'ABCD'].flatMap((l) => [`${l}1`, `${l}2`])];

const step = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/**
 * How much a colour looks like NASA's clear water (0..1). Measured over the open Atlantic, such
 * pixels have hardly any red, and a green-to-blue ratio that only depends on depth, i.e. on how
 * dark the blue is. Silt and mud lie above that curve.
 */
function clear(r, g, b) {
  if (b < 1) return 0;
  let i = 1;
  while (CURVE[i][0] < b) i++;
  const [b0, q0] = CURVE[i - 1], [b1, q1] = CURVE[i], expected = q0 + ((q1 - q0) * (b - b0)) / (b1 - b0);
  return step(0.55, 0.7, (b - r) / b) * (1 - step(0.035, 0.085, g / b - expected));
}
/**
 * Removes dark specks of sediment from shallow sea: a morphological closing (local maximum, then
 * local minimum) followed by a slight blur, over water pixels only. Deeper water, where such a
 * filter would leave visible blocks in the sea floor, is left as it is.
 */
function calmWater(rgba, water, radius) {
  const src = new Float32Array(PX * PX), tmp = new Float32Array(PX * PX);
  const sweep = (from, to, stride, r, max) => {
    for (let line = 0; line < PX; line++) for (let k = 0; k < PX; k++) {
      const q = stride === 1 ? line * PX + k : k * PX + line;
      if (!water[q]) continue;
      let v = from[q];
      for (let o = Math.max(-r, -k); o <= Math.min(r, PX - 1 - k); o++) {
        const j = q + o * stride;
        if (water[j] && (max ? from[j] > v : from[j] < v)) v = from[j];
      }
      to[q] = v;
    }
  };
  const blur = (from, to, stride) => {
    for (let line = 0; line < PX; line++) for (let k = 0; k < PX; k++) {
      const q = stride === 1 ? line * PX + k : k * PX + line;
      if (!water[q]) continue;
      let v = 0, n = 0;
      for (let o = Math.max(-2, -k); o <= Math.min(2, PX - 1 - k); o++) { const j = q + o * stride; if (water[j]) { v += from[j]; n++; } }
      to[q] = v / n;
    }
  };
  const done = [];
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < src.length; i++) src[i] = rgba[i * 4 + c];
    sweep(src, tmp, 1, radius, true); sweep(tmp, src, PX, radius, true);
    sweep(src, tmp, 1, radius, false); sweep(tmp, src, PX, radius, false);
    blur(src, tmp, 1); blur(tmp, src, PX);
    done.push(src.slice());
  }
  for (let i = 0; i < src.length; i++) if (water[i]) { const w = step(100, 122, done[2][i]); if (w > 0) for (let c = 0; c < 3; c++) rgba[i * 4 + c] += (done[c][i] + 0.5 - rgba[i * 4 + c]) * w; }
}
/** Separates land and water colours at the shore; returns RGBA with the shore distance in alpha. */
function paint(px, { share, dist, photo }, calm) {
  // Photo and map disagree by a pixel or so. Land pixels that caught some water get their colour
  // from clean land next to them, working outwards from the inside.
  let holes = [];
  const bad = new Uint8Array(PX * PX);
  for (let i = 0; i < share.length; i++) {
    if (share[i] > 0.5 || dist[i] < -3.5) continue;
    if (dist[i] > -0.9 || clear(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]) > 0.15) { bad[i] = 1; holes.push(i); }
  }
  for (let round = 0; round < 5 && holes.length; round++) {
    const fixed = [], rest = [];
    for (const i of holes) {
      const x = i % PX, y = (i - x) / PX;
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= PX || y + dy < 0 || y + dy >= PX) continue;
        const j = i + dy * PX + dx;
        if (bad[j] || share[j] > 0.5) continue;
        r += px[j * 3]; g += px[j * 3 + 1]; b += px[j * 3 + 2]; c++;
      }
      if (c) fixed.push([i, r / c, g / c, b / c]); else rest.push(i);
    }
    for (const [i, r, g, b] of fixed) { px[i * 3] = r; px[i * 3 + 1] = g; px[i * 3 + 2] = b; bad[i] = 0; }
    holes = rest;
  }
  // Mean colour of clear water in the surroundings, near ones first: odd pixels take it over.
  const Q = 10, K = PX / Q, grid = new Float32Array(K * K * 4);
  for (let i = 0; i < share.length; i++) if (share[i] > 0.5 && !photo[i] && dist[i] > 1 && clear(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]) > 0.9) { const o = (Math.floor(i / PX / Q) * K + Math.floor((i % PX) / Q)) * 4; for (let c = 0; c < 3; c++) grid[o + c] += px[i * 3 + c]; grid[o + 3]++; }
  const fill = new Float32Array(K * K * 3).fill(-1);
  for (const r of [1, 4, 12]) {
    // Running sums make the larger neighbourhoods cheap.
    const sum = new Float64Array((K + 1) * (K + 1) * 4), at = (x, y) => (Math.max(0, Math.min(K, y)) * (K + 1) + Math.max(0, Math.min(K, x))) * 4;
    for (let y = 0; y < K; y++) for (let x = 0; x < K; x++) for (let c = 0; c < 4; c++) sum[at(x + 1, y + 1) + c] = grid[(y * K + x) * 4 + c] + sum[at(x, y + 1) + c] + sum[at(x + 1, y) + c] - sum[at(x, y) + c];
    for (let y = 0; y < K; y++) for (let x = 0; x < K; x++) {
      const o = (y * K + x) * 3, box = (c) => sum[at(x + r + 1, y + r + 1) + c] - sum[at(x - r, y + r + 1) + c] - sum[at(x + r + 1, y - r) + c] + sum[at(x - r, y - r) + c];
      if (fill[o] < 0 && box(3) > 40) for (let c = 0; c < 3; c++) fill[o + c] = box(c) / box(3);
    }
  }
  const around = (i, c) => { const v = fill[(Math.floor(i / PX / Q) * K + Math.floor((i % PX) / Q)) * 3 + c]; return v < 0 ? SHALLOW[c] : v; };
  const out = Buffer.allocUnsafe(PX * PX * 4), water = new Uint8Array(PX * PX);
  let specks = 0;
  for (let i = 0; i < share.length; i++) {
    const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
    // Lakes and rivers keep the photo; the globe colours them itself where it wants them blue.
    const m = share[i] > 0.5 && !photo[i] ? (1 - clear(r, g, b)) * (1 - step(120, 175, Math.min(r, g, b))) : 0; // ice stays
    water[i] = share[i] > 0.5 && !photo[i] && Math.min(r, g, b) < 110 ? 1 : 0;
    if (m > 0.05) specks++;
    // Silt near a coast lies in shallow water; farther out, trust the water around.
    const coast = m > 0 ? step(7.5, 3, dist[i]) : 0;
    out[i * 4] = r + ((m > 0 ? around(i, 0) : 0) * (1 - coast) + SHALLOW[0] * coast - r) * m;
    out[i * 4 + 1] = g + ((m > 0 ? around(i, 1) : 0) * (1 - coast) + SHALLOW[1] * coast - g) * m;
    out[i * 4 + 2] = b + ((m > 0 ? around(i, 2) : 0) * (1 - coast) + SHALLOW[2] * coast - b) * m;
    out[i * 4 + 3] = Math.round(128 + (dist[i] / REACH) * 126); // 2..254, never fully transparent
  }
  if (calm && specks) calmWater(out, water, calm);
  return out;
}

// ---------------------------------------------------------------- tiles
async function build(arg) {
  const [name, shard, shards] = arg.split(':'); // e.g. C1:0:2, the first half of C1's tiles
  const t0 = Date.now();
  sharp.concurrency(2);
  sharp.cache(false);
  const { data, info } = await sharp(`${SRC}${name}.jpg`, { limitInputPixels: false }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  let made = 0;
  const cut = async (level, col, row, left, top, size) => {
    const region = Buffer.allocUnsafe(size * size * 3);
    for (let y = 0; y < size; y++) data.copy(region, y * size * 3, ((top + y) * W + left) * 3, ((top + y) * W + left + size) * 3);
    if (level >= 4) {
      // Open ocean is dark blue: any land, ice or shallow bank has some red in it.
      let red = 0;
      for (let i = 0; i < region.length && red < 30; i += 3 * 7) if (region[i] > 45) red++;
      if (red < 30) return;
    }
    const raw = { width: size, height: size, channels: 3 };
    const px = size === PX ? region : await sharp(region, { raw, limitInputPixels: false }).resize(PX, PX, { kernel: 'lanczos3' }).raw().toBuffer();
    const deg = 180 / 2 ** level;
    const rgba = paint(px, shoreline(-180 + col * deg, 90 - row * deg, deg, 2), [0, 0, 0, 3, 5, 9][level]);
    mkdirSync(`${OUT}${level}`, { recursive: true });
    await sharp(rgba, { raw: { width: PX, height: PX, channels: 4 } }).webp({ quality: QUALITY[level], effort: 3, smartSubsample: true }).toFile(`${OUT}${level}/${col}_${row}.webp`);
    made++;
  };
  const jobs = [];
  if (name === 'global') {
    for (let L = 0; L <= 3; L++) { const s = 10800 / 2 ** L; for (let r = 0; r < 2 ** L; r++) for (let c = 0; c < 2 ** (L + 1); c++) jobs.push([L, c, r, c * s, r * s, s]); }
  } else {
    const i = 'ABCD'.indexOf(name[0]), half = Number(name[1]) - 1;
    for (const L of [4, 5]) {
      const per = 2 ** (L - 1), s = 21600 / per, deg = 180 / 2 ** L;
      for (let r = 0; r < per; r++) for (let c = 0; c < per; c++) {
        const col = i * per + c, row = half * per + r, w = -180 + col * deg, n = 90 - row * deg;
        if (L === 5 && !DETAIL.some(([dw, ds, de, dn]) => w < de && w + deg > dw && n > ds && n - deg < dn)) continue;
        jobs.push([L, col, row, c * s, r * s, s]);
      }
    }
  }
  const mine = jobs.filter((_, i) => !shards || i % shards === +shard);
  await Promise.all(Array.from({ length: 2 }, async () => { for (let j; (j = mine.shift()); ) await cut(...j); }));
  console.log(`${arg}: ${made} tiles, ${Math.round((Date.now() - t0) / 1000)} s`);
}

// ---------------------------------------------------------------- run
const only = process.argv[2];
if (only) await build(only);
else {
  const t0 = Date.now(), todo = SOURCES.filter((s) => existsSync(`${SRC}${s}.jpg`) || console.warn(`missing ${s}.jpg`)).flatMap((s) => (/^(global|[BC]1)$/.test(s) ? [0, 1, 2].map((i) => `${s}:${i}:3`) : [s]));
  rmSync(OUT, { recursive: true, force: true });
  const run = (s) => new Promise((ok, no) => {
    let err = '';
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), s], { stdio: ['ignore', 'inherit', 'pipe'] });
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => (c ? no(new Error(`${s} failed\n${err}`)) : ok()));
  });
  await Promise.all(Array.from({ length: 12 }, async () => { for (let s; (s = todo.shift()); ) await run(s); }));
  rmSync(BASE5, { recursive: true, force: true });
  if (existsSync(`${OUT}5`)) renameSync(`${OUT}5`, BASE5); else mkdirSync(BASE5, { recursive: true });
  mkdirSync(FINAL, { recursive: true });
  for (let L = 0; L <= 4; L++) { rmSync(`${FINAL}${L}`, { recursive: true, force: true }); renameSync(`${OUT}${L}`, `${FINAL}${L}`); }
  const made = [0, 1, 2, 3, 4, 5, 6, 7].filter((L) => existsSync(`${FINAL}${L}`)).flatMap((L) => readdirSync(`${FINAL}${L}`).map((f) => `${L}/${f.replace('.webp', '')}`)).sort();
  writeFileSync(`${FINAL}tiles.json`, JSON.stringify(made));
  console.log(`${made.length} tiles in ${Math.round((Date.now() - t0) / 1000)} s`);
}
