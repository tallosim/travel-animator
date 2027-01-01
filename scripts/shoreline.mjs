/** Where water is, from the OpenStreetMap shapes that fetch-water.mjs saved. */
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CACHE } from './config.mjs';
import { CELL } from './split-ocean.mjs';

const WATER = `${CACHE}inland/`, OCEAN = `${CACHE}ocean/`;
export const PX = 1350; // tile side

// ---------------------------------------------------------------- water mask
const cache = new Map();
function waterTile(z, x, y) {
  const k = `${z}_${x}_${y}`;
  let polys = cache.get(k);
  if (!polys) {
    const file = `${WATER}${k}.json.gz`, n = 2 ** z * 4096;
    polys = !existsSync(file) ? [] : JSON.parse(gunzipSync(readFileSync(file))).map((rings) => rings.map((r) => {
      const out = new Float64Array(r.length);
      for (let i = 0; i < r.length; i += 2) {
        out[i] = ((x * 4096 + r[i]) / n) * 360 - 180;
        out[i + 1] = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * 4096 + r[i + 1])) / n))) * 180) / Math.PI;
      }
      return out;
    }));
    cache.set(k, polys);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  return polys;
}
/** Sea polygons of one cell, see split-ocean.mjs. */
function oceanCell(set, x, y) {
  const k = `${set}/${x}_${y}`;
  let polys = cache.get(k);
  if (!polys) {
    polys = [];
    for (let i = 0; i < 8; i++) {
      const file = `${OCEAN}${k}.${i}.i32`;
      if (!existsSync(file)) continue;
      const b = readFileSync(file), v = new Int32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
      for (let at = 0; at < v.length; ) {
        const n = v[at], sizes = v.subarray(at + 1, at + 1 + n);
        at += 1 + n;
        polys.push([...sizes].map((len) => { const r = new Float64Array(len); for (let q = 0; q < len; q++) r[q] = v[at + q] / 1e6; at += len; return r; }));
      }
    }
    cache.set(k, polys);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  return polys;
}
const PAD = 14; // pixels looked at beyond the tile, so that edges match up
export const REACH = 8; // shore distances are kept up to this many pixels
const NARROW = 3; // half the width, in pixels, below which sea is not drawn as sea
export const INLAND = 1.5; // lakes and rivers stop at this distance, which tells them from the sea
/** Per pixel of a tile: share of water (0..1), signed distance to the shore (pixels, positive on water), whether the water is inland or too narrow to outline, and whether it keeps the photo (lakes and rivers). */
export function shoreline(w, n, deg, SUB = 3) {
  const set = deg < 6 ? 'fine' : 'world', z = deg < 6 ? 9 : 5;
  const S = (PX + 2 * PAD) * SUB, wet = new Uint8Array(S * S), N = 2 ** z, k = (PX / deg) * SUB, off = PAD * SUB;
  const edge = (PAD / PX) * deg, top = n + edge, bottom = n - deg - edge;
  const row = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return Math.max(0, Math.min(N - 1, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N))); };
  const fill = (polys, turn, value) => {
    for (const rings of polys) {
      const hits = new Map();
      for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        let ya = (n - r[j + 1]) * k + off, yb = (n - r[i + 1]) * k + off, xa = (r[j] + turn * 360 - w) * k + off, xb = (r[i] + turn * 360 - w) * k + off;
        if (ya === yb) continue;
        if (ya > yb) [ya, yb, xa, xb] = [yb, ya, xb, xa];
        for (let q = Math.max(0, Math.ceil(ya - 0.5)); q < Math.min(S, Math.ceil(yb - 0.5)); q++) {
          const at = xa + ((xb - xa) * (q + 0.5 - ya)) / (yb - ya), h = hits.get(q);
          if (h) h.push(at); else hits.set(q, [at]);
        }
      }
      for (const [q, xs] of hits) {
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) {
          const a = Math.max(0, Math.ceil(xs[i] - 0.5)), b = Math.min(S, Math.ceil(xs[i + 1] - 0.5));
          if (b > a) wet.fill(value, q * S + a, q * S + b);
        }
      }
    }
  };
  for (let x = Math.floor(((w - edge + 180) / 360) * N); x <= Math.floor(((w + deg + edge + 180) / 360) * N); x++) for (let y = row(top); y <= row(bottom); y++) {
    const turn = Math.floor(x / N); // tiles past the date line come from the other side
    fill(waterTile(z, x - turn * N, y), turn, 1);
  }
  const C = CELL[set], across = 360 / C;
  for (let x = Math.floor((w - edge + 180) / C); x <= Math.floor((w + deg + edge + 180) / C); x++) for (let y = Math.max(0, Math.floor((90 - top) / C)); y <= Math.min(across / 2 - 1, Math.floor((90 - bottom) / C)); y++) {
    const turn = Math.floor(x / across);
    fill(oceanCell(set, x - turn * across, y), turn, 2);
  }
  // The tiles end at 85 degrees; north of that is the Arctic Ocean.
  const arctic = Math.min(S, Math.max(0, Math.round((n - 85.04) * k + off)));
  if (arctic > 0) wet.fill(2, 0, arctic * S);

  const share = new Float32Array(PX * PX), dist = new Float32Array(PX * PX), inland = new Uint8Array(PX * PX), photo = new Uint8Array(PX * PX);
  // Sea too narrow to draw, like harbour basins and thin inlets, counts as inland water: it gets no
  // outline, but keeps the colour of the sea. Done by shrinking the sea by NARROW pixels and growing it back.
  const sea = wet.map((v) => (v === 2 ? 1 : 0)), gone = (NARROW + 1) * SUB;
  const hasSea = sea.includes(1);
  if (hasSea && sea.includes(0)) {
    const deep = spread(sea, 0, S, gone).map((v) => (v > NARROW * SUB ? 1 : 0)), back = spread(Uint8Array.from(deep), 1, S, gone);
    // Against the rim of the working area nothing is known about the width: leave it.
    for (let i = 0; i < sea.length; i++) if (sea[i] && back[i] > NARROW * SUB + 0.5) { const x = i % S, y = (i - x) / S, rim = gone + 2; if (x > rim && y > rim && x < S - rim && y < S - rim) { sea[i] = 0; wet[i] = 3; } }
  }
  const first = wet[0];
  if (wet.every((v) => v === first)) { share.fill(first ? 1 : 0); dist.fill(first === 2 ? REACH : first ? INLAND : -REACH); inland.fill(first === 1 ? 1 : 0); photo.fill(inland[0]); return { share, dist, inland, photo }; }
  const any = wet.map((v) => (v ? 1 : 0)), far = (REACH + 1) * SUB, toLand = spread(any, 0, S, far), toWater = spread(any, 1, S, far);
  // Distance to the sea's shore, slightly blurred so that its outline runs smoothly.
  const B = 4, W = PX + 2 * B;
  let coast = new Float32Array(W * W).fill(-REACH);
  if (hasSea) {
    const out = spread(sea, 0, S, far), into = spread(sea, 1, S, far), m = SUB * SUB * SUB;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      let d = 0;
      for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) { const q = (off + (y - B) * SUB + j) * S + off + (x - B) * SUB + i; d += sea[q] ? out[q] - 0.5 : 0.5 - into[q]; }
      coast[y * W + x] = Math.max(-REACH, Math.min(REACH, d / m));
    }
    for (const stride of [1, W, 1, W, 1, W, 1, W]) { const a = coast, o = a.slice(); for (let i = W; i < a.length - W; i++) o[i] = (a[i - stride] + 2 * a[i] + a[i + stride]) / 4; coast = o; }
  }
  for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
    let c = 0, d = 0, salt = 0;
    for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) {
      const q = (off + y * SUB + j) * S + off + x * SUB + i;
      c += any[q];
      if (wet[q] > 1) salt++;
      d += any[q] ? toLand[q] - 0.5 : 0.5 - toWater[q];
    }
    const o = y * PX + x, m = SUB * SUB, s = coast[(y + B) * W + x + B], lake = Math.min(INLAND, d / m / SUB);
    // Right behind the smoothed coast the unsmoothed water would poke out: let the sea decide there.
    dist[o] = s > -1.2 && lake < INLAND * 0.9 ? s : Math.max(s, lake, -REACH);
    share[o] = dist[o] > 0 ? Math.max(0.51, c / m) : Math.min(0.5, c / m);
    inland[o] = dist[o] > 0 && s <= 0 ? 1 : 0;
    photo[o] = inland[o] && salt * 2 < c ? 1 : 0;
  }
  return { share, dist, inland, photo };
}
/** Distance to the nearest cell of the given kind: two sweeps of a 5x5 chamfer (within 2 %). */
function spread(cells, kind, S, far) {
  const d = new Float32Array(S * S), A = 1, B = 1.4142, C = 2.2361;
  for (let i = 0; i < d.length; i++) d[i] = cells[i] === kind ? 0 : far;
  for (const dir of [1, -1]) for (let yy = 2; yy < S - 2; yy++) {
    const y = dir > 0 ? yy : S - 1 - yy, up = -dir * S;
    for (let xx = 2; xx < S - 2; xx++) {
      const q = y * S + (dir > 0 ? xx : S - 1 - xx);
      let v = d[q];
      if (v === 0) continue;
      let t = d[q - dir] + A; if (t < v) v = t;
      t = d[q + up] + A; if (t < v) v = t;
      t = d[q + up - 1] + B; if (t < v) v = t;
      t = d[q + up + 1] + B; if (t < v) v = t;
      t = d[q + up - 2] + C; if (t < v) v = t;
      t = d[q + up + 2] + C; if (t < v) v = t;
      t = d[q + 2 * up - 1] + C; if (t < v) v = t;
      t = d[q + 2 * up + 1] + C; if (t < v) v = t;
      d[q] = v;
    }
  }
  return d;
}
