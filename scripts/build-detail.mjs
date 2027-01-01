/**
 * Levels 5-7 of the map (500, 250 and 125 m per pixel) for the configured regions.
 *
 * Detail comes from Sentinel-2 (148 m), colour from NASA's image: both are averaged over ~7 km
 * cells, and each Sentinel pixel is scaled by NASA mean / Sentinel mean. The map therefore keeps one
 * look at every zoom. Water is painted from the OpenStreetMap shapes, as in build-textures.mjs.
 *
 * Usage: node build-detail.mjs [col_row ...]   level-5 tiles to build; all by default
 */
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { CACHE, OUTPUT, config } from './config.mjs';
import { PX, REACH, shoreline } from './shoreline.mjs';

const BASE = `${CACHE}nasa-5/`, S2 = `${CACHE}sentinel/`, LOW = `${CACHE}tone/`, NEW = `${CACHE}detail-new/`, EARTH = `${OUTPUT}earth/`;
const { detailLevel: TOP, sentinel: SENTINEL } = config.imagery;
const DEG = 180 / 32, SQ = 750, CELLS = 90, CP = PX / CELLS; // degrees per level-5 tile; Sentinel pixels per degree; colour cells per tile
const CONTRAST = 1.35; // the composite is hazier than NASA's image
const BIG = PX * 4, SHALLOW = [26, 71, 128], LAKE = [24, 36, 34], QUALITY = { 5: 76, 6: 72, 7: 66 };
sharp.cache(false);
sharp.concurrency(1);

const pad = (v, n) => String(Math.abs(v)).padStart(n, '0');
const fileOf = (la, lo) => `${S2}${la < 0 ? 'S' : 'N'}${pad(la, 2)}${lo < 0 ? 'W' : 'E'}${pad(lo, 3)}.webp`;
const west = (col) => -180 + col * DEG, north = (row) => 90 - row * DEG;

/** Sentinel pixels covering a level-5 tile plus a margin: { px, W, H, x0, y0 } on the global 750-per-degree grid. */
async function mosaic(col, row) {
  const M = 4, x0 = Math.floor((west(col) + 180) * SQ) - M, y0 = Math.floor((90 - north(row)) * SQ) - M;
  const W = Math.ceil(DEG * SQ) + 2 * M + 1, H = W, px = Buffer.alloc(W * H * 3);
  for (let gy = Math.floor(y0 / SQ); gy * SQ < y0 + H; gy++) for (let gx = Math.floor(x0 / SQ); gx * SQ < x0 + W; gx++) {
    const file = fileOf(90 - gy - 1, gx - 180);
    if (!existsSync(file)) continue;
    const src = await sharp(file).raw().toBuffer(), left = Math.max(x0, gx * SQ), right = Math.min(x0 + W, (gx + 1) * SQ);
    for (let y = Math.max(y0, gy * SQ); y < Math.min(y0 + H, (gy + 1) * SQ); y++)
      src.copy(px, ((y - y0) * W + left - x0) * 3, ((y - gy * SQ) * SQ + left - gx * SQ) * 3, ((y - gy * SQ) * SQ + right - gx * SQ) * 3);
  }
  return { px, W, H, x0, y0 };
}
/** Alpha value that stands for a distance to the shore, in pixels. */
const A = (d) => 128 + (d / REACH) * 126;
const base = (col, row) => sharp(`${BASE}${col}_${row}.webp`).raw().toBuffer();

// ---- step 1: mean land colour per cell, in NASA's image and in Sentinel's
async function measure(col, row) {
  const nasa = await base(col, row), m = await mosaic(col, row), out = new Float32Array(CELLS * CELLS * 8);
  for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
    const i = (y * PX + x) * 4;
    if (nasa[i + 3] > A(-0.7)) continue; // water, or right at the shore
    const o = (Math.floor(y / CP) * CELLS + Math.floor(x / CP)) * 8;
    for (let c = 0; c < 3; c++) out[o + c] += nasa[i + c];
    out[o + 3]++;
  }
  const fx = (west(col) + 180) * SQ, fy = (90 - north(row)) * SQ, k = PX / (DEG * SQ);
  for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
    const bx = Math.floor((x + m.x0 + 0.5 - fx) * k), by = Math.floor((y + m.y0 + 0.5 - fy) * k), q = (y * m.W + x) * 3;
    if (bx < 0 || by < 0 || bx >= PX || by >= PX || nasa[(by * PX + bx) * 4 + 3] > A(-0.7) || m.px[q] + m.px[q + 1] + m.px[q + 2] < 12) continue;
    const o = (Math.floor(by / CP) * CELLS + Math.floor(bx / CP)) * 8;
    for (let c = 0; c < 3; c++) out[o + 4 + c] += m.px[q + c];
    out[o + 7]++;
  }
  writeFileSync(`${LOW}${col}_${row}.f32`, Buffer.from(out.buffer));
}

