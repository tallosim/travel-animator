import { Heap, km, lerp, type LonLat } from '../engine/geo';

/**
 * A plausible ship route: shortest path over water on a grid rasterised from the country
 * outlines, pulled taut afterwards. Returns null when there is no water to sail on.
 */
export function seaRoute(a: LonLat, b: LonLat, land: Iterable<number[][][]>): LonLat[] | null {
  const polys = [...land].flat();
  return attempt(a, b, polys, 0.5) ?? attempt(a, b, polys, 2.5);
}

function attempt(a: LonLat, b: LonLat, polys: number[][][], pad: number): LonLat[] | null {
  const span = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), 0.3);
  const w = Math.max(-180, Math.min(a[0], b[0]) - span * pad - 0.3), e = Math.min(180, Math.max(a[0], b[0]) + span * pad + 0.3);
  const s = Math.max(-80, Math.min(a[1], b[1]) - span * pad - 0.3), n = Math.min(84, Math.max(a[1], b[1]) + span * pad + 0.3);
  const cell = Math.max(e - w, n - s) / 620;
  const W = Math.ceil((e - w) / cell), H = Math.ceil((n - s) / cell);
  const isLand = new Uint8Array(W * H);
  for (const rings of polys) {
    const o = rings[0];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < o.length; i += 2) { x0 = Math.min(x0, o[i]); x1 = Math.max(x1, o[i]); y0 = Math.min(y0, o[i + 1]); y1 = Math.max(y1, o[i + 1]); }
    if (x1 < w || x0 > e || y1 < s || y0 > n) continue;
    for (let r = Math.max(0, Math.floor((y0 - s) / cell)); r < Math.min(H, Math.ceil((y1 - s) / cell)); r++) {
      const y = s + (r + 0.5) * cell, xs: number[] = [];
      for (const ring of rings) for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2)
        if (ring[i + 1] > y !== ring[j + 1] > y) xs.push(ring[i] + ((ring[j] - ring[i]) * (y - ring[i + 1])) / (ring[j + 1] - ring[i + 1]));
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const c1 = Math.min(W - 1, Math.round((xs[i + 1] - w) / cell - 0.5));
        for (let c = Math.max(0, Math.round((xs[i] - w) / cell - 0.5)); c <= c1; c++) isLand[r * W + c] = 1;
      }
    }
  }
  const at = (i: number): LonLat => [w + ((i % W) + 0.5) * cell, s + (Math.floor(i / W) + 0.5) * cell];

  // Label connected water, then pick the body of water closest to both ends.
  const comp = new Int32Array(W * H).fill(-1);
  const best: { size: number; da: number; db: number; ia: number; ib: number }[] = [];
  const stack: number[] = [];
  for (let i0 = 0; i0 < comp.length; i0++) {
    if (isLand[i0] || comp[i0] >= 0) continue;
    const id = best.length, info = { size: 0, da: Infinity, db: Infinity, ia: -1, ib: -1 };
    stack.push(i0); comp[i0] = id;
    while (stack.length) {
      const i = stack.pop()!, c = i % W, r = (i - c) / W, [x, y] = at(i), k = Math.cos((y * Math.PI) / 180) ** 2;
      info.size++;
      const da = (x - a[0]) ** 2 * k + (y - a[1]) ** 2, db = (x - b[0]) ** 2 * k + (y - b[1]) ** 2;
      if (da < info.da) { info.da = da; info.ia = i; }
      if (db < info.db) { info.db = db; info.ib = i; }
      if (c > 0 && !isLand[i - 1] && comp[i - 1] < 0) { comp[i - 1] = id; stack.push(i - 1); }
      if (c < W - 1 && !isLand[i + 1] && comp[i + 1] < 0) { comp[i + 1] = id; stack.push(i + 1); }
      if (r > 0 && !isLand[i - W] && comp[i - W] < 0) { comp[i - W] = id; stack.push(i - W); }
      if (r < H - 1 && !isLand[i + W] && comp[i + W] < 0) { comp[i + W] = id; stack.push(i + W); }
    }
    best.push(info);
  }
  const sea = best.filter((c) => c.size > 30).sort((p, q) => Math.sqrt(p.da) + Math.sqrt(p.db) - Math.sqrt(q.da) - Math.sqrt(q.db))[0];
  if (!sea || km(a, at(sea.ia)) + km(b, at(sea.ib)) > Math.max(60, Math.min(200, km(a, b) * 0.6))) return null; // no harbour anywhere near

  const coast = (i: number) => isLand[i - 1] || isLand[i + 1] || isLand[i - W] || isLand[i + W];
  const cost = new Float64Array(W * H).fill(Infinity), prev = new Int32Array(W * H).fill(-1), heap = new Heap();
  const goal = at(sea.ib);
  cost[sea.ia] = 0;
  heap.push(0, sea.ia);
  while (heap.size) {
    const [f, i] = heap.pop();
    if (i === sea.ib) break;
    const p = at(i);
    if (f > cost[i] + km(p, goal) + 1e-6) continue;
    const c = i % W, r = (i - c) / W;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((!dx && !dy) || c + dx < 0 || c + dx >= W || r + dy < 0 || r + dy >= H) continue;
      const j = i + dy * W + dx;
      if (isLand[j] || (dx && dy && (isLand[i + dx] || isLand[i + dy * W]))) continue;
      const q = at(j), nc = cost[i] + km(p, q) * (coast(j) ? 1.6 : 1);
      if (nc < cost[j]) { cost[j] = nc; prev[j] = i; heap.push(nc + km(q, goal), j); }
    }
  }
  if (cost[sea.ib] === Infinity) return null;
  const cells: number[] = [];
  for (let i = sea.ib; i >= 0; i = prev[i]) cells.push(i);
  cells.reverse();

  const clear = (i: number, j: number) => {
    const x0 = i % W, y0 = Math.floor(i / W), x1 = j % W, y1 = Math.floor(j / W), k = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2;
    for (let m = 1; m < k; m++) { const c = Math.round(lerp(y0, y1, m / k)) * W + Math.round(lerp(x0, x1, m / k)); if (isLand[c] || coast(c)) return false; }
    return true;
  };
  const taut = [cells[0]];
  for (let i = 0; i < cells.length - 1; ) {
    let j = Math.min(cells.length - 1, i + 160);
    while (j > i + 1 && !clear(cells[i], cells[j])) j--;
    taut.push(cells[j]);
    i = j;
  }
  return [a, ...taut.map(at), b];
}
