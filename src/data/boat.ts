import { Heap, km, type LonLat } from '../engine/geo';

/**
 * Boat trips without a mapped ferry line: canal boats, river cruises, lake steamers. Water comes
 * from two places: the map tiles, whose alpha channel tells water from land, and the river lines
 * of scripts/build-rivers.mjs for what is too narrow for the tiles. The boat takes the shortest way
 * over water; short pieces of land (locks, canals missing from the data) can be crossed at a price.
 */
const TILE = 1350, SQUARE = 180 / 32, FINEST = 7;
const LAND = 0, RIVER = 1, SHORE = 2, OPEN = 3;
const PRICE = [14, 1.5, 1.25, 1]; // per kilometre, by the kinds above
const MAX_CELLS = 900; // along the longer side of the searched area

/** Reads the alpha channel of a map tile. Replaced in tests, which have no canvas. */
export const source = {
  async alpha(key: string): Promise<Uint8Array> {
    const r = await fetch(`${import.meta.env.BASE_URL}earth/${key}.webp`);
    if (!r.ok) throw new Error(`Could not load map tile ${key}`);
    const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none' });
    const c = new OffscreenCanvas(TILE, TILE), x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(img, 0, 0);
    img.close();
    const { data } = x.getImageData(0, 0, TILE, TILE), out = new Uint8Array(TILE * TILE);
    for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3];
    return out;
  },
};
const list = <T,>(file: string) => {
  let job: Promise<T> | null = null;
  return () => (job ??= fetch(`${import.meta.env.BASE_URL}${file}`).then((r) => { if (!r.ok) throw new Error(`Could not load ${file}`); return r.json() as Promise<T>; }).catch((e) => { job = null; throw e; }));
};
const tileList = list<string[]>('earth/tiles.json'), squareList = list<string[]>('data/rivers/index.json');

export function decodeRivers(b: Uint8Array): LonLat[][] {
  let p = 0, x = 0, y = 0;
  const u = () => { let v = 0, m = 1, c; do { c = b[p++]; v += (c & 127) * m; m *= 128; } while (c & 128); return v; };
  const z = () => { const v = u(); return v & 1 ? -(v + 1) / 2 : v / 2; };
  return Array.from({ length: u() }, () => Array.from({ length: u() }, (): LonLat => { x += z(); y += z(); return [x / 1e4, y / 1e4]; }));
}

export interface BoatRoute { line: LonLat[]; /** Kilometres crossed on land. */ land: number; km: number }