/** Blurred cell colours around a tile, sampled smoothly; empty cells take the colour of their surroundings. */
function tone(col, row) {
  const P = 24, N = CELLS + 2 * P, grid = new Float32Array(N * N * 8);
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const f = `${LOW}${col + i}_${row + j}.f32`;
    if (!existsSync(f)) continue;
    const b = readFileSync(f), v = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
    for (let y = 0; y < CELLS; y++) for (let x = 0; x < CELLS; x++) {
      const gx = x + i * CELLS + P, gy = y + j * CELLS + P;
      if (gx >= 0 && gy >= 0 && gx < N && gy < N) grid.set(v.subarray((y * CELLS + x) * 8, (y * CELLS + x) * 8 + 8), (gy * N + gx) * 8);
    }
  }
  const blur = (sigma) => {
    const r = Math.ceil(sigma * 2.5), w = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma ** 2)));
    let a = grid;
    for (const stride of [1, N]) {
      const o = new Float32Array(a.length);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let d = -r; d <= r; d++) {
        const p = stride === 1 ? x + d : y + d;
        if (p < 0 || p >= N) continue;
        const from = (y * N + x + d * stride) * 8, to = (y * N + x) * 8;
        for (let c = 0; c < 8; c++) o[to + c] += a[from + c] * w[d + r];
      }
      a = o;
    }
    return a;
  };
  const fine = blur(0.8), wide = blur(7), out = new Float32Array(N * N * 6), typical = [62, 72, 36, 62, 70, 58];
  for (let i = 0; i < N * N; i++) for (const s of [0, 4]) {
    const nf = fine[i * 8 + s + 3], nw = wide[i * 8 + s + 3];
    for (let c = 0; c < 3; c++) out[i * 6 + (s ? 3 : 0) + c] = nf > 12 ? fine[i * 8 + s + c] / nf : nw > 0.5 ? wide[i * 8 + s + c] / nw : typical[(s ? 3 : 0) + c];
  }
  // NASA's picture is from July, winter in Patagonia. Where it is white but Sentinel saw bare ground,
  // the snow colour would smear over the land: use a plain earth tone at Sentinel's brightness.
  for (let i = 0; i < N * N; i++) {
    const o = i * 6, k = (out[o] + out[o + 1] + out[o + 2]) / Math.max(20, out[o + 3] + out[o + 4] + out[o + 5]), t = Math.max(0, Math.min(1, (k - 1.15) / 0.5)), w = t * t * (3 - 2 * t);
    if (w > 0) for (const [c, earth] of [1.02, 0.98, 0.7].entries()) out[o + c] += (out[o + 3 + c] * earth - out[o + c]) * w;
  }
  return { out, N, P };
}

/** Mitchell filter weights for resampling n outputs; at(i) is the source position of output i. */
function kernel(n, at) {
  const first = new Int32Array(n), w = new Float32Array(n * 4);
  const f = (x) => { x = Math.abs(x); return x < 1 ? (7 * x ** 3 - 12 * x ** 2 + 16 / 3) / 6 : x < 2 ? ((-7 / 3) * x ** 3 + 12 * x ** 2 - 20 * x + 32 / 3) / 6 : 0; };
  for (let i = 0; i < n; i++) { const p = at(i); first[i] = Math.floor(p) - 1; for (let t = 0; t < 4; t++) w[i * 4 + t] = f(p - first[i] - t); }
  return { first, w };
}

