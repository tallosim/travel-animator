/**
 * Cuts the OpenStreetMap sea polygons (fetch-water.mjs) into small files that shoreline.mjs can
 * look up: fine/ for the configured regions (25 m tolerance), world/ for everything (120 m).
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CACHE, SEA, detailBoxes } from './config.mjs';

const DIR = `${CACHE}ocean/`, SHP = `${DIR}${SEA.mercator ? 'simplified_' : ''}water_polygons.shp`;
// The simplified file is in metres of the Mercator projection.
const M = 180 / 20037508.342789244, lonOf = (x) => (SEA.mercator ? x * M : x), latOf = (y) => (SEA.mercator ? (Math.atan(Math.sinh((y * M * Math.PI) / 180)) * 180) / Math.PI : y);
export const CELL = { fine: 180 / 64, world: 180 / 16 }; // degrees
const DETAIL = detailBoxes.map(([w, s, e, n]) => [w - 0.1, s - 0.1, e + 0.1, n + 0.1]), TOL = { fine: 0.00022, world: 0.0011 }, WORKERS = 8;

function simplify(p, tol, kx) {
  const n = p.length / 2, keep = new Uint8Array(n);
  let far = 0, best = -1;
  for (let i = 0; i < n; i++) { const d = ((p[i * 2] - p[0]) * kx) ** 2 + (p[i * 2 + 1] - p[1]) ** 2; if (d > best) { best = d; far = i; } }
  keep[0] = keep[far] = keep[n - 1] = 1;
  const stack = [0, far, far, n - 1];
  while (stack.length) {
    const j = stack.pop(), i = stack.pop(), ax = p[i * 2] * kx, ay = p[i * 2 + 1], dx = p[j * 2] * kx - ax, dy = p[j * 2 + 1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = tol * tol;
    for (let m = i + 1; m < j; m++) {
      const x = p[m * 2] * kx - ax, y = p[m * 2 + 1] - ay, t = len ? Math.max(0, Math.min(1, (x * dx + y * dy) / len)) : 0, d = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push(i, k, k, j); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(p[i * 2] * 1e6), Math.round(p[i * 2 + 1] * 1e6));
  return out;
}

function part(me) {
  const fd = openSync(SHP, 'r'), size = fstatSync(fd).size, head = Buffer.alloc(8), cells = { fine: new Map(), world: new Map() };
  for (let at = 100, no = 0; at < size; no++) {
    readSync(fd, head, 0, 8, at);
    const bytes = head.readInt32BE(4) * 2;
    if (no % WORKERS === me) {
      const b = Buffer.alloc(bytes);
      readSync(fd, b, 0, bytes, at + 8);
      if (b.readInt32LE(0) === 5) {
        const [w, s, e, n] = [4, 12, 20, 28].map((o, i) => (i % 2 ? latOf : lonOf)(b.readDoubleLE(o))), parts = b.readInt32LE(36), points = b.readInt32LE(40), base = 44 + parts * 4;
        const rings = Array.from({ length: parts }, (_, i) => { const a = b.readInt32LE(44 + i * 4), z = i + 1 < parts ? b.readInt32LE(48 + i * 4) : points, r = new Float64Array((z - a) * 2); for (let k = 0; k < r.length; k++) r[k] = (k % 2 ? latOf : lonOf)(b.readDoubleLE(base + a * 16 + k * 8)); return r; });
        for (const set of ['fine', 'world']) {
          if (set === 'fine' && !DETAIL.some(([dw, ds, de, dn]) => w < de && e > dw && s < dn && n > ds)) continue;
          const kx = Math.cos((((s + n) / 2) * Math.PI) / 180), coded = rings.map((r) => simplify(r, TOL[set], kx)).filter((r) => r.length >= 8);
          if (!coded.length) continue;
          const blob = [coded.length, ...coded.map((r) => r.length)], c = CELL[set];
          for (let x = Math.floor((w + 180) / c); x <= Math.floor((e + 180) / c); x++) for (let y = Math.floor((90 - n) / c); y <= Math.floor((90 - s) / c); y++) {
            const k = `${x}_${y}`, list = cells[set].get(k) ?? [];
            list.push(Int32Array.from(blob), ...coded.map((r) => Int32Array.from(r)));
            cells[set].set(k, list);
          }
        }
      }
    }
    at += 8 + bytes;
  }
  closeSync(fd);
  for (const set of ['fine', 'world']) for (const [k, list] of cells[set]) writeFileSync(`${DIR}${set}/${k}.${me}.i32`, Buffer.concat(list.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))));
}

const main = process.argv[1] === fileURLToPath(import.meta.url); // not when shoreline.mjs imports CELL
if (main && process.argv[2]) part(Number(process.argv[2]));
else if (main) {
  const t0 = Date.now();
  if (!existsSync(SHP)) execFileSync('unzip', ['-joq', SEA.zip, '*water_polygons.shp', '-d', DIR]);
  for (const set of ['fine', 'world']) { rmSync(DIR + set, { recursive: true, force: true }); mkdirSync(DIR + set, { recursive: true }); }
  await Promise.all(Array.from({ length: WORKERS }, (_, i) => new Promise((ok, no) => spawn(process.execPath, [fileURLToPath(import.meta.url), String(i)], { stdio: ['ignore', 'inherit', 'inherit'] }).on('exit', (c) => (c ? no(new Error('failed')) : ok())))));
  rmSync(SHP);
  console.log(`sea split in ${Math.round((Date.now() - t0) / 1000)} s`);
}