export async function boatRoute(a: LonLat, b: LonLat): Promise<BoatRoute | null> {
  const span = Math.max(Math.abs(a[0] - b[0]) * 0.6, Math.abs(a[1] - b[1]), 0.1), pad = span * 0.35 + 0.12;
  const w = Math.min(a[0], b[0]) - pad / 0.6, e = Math.max(a[0], b[0]) + pad / 0.6, s = Math.min(a[1], b[1]) - pad, n = Math.max(a[1], b[1]) + pad;
  if (w < -180 || e > 180 || s < -84 || n > 84) return null;
  // The coarsest tiles that still have a pixel per cell.
  const size = Math.max(e - w, n - s) / MAX_CELLS;
  let level = FINEST;
  while (level > 3 && 180 / 2 ** (level - 1) / TILE <= size) level--;
  const px = 180 / 2 ** level / TILE, per = Math.max(1, Math.round(size / px)), cell = px * per;
  const W = Math.ceil((e - w) / cell), H = Math.ceil((n - s) / cell), kind = new Uint8Array(W * H);

  const [have, squares] = await Promise.all([tileList().then((l) => new Set(l)), squareList()]);
  const deg = 180 / 2 ** level, jobs: Promise<void>[] = [];
  for (let c = Math.floor((w + 180) / deg); c <= Math.floor((e + 180) / deg); c++) for (let r = Math.floor((90 - n) / deg); r <= Math.floor((90 - s) / deg); r++) {
    // Tiles without land are left out of the finer levels; look in a coarser one then.
    let l = level, tc = c, tr = r;
    while (l > 0 && !have.has(`${l}/${tc}_${tr}`)) { l--; tc >>= 1; tr >>= 1; }
    jobs.push(source.alpha(`${l}/${tc}_${tr}`).then((alpha) => {
      const d = 180 / 2 ** l, left = -180 + tc * d, top = 90 - tr * d, k = TILE / d;
      const x0 = Math.max(0, Math.floor((-180 + c * deg - w) / cell)), x1 = Math.min(W, Math.ceil((-180 + (c + 1) * deg - w) / cell)), y0 = Math.max(0, Math.floor((n - 90 + r * deg) / cell)), y1 = Math.min(H, Math.ceil((n - 90 + (r + 1) * deg) / cell));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        // A cell is water if any of its pixels is, so that narrow waters stay connected.
        for (let j = 0; j < per; j++) for (let i = 0; i < per; i++) {
          const tx = Math.floor((w + (x + (i + 0.5) / per) * cell - left) * k), ty = Math.floor((top - n + (y + (j + 0.5) / per) * cell) * k);
          if (tx < 0 || ty < 0 || tx >= TILE || ty >= TILE) continue;
          // Water narrower than a pixel never gets past the shoreline value of 128, but comes close to it.
          const v = alpha[ty * TILE + tx], i2 = y * W + x;
          if (v > 130) kind[i2] = SHORE; else if (v > 120 && kind[i2] === LAND) kind[i2] = RIVER;
        }
      }
    }));
  }
  for (const q of squares) {
    const [c, r] = q.split('_').map(Number), x = -180 + c * SQUARE, y = 90 - r * SQUARE;
    if (x - 0.8 > e || x + SQUARE + 0.8 < w || y - SQUARE - 0.8 > n || y + 0.8 < s) continue; // lines may reach over
    jobs.push(fetch(`${import.meta.env.BASE_URL}data/rivers/${q}.bin`).then(async (res) => {
      if (!res.ok) throw new Error('Could not load the rivers');
      for (const line of decodeRivers(new Uint8Array(await res.arrayBuffer()))) for (let i = 1; i < line.length; i++) {
        const [ax, ay] = [(line[i - 1][0] - w) / cell, (n - line[i - 1][1]) / cell], [bx, by] = [(line[i][0] - w) / cell, (n - line[i][1]) / cell], steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 1.5) || 1;
        if (Math.max(ax, bx) < 0 || Math.min(ax, bx) >= W || Math.max(ay, by) < 0 || Math.min(ay, by) >= H) continue;
        for (let t = 0; t <= steps; t++) { const x2 = Math.floor(ax + ((bx - ax) * t) / steps), y2 = Math.floor(ay + ((by - ay) * t) / steps); if (x2 >= 0 && y2 >= 0 && x2 < W && y2 < H && kind[y2 * W + x2] === LAND) kind[y2 * W + x2] = RIVER; }
      }
    }));
  }
  await Promise.all(jobs);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (kind[i] >= SHORE && kind[i - 1] >= SHORE && kind[i + 1] >= SHORE && kind[i - W] >= SHORE && kind[i + W] >= SHORE) kind[i] = OPEN; }

  const at = (i: number): LonLat => [w + ((i % W) + 0.5) * cell, n - (Math.floor(i / W) + 0.5) * cell];
  /** The water closest to a place, but not farther than a walk or a short ride. */
  const quay = (p: LonLat): number => {
    const cx = Math.floor((p[0] - w) / cell), cy = Math.floor((n - p[1]) / cell), reach = Math.ceil(8 / (111 * cell * Math.cos((p[1] * Math.PI) / 180)));
    let best = -1, bd = 8;
    for (let y = Math.max(0, cy - reach); y <= Math.min(H - 1, cy + reach); y++) for (let x = Math.max(0, cx - reach); x <= Math.min(W - 1, cx + reach); x++) {
      const i = y * W + x;
      if (!kind[i]) continue;
      const d = km(p, at(i)) * (kind[i] === RIVER ? 1.5 : 1);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  };
  const from = quay(a), to = quay(b);
  if (from < 0 || to < 0) return null;

  const cost = new Float64Array(W * H).fill(Infinity), prev = new Int32Array(W * H).fill(-1), heap = new Heap();
  // Distances between neighbouring cells, by row: cells get narrower towards the poles.
  const dy = 111.195 * cell, dx = Array.from({ length: H }, (_, y) => dy * Math.cos(((n - (y + 0.5) * cell) * Math.PI) / 180));
  const left = (i: number) => { const y = Math.floor(i / W), gy = Math.floor(to / W); return Math.hypot(((i % W) - (to % W)) * Math.min(dx[y], dx[gy]), (y - gy) * dy) * 0.999; };
  cost[from] = 0;
  heap.push(left(from), from);
  while (heap.size) {
    const [f, i] = heap.pop();
    if (i === to) break;
    if (f > cost[i] + left(i) + 1e-6) continue;
    const x = i % W, y = (i - x) / W;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      if ((!u && !v) || x + u < 0 || x + u >= W || y + v < 0 || y + v >= H) continue;
      const j = i + v * W + u, c = cost[i] + Math.hypot(u * dx[y], v * dy) * ((PRICE[kind[i]] + PRICE[kind[j]]) / 2);
      if (c < cost[j]) { cost[j] = c; prev[j] = i; heap.push(c + left(j), j); }
    }
  }
  if (cost[to] === Infinity) return null;
  const cells: number[] = [];
  for (let i = to; i >= 0; i = prev[i]) cells.push(i);
  cells.reverse();
  let land = 0, total = 0;
  for (let i = 1; i < cells.length; i++) { const d = km(at(cells[i - 1]), at(cells[i])); total += d; if (kind[cells[i]] === LAND) land += d; }
  return { line: [a, ...simplify(cells.map(at), cell), b], land, km: total };
}

/** Takes the steps of the grid out of a line (Douglas-Peucker). */
function simplify(p: LonLat[], tol: number): LonLat[] {
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length), stack: [number, number][] = [[0, p.length - 1]], kx = Math.cos((p[0][1] * Math.PI) / 180);
  keep[0] = keep[p.length - 1] = 1;
  while (stack.length) {
    const [i, j] = stack.pop()!, ax = p[i][0] * kx, ay = p[i][1], dx = p[j][0] * kx - ax, dy = p[j][1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = (tol * 0.9) ** 2;
    for (let m = i + 1; m < j; m++) {
      const x = p[m][0] * kx - ax, y = p[m][1] - ay, t = len ? Math.max(0, Math.min(1, (x * dx + y * dy) / len)) : 0, d = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => keep[i]);
}