/** Removes puddles thinner than about a pixel: streams that would show up as dashes. */
function dropThreads(dist, size) {
  const seen = new Uint8Array(dist.length), stack = [];
  for (let s = 0; s < dist.length; s++) {
    if (seen[s] || dist[s] <= 0) continue;
    const part = [s];
    let max = 0, edge = false;
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % size;
      if (dist[i] > max) max = dist[i];
      if (x === 0 || x === size - 1 || i < size || i >= dist.length - size) edge = true;
      for (const j of [x ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size]) if (j >= 0 && j < dist.length && !seen[j] && dist[j] > 0) { seen[j] = 1; stack.push(j); if (max < 0.7) part.push(j); }
    }
    if (max < 0.7 && !(edge && max > 0.4)) for (const i of part) dist[i] = -0.5;
  }
}

// ---- step 2: compose
async function compose(col, row) {
  const nasa = await base(col, row), m = await mosaic(col, row), low = tone(col, row);

  // NASA's land and water as two separate pictures, each continued a little beyond the shore.
  const land = new Float32Array(PX * PX * 3), sea = new Float32Array(PX * PX * 3), Q = 10, K = PX / Q, cells = new Float32Array(K * K * 4);
  for (let i = 0; i < PX * PX; i++) if (nasa[i * 4 + 3] > A(3)) { const o = (Math.floor(i / PX / Q) * K + Math.floor((i % PX) / Q)) * 4; for (let c = 0; c < 3; c++) cells[o + c] += nasa[i * 4 + c]; cells[o + 3]++; }
  const around = (cx, cy, c) => { let v = 0, n = 0; for (let y = Math.max(0, cy - 1); y <= Math.min(K - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(K - 1, cx + 1); x++) { v += cells[(y * K + x) * 4 + c]; n += cells[(y * K + x) * 4 + 3]; } return n > 20 ? v / n : SHALLOW[c]; };
  const near = new Float32Array(K * K * 3);
  for (let y = 0; y < K; y++) for (let x = 0; x < K; x++) for (let c = 0; c < 3; c++) near[(y * K + x) * 3 + c] = around(x, y, c);
  const toneAt = (gx, gy, c) => { const x = Math.max(0, Math.min(low.N - 1.001, gx)), y = Math.max(0, Math.min(low.N - 1.001, gy)), i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, o = low.out, at = (j * low.N + i) * 6 + c, dn = low.N * 6; return (o[at] * (1 - u) + o[at + 6] * u) * (1 - v) + (o[at + dn] * (1 - u) + o[at + dn + 6] * u) * v; };
  for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
    const i = y * PX + x, a = nasa[i * 4 + 3], o = (Math.floor(y / Q) * K + Math.floor(x / Q)) * 3;
    for (let c = 0; c < 3; c++) {
      sea[i * 3 + c] = a > A(3) ? nasa[i * 4 + c] : near[o + c];
      land[i * 3 + c] = a < A(-0.4) ? nasa[i * 4 + c] : toneAt((x + 0.5) / CP + low.P - 0.5, (y + 0.5) / CP + low.P - 0.5, c);
    }
  }
  const up = (src, x, y, c) => { const i = Math.max(0, Math.min(PX - 1.001, x)), j = Math.max(0, Math.min(PX - 1.001, y)), a = Math.floor(i), b = Math.floor(j), u = i - a, v = j - b, q = (b * PX + a) * 3 + c; return (src[q] * (1 - u) + src[q + 3] * u) * (1 - v) + (src[q + PX * 3] * (1 - u) + src[q + PX * 3 + 3] * u) * v; };

  // Sentinel, resampled to level 7. `has` is the share of real data under the filter.
  const scale = (DEG * SQ) / BIG, kx = kernel(BIG, (i) => (i + 0.5) * scale + (west(col) + 180) * SQ - m.x0 - 0.5), ky = kernel(BIG, (i) => (i + 0.5) * scale + (90 - north(row)) * SQ - m.y0 - 0.5);
  const lines = new Map();
  const line = (sy) => {
    let l = lines.get(sy);
    if (!l) {
      l = new Float32Array(BIG * 4);
      for (let x = 0; x < BIG; x++) for (let t = 0; t < 4; t++) {
        const q = (sy * m.W + kx.first[x] + t) * 3, r = m.px[q], g = m.px[q + 1], b = m.px[q + 2];
        if (r + g + b < 12) continue;
        const w = kx.w[x * 4 + t];
        l[x * 4] += r * w; l[x * 4 + 1] += g * w; l[x * 4 + 2] += b * w; l[x * 4 + 3] += w;
      }
      lines.set(sy, l);
      if (lines.size > 8) lines.delete(lines.keys().next().value);
    }
    return l;
  };
  const ground = Buffer.allocUnsafe(BIG * BIG * 3), photo = new Uint8Array(BIG * BIG); // photo: is there Sentinel data?
  for (let y = 0; y < BIG; y++) {
    const rows = [0, 1, 2, 3].map((t) => line(ky.first[y] + t)), wy = ky.w.subarray(y * 4, y * 4 + 4);
    for (let x = 0; x < BIG; x++) {
      let w = 0;
      const s = [0, 0, 0], bx = (x + 0.5) / 4 - 0.5, by = (y + 0.5) / 4 - 0.5;
      for (let t = 0; t < 4; t++) { w += rows[t][x * 4 + 3] * wy[t]; for (let c = 0; c < 3; c++) s[c] += rows[t][x * 4 + c] * wy[t]; }
      const has = Math.max(0, Math.min(1, (w - 0.5) * 2.5));
      photo[y * BIG + x] = has > 0.5 ? 1 : 0;
      const gx = (bx + 0.5) / CP + low.P - 0.5, gy = (by + 0.5) / CP + low.P - 0.5;
      // Snow and ice keep their own white instead of taking on the colour of the valleys around.
      const bright = Math.min(s[0], s[1], s[2]) / Math.max(w, 0.1), e = Math.max(0, Math.min(1, (bright - 105) / 60)), snow = e * e * (3 - 2 * e);
      for (let c = 0; c < 3; c++) {
        let v = 0;
        if (has < 1) v += up(land, bx, by, c) * (1 - has);
        if (has > 0) {
          const ratio = Math.min(4, s[c] / w / Math.max(8, toneAt(gx, gy, c + 3)));
          const toned = Math.min(255, toneAt(gx, gy, c) * ratio ** CONTRAST);
          v += (toned + (Math.min(250, (s[c] / w) * 1.25) - toned) * snow) * has;
        }
        ground[(y * BIG + x) * 3 + c] = v;
      }
    }
  }

  // Water on top, tile by tile, then the coarser levels from the finished picture.
  const full = Buffer.allocUnsafe(BIG * BIG * 4), todo = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const deg = DEG / 4, { dist, photo: keep } = shoreline(west(col) + i * deg, north(row) - j * deg, deg, 2);
    dropThreads(dist, PX);
    let dry = 0;
    for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
      const d = dist[y * PX + x], X = x + i * PX, Y = y + j * PX, q = Y * BIG + X;
      for (let c = 0; c < 3; c++) full[q * 4 + c] = d > 0 && !keep[y * PX + x] ? up(sea, (X + 0.5) / 4 - 0.5, (Y + 0.5) / 4 - 0.5, c) : d > 0 && !photo[q] ? LAKE[c] : ground[q * 3 + c]; // lakes and rivers stay as photographed
      full[q * 4 + 3] = Math.round(A(d));
      if (d <= 0) dry++;
    }
    if (dry > 50 && TOP >= 7) todo.push([7, col * 4 + i, row * 4 + j, full, BIG, i * PX, j * PX]);
  }
  // Halving: colours only mix with their own side of the shore.
  const half = (src, S) => {
    const H = S / 2, o = Buffer.allocUnsafe(H * H * 4), v = [0, 0, 0];
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const p = (y * 2 * S + x * 2) * 4, four = [p, p + 4, p + S * 4, p + S * 4 + 4];
      let a = 0, n = 0;
      for (const f of four) a += src[f + 3] - 128;
      v.fill(0);
      for (const f of four) if (src[f + 3] > 128 === a > 0) { n++; for (let c = 0; c < 3; c++) v[c] += src[f + c]; }
      for (let c = 0; c < 3; c++) o[(y * H + x) * 4 + c] = n ? v[c] / n : src[p + c];
      o[(y * H + x) * 4 + 3] = Math.round(128 + a / 8);
    }
    return o;
  };
  const six = half(full, BIG), five = half(six, BIG / 2);
  if (TOP >= 6) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) todo.push([6, col * 2 + i, row * 2 + j, six, BIG / 2, i * PX, j * PX]);
  // The coarser levels get their own shoreline; halving alone would cut its reach.
  const coast = (pic, S, left, top, { dist }) => { dropThreads(dist, PX); for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) pic[((top + y) * S + left + x) * 4 + 3] = Math.round(A(dist[y * PX + x])); };
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) coast(six, BIG / 2, i * PX, j * PX, shoreline(west(col) + (i * DEG) / 2, north(row) - (j * DEG) / 2, DEG / 2, 2));
  coast(five, PX, 0, 0, shoreline(west(col), north(row), DEG, 2));
  todo.push([5, col, row, five, PX, 0, 0]);
  for (const [level, c, r, src, S, left, top] of todo) {
    mkdirSync(`${NEW}${level}`, { recursive: true });
    await sharp(src, { raw: { width: S, height: S, channels: 4 }, limitInputPixels: false }).extract({ left, top, width: PX, height: PX }).webp({ quality: QUALITY[level], effort: 2, smartSubsample: true }).toFile(`${NEW}${level}/${c}_${r}.webp`);
  }
}

