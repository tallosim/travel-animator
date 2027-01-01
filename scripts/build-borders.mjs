/**
 * data/borders/<CC>.json : what the country highlight needs, as a list of areas
 *   { r: rings, l: land borders }, plus how far the area must grow to reach over the coast.
 *
 * Coasts are not stored: the globe outlines them from its own shoreline, so that they always match
 * the picture. Areas therefore include the sea near the coast, and only borders on land are lines.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { CACHE, OUTPUT, config, isoOf, outlines } from './config.mjs';
import { REACH } from './shoreline.mjs';

const COARSE = `${CACHE}borders/`, EXACT = `${CACHE}boundaries/`, EARTH = `${OUTPUT}earth/`, OUT = `${OUTPUT}data/borders/`;
/** Country code -> its areas: from Overture Maps with regions, otherwise Natural Earth's outlines, which are there anyway and fine for the world map. */
const light = config.regions.length ? null : Map.groupBy(outlines().filter((f) => /^[A-Z]{2}$/.test(isoOf(f.properties))), (f) => isoOf(f.properties));
const codes = light ? [...light.keys()] : readdirSync(COARSE).filter((f) => f.endsWith('.gz')).map((f) => f.slice(0, 2));
const coarse = (cc) => (light ? light.get(cc).flatMap(({ geometry: g }) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)) : JSON.parse(gunzipSync(readFileSync(`${COARSE}${cc}.json.gz`))));
const wantExact = new Set(config.regions.flatMap((r) => r.exactBorders));
const UNIT = 1e4, PX = 1350;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// ---- is there open sea here? Read from the finished tiles, best level first.
const tiles = new Map(), have = new Set(JSON.parse(readFileSync(`${EARTH}tiles.json`, 'utf8')));
async function shore(lon, lat, top) {
  for (let L = top; L >= 0; L--) {
    const deg = 180 / 2 ** L, u = (lon + 180) / deg, v = (90 - lat) / deg, k = `${L}/${Math.floor(u)}_${Math.floor(v)}`;
    if (!have.has(k)) continue;
    let t = tiles.get(k);
    if (!t) { t = sharp(`${EARTH}${k}.webp`).extractChannel(3).raw().toBuffer(); tiles.set(k, t); if (tiles.size > 400) tiles.delete(tiles.keys().next().value); }
    return (((await t)[Math.min(PX - 1, Math.floor((v % 1) * PX)) * PX + Math.min(PX - 1, Math.floor((u % 1) * PX))] - 128) / 126) * REACH;
  }
  return -REACH;
}
const atSea = async (lon, lat) => (await shore(lon, lat, 7)) > 1.7;

// The coarse areas end at the coast and share their vertices along common borders, so there a
// border on land is simply a stretch that belongs to two countries.
const owners = new Map(), key = ([x, y]) => Math.round(x * 1e5) * 4e7 + Math.round(y * 1e5);
for (const cc of codes) {
  for (const rings of coarse(cc)) for (const r of rings) for (const p of r) { const k = key(p), o = owners.get(k); if (o === undefined) owners.set(k, cc); else if (o !== cc) owners.set(k, '*'); }
}

function simplify(p, tol, kx) {
  const n = p.length, keep = new Uint8Array(n), stack = [];
  let far = 0, best = -1;
  for (let i = 0; i < n; i++) { const d = ((p[i][0] - p[0][0]) * kx) ** 2 + (p[i][1] - p[0][1]) ** 2; if (d > best) { best = d; far = i; } }
  keep[0] = keep[far] = keep[n - 1] = 1;
  stack.push([0, far], [far, n - 1]);
  while (stack.length) {
    const [i, j] = stack.pop(), ax = p[i][0] * kx, ay = p[i][1], dx = p[j][0] * kx - ax, dy = p[j][1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = tol * tol;
    for (let m = i + 1; m < j; m++) {
      const x = p[m][0] * kx - ax, y = p[m][1] - ay, t = len ? Math.max(0, Math.min(1, (x * dx + y * dy) / len)) : 0, d = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => keep[i]);
}
const area = (r) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return Math.abs(a / 2); };
const code = (pts) => { const o = []; let px = 0, py = 0; for (const [lon, lat] of pts) { const a = Math.round(lon * UNIT), b = Math.round(lat * UNIT); o.push(a - px, b - py); px = a; py = b; } return o; };

/** The stretches of a ring that run over land. */
async function onLand(ring, exact) {
  const runs = [], step = 0.004;
  let run = [];
  if (!exact) for (const p of ring) { if (owners.get(key(p)) === '*') run.push(p); else { if (run.length > 1) runs.push(run); run = []; } }
  else for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i], [px, py] = ring[Math.max(0, i - 1)], k = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / step));
    for (let j = i ? 1 : k; j <= k; j++) {
      const p = [px + ((x - px) * j) / k, py + ((y - py) * j) / k];
      if (await atSea(...p)) { if (run.length > 1) runs.push(run); run = []; } else run.push(p);
    }
  }
  if (run.length > 1) runs.push(run);
  const kx = Math.cos((ring[0][1] * Math.PI) / 180);
  return runs.map((r) => simplify(r, exact ? 0.0003 : 0.002, kx)).filter((r) => r.length > 1);
}

let bytes = 0, points = 0;
const todo = [...codes];
const count = todo.length;
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let cc; (cc = todo.shift()); ) {
    const exact = wantExact.has(cc) && existsSync(`${EXACT}${cc}.json.gz`), polys = exact ? JSON.parse(gunzipSync(readFileSync(`${EXACT}${cc}.json.gz`))) : coarse(cc), out = [];
    const biggest = Math.max(...polys.map((p) => area(p[0]))), small = Math.min(biggest * 0.99, exact ? 1e-5 : 1e-4);
    for (const rings of polys) {
      if (area(rings[0]) < small) continue;
      const kx = Math.cos((rings[0][0][1] * Math.PI) / 180), r = [], l = [];
      for (const ring of rings) {
        const s = simplify(ring, exact ? 0.0004 : 0.002, kx);
        if (s.length < 4) continue;
        r.push(code(s.slice(0, -1)));
        for (const run of await onLand(ring, exact)) { l.push(code(run)); points += run.length; }
      }
      if (r.length) out.push({ r, l });
    }
    const text = JSON.stringify({ grow: exact ? 0 : 0.02, areas: out });
    writeFileSync(`${OUT}${cc}.json`, text);
    bytes += text.length;
  }
}));
console.log(`${count} countries, ${(bytes / 1e6).toFixed(1)} MB, ${points} points on land borders`);