/** Writes the list of tiles the app may ask for. */
function list() {
  const made = [0, 1, 2, 3, 4, 5, 6, 7].filter((L) => existsSync(`${EARTH}${L}`)).flatMap((L) => readdirSync(`${EARTH}${L}`).map((f) => `${L}/${f.replace('.webp', '')}`)).sort();
  writeFileSync(`${EARTH}tiles.json`, JSON.stringify(made));
  return made.length;
}

// ---- run
const [mode, ...args] = process.argv.slice(2);
if (mode === '--measure' || mode === '--compose') {
  const t = mode === '--measure' ? measure : compose;
  process.on('message', async (job) => { if (!job) process.exit(0); await t(...job.split('_').map(Number)); process.send('next'); });
  process.send('next');
} else {
  const t0 = Date.now(), every = readdirSync(BASE).map((f) => f.replace('.webp', '')), wanted = mode ? [mode, ...args] : every;
  /** One process per core, each asking for the next tile when it is done. */
  const spread = (flag, todo, procs) => Promise.all(Array.from({ length: Math.min(procs, todo.length) }, () => new Promise((ok, no) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), flag], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    p.on('message', () => p.send(todo.shift() ?? null));
    p.on('exit', (c) => (c ? no(new Error(`${flag} failed`)) : ok()));
  })));
  // NASA's own image has nothing beyond level 5, so without Sentinel it is used as it is.
  if (!SENTINEL || !every.length) {
    for (const L of [5, 6, 7]) rmSync(`${EARTH}${L}`, { recursive: true, force: true });
    if (every.length) cpSync(BASE, `${EARTH}5`, { recursive: true });
    list();
    console.log(every.length ? `${every.length} tiles of NASA's 500 m image` : 'no regions, so no detailed map');
    process.exit(0);
  }
  const procs = Math.max(2, availableParallelism() - 4);
  mkdirSync(LOW, { recursive: true });
  const around = new Set(wanted.flatMap((t) => { const [c, r] = t.split('_').map(Number); return [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => `${c + i}_${r + j}`)); }));
  await spread('--measure', every.filter((t) => around.has(t) && (!mode || !existsSync(`${LOW}${t}.f32`))), procs);
  console.log(`colours measured, ${Math.round((Date.now() - t0) / 1000)} s`);
  rmSync(NEW, { recursive: true, force: true });
  await spread('--compose', [...wanted], procs);
  if (!mode) for (const L of [5, 6, 7]) rmSync(`${EARTH}${L}`, { recursive: true, force: true });
  for (const L of [5, 6, 7]) if (existsSync(`${NEW}${L}`)) { mkdirSync(`${EARTH}${L}`, { recursive: true }); for (const f of readdirSync(`${NEW}${L}`)) renameSync(`${NEW}${L}/${f}`, `${EARTH}${L}/${f}`); }
  console.log(`${wanted.length} level-5 tiles done, ${list()} tiles in the map, ${Math.round((Date.now() - t0) / 1000)} s`);
}
