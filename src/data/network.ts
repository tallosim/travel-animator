import { Heap, km, type LonLat } from '../engine/geo';

/** Line classes, as written by scripts/build-network.mjs. */
export const MOTORWAY = 0, TRUNK = 1, PRIMARY = 2, RAIL = 3, FERRY = 4, SECONDARY = 5;
const Q = 1e4;
const KM_PER_DEG = 111.195;

/** Cost of a kilometre on each class; Infinity = not usable. */
export type Costs = readonly [motorway: number, trunk: number, primary: number, rail: number, ferry: number, secondary: number];
export const ROAD_COSTS: Costs = [1, 1.2, 1.45, Infinity, 3, 1.8];
export const RAIL_COSTS: Costs = [Infinity, Infinity, Infinity, 1, Infinity, Infinity];
export const FERRY_COSTS: Costs = [Infinity, Infinity, Infinity, Infinity, 1, Infinity];
const PIER_KM = 10;
const BOARDING_KM = 12; // makes a short ferry hop lose against a nearby bridge

/** A point where a place can join the network: `off` is the distance across country, `cost` what it counts as. */
interface Access { edge: number; point: LonLat; seg: number; off: number; cost: number; toA: number; toB: number }
/** Kilometres of open water on the straight line between two points. */
export type WaterBetween = (a: LonLat, b: LonLat) => number;

export class Network {
  readonly nodes: number;
  readonly edges: number;
  private lon: Int32Array;
  private lat: Int32Array;
  private from: Int32Array;
  private to: Int32Array;
  private cls: Uint8Array;
  private len: Float32Array;
  /** Full geometry of edge e: pts[start[e] .. start[e+1]) as lon,lat pairs (1e-4 deg). */
  private start: Int32Array;
  private pts: Int32Array;
  private first: Int32Array;
  private adj: Int32Array;

  constructor(buf: Uint8Array) {
    let p = 0;
    const u = () => { let v = 0, m = 1, b; do { b = buf[p++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
    const z = () => { const v = u(); return v & 1 ? -(v + 1) / 2 : v / 2; };
    const N = (this.nodes = u()), E = (this.edges = u());
    this.lon = new Int32Array(N); this.lat = new Int32Array(N);
    for (let i = 0, x = 0, y = 0; i < N; i++) { this.lon[i] = x += z(); this.lat[i] = y += z(); }
    this.from = new Int32Array(E); this.to = new Int32Array(E);
    this.cls = new Uint8Array(E); this.len = new Float32Array(E); this.start = new Int32Array(E + 1);
    const pts: number[] = [];
    const degree = new Int32Array(N + 1);
    for (let e = 0, a = 0; e < E; e++) {
      a += z();
      const b = a + z();
      this.from[e] = a; this.to[e] = b; this.cls[e] = u();
      degree[a + 1]++; degree[b + 1]++;
      this.start[e] = pts.length;
      let x = this.lon[a], y = this.lat[a];
      pts.push(x, y);
      for (let i = u(); i > 0; i--) { x += z(); y += z(); pts.push(x, y); }
      pts.push(this.lon[b], this.lat[b]);
      let len = 0;
      for (let i = this.start[e] + 2; i < pts.length; i += 2) len += km([pts[i - 2] / Q, pts[i - 1] / Q], [pts[i] / Q, pts[i + 1] / Q]);
      this.len[e] = len;
    }
    this.start[E] = pts.length;
    this.pts = Int32Array.from(pts);
    for (let i = 0; i < N; i++) degree[i + 1] += degree[i];
    this.first = degree;
    const fill = degree.slice();
    this.adj = new Int32Array(2 * E);
    for (let e = 0; e < E; e++) { this.adj[fill[this.from[e]]++] = e; this.adj[fill[this.to[e]]++] = e; }
  }

  /** The closest points on usable lines, nearest first, at most one per edge. */
  private access(from: LonLat, costs: Costs, maxKm: number, count: number, water?: WaterBetween): Access[] {
    const [lon, lat] = from;
    // Cars board a ferry at one of its ends, not out at sea, and only if that is close to the stop:
    // a pier far from any road belongs to a sightseeing boat.
    const driving = costs[FERRY] > 1 && costs[FERRY] < Infinity;
    const found: Access[] = [];
    const kx = KM_PER_DEG * Math.cos((lat * Math.PI) / 180) / Q, ky = KM_PER_DEG / Q;
    const px = lon * Q, py = lat * Q;
    for (let e = 0; e < this.edges; e++) {
      if (costs[this.cls[e]] === Infinity) continue;
      const pier = driving && this.cls[e] === FERRY;
      const reach = pier ? Math.min(maxKm, PIER_KM) : maxKm;
      let best = reach * reach, seg = -1, t = 0;
      for (let i = this.start[e]; i < this.start[e + 1] - 2; i += 2) {
        const ax = (this.pts[i] - px) * kx, ay = (this.pts[i + 1] - py) * ky;
        const bx = (this.pts[i + 2] - px) * kx, by = (this.pts[i + 3] - py) * ky;
        if (Math.min(Math.abs(ax), Math.abs(bx)) > maxKm && ax * bx > 0) continue;
        const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
        let s = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
        if (pier) { if (i === this.start[e] && s < 0.5) s = 0; else if (i === this.start[e + 1] - 4) s = 1; else continue; }
        const d = (ax + s * dx) ** 2 + (ay + s * dy) ** 2;
        if (d < best) { best = d; seg = i; t = s; }
      }
      if (seg < 0) continue;
      const p = this.pts;
      const point: LonLat = [(p[seg] + t * (p[seg + 2] - p[seg])) / Q, (p[seg + 1] + t * (p[seg + 3] - p[seg + 1])) / Q];
      let toA = km([p[seg] / Q, p[seg + 1] / Q], point);
      for (let i = this.start[e]; i < seg; i += 2) toA += km([p[i] / Q, p[i + 1] / Q], [p[i + 2] / Q, p[i + 3] / Q]);
      found.push({ edge: e, point, seg, off: Math.sqrt(best), cost: 0, toA, toB: Math.max(0, this.len[e] - toA) });
    }
    const near = found.sort((a, b) => a.off - b.off).slice(0, count);
    // A few kilometres stand for streets and lanes that are not in the data. The longer the hop, the
    // less likely it is that a road really goes there, and over water it is all but impossible.
    for (const a of near) a.cost = a.off * (2.5 + 0.3 * a.off) + (water && a.off > 0.5 ? water(from, a.point) * 40 : 0);
    return near;
  }

  /** Cheapest route between two places, or null when the network does not connect them. */
  route(a: LonLat, b: LonLat, costs: Costs, maxAccessKm: number, water?: WaterBetween): LonLat[] | null {
    const starts = this.access(a, costs, maxAccessKm, 60, water), ends = this.access(b, costs, maxAccessKm, 60, water);
    if (!starts.length || !ends.length) return null;
    const cost = new Float64Array(this.nodes).fill(Infinity);
    const via = new Int32Array(this.nodes).fill(-1); // edge used, or -2 - index of start access
    const heap = new Heap();
    const goal: LonLat = b;
    const h = (n: number) => km([this.lon[n] / Q, this.lat[n] / Q], goal) * 0.999;
    const relax = (n: number, c: number, from: number) => {
      if (c < cost[n]) { cost[n] = c; via[n] = from; heap.push(c + h(n), n); }
    };
    let best = Infinity, endNode = -1, endAccess: Access | null = null, direct: [Access, Access] | null = null;
    const finish = new Map<number, [number, Access][]>();
    for (const g of ends) {
      const w = costs[this.cls[g.edge]];
      for (const [n, d] of [[this.from[g.edge], g.toA], [this.to[g.edge], g.toB]] as const)
        finish.set(n, [...(finish.get(n) ?? []), [d * w + g.cost, g]]);
      for (const s of starts) if (s.edge === g.edge) {
        const c = s.cost + g.cost + Math.abs(s.toA - g.toA) * w;
        if (c < best) { best = c; direct = [s, g]; }
      }
    }
    const boarding = (e: number) => (this.cls[e] === FERRY && costs[FERRY] > 1 ? BOARDING_KM : 0);
    starts.forEach((s, i) => {
      const w = costs[this.cls[s.edge]];
      relax(this.from[s.edge], s.cost + s.toA * w, -2 - i);
      relax(this.to[s.edge], s.cost + s.toB * w, -2 - i);
    });
    while (heap.size) {
      const [f, n] = heap.pop();
      if (f >= best) break;
      if (f > cost[n] + h(n) + 1e-6) continue;
      for (const [extra, g] of finish.get(n) ?? [])
        if (cost[n] + extra < best) { best = cost[n] + extra; endNode = n; endAccess = g; direct = null; }
      for (let i = this.first[n]; i < this.first[n + 1]; i++) {
        const e = this.adj[i], w = costs[this.cls[e]];
        if (w === Infinity) continue;
        const m = this.from[e] === n ? this.to[e] : this.from[e];
        relax(m, cost[n] + this.len[e] * w + boarding(e), e);
      }
    }
    if (best === Infinity) return null;
    if (direct) {
      const [s, g] = direct, fwd = s.toA <= g.toA, [lo, hi] = fwd ? [s, g] : [g, s];
      const mid = this.slice(lo.edge, lo.seg + 2, hi.seg);
      return [a, s.point, ...(fwd ? mid : mid.reverse()), g.point, b];
    }
    const back: LonLat[] = [b, endAccess!.point];
    // Walk from the goal: first the partial last edge, then whole edges, then the partial first one.
    const g = endAccess!;
    back.push(...(endNode === this.from[g.edge]
      ? this.slice(g.edge, this.start[g.edge], g.seg).reverse()
      : this.slice(g.edge, g.seg + 2, this.start[g.edge + 1] - 2)));
    let n = endNode;
    while (via[n] >= 0) {
      const e = via[n], fwd = this.to[e] === n;
      const whole = this.slice(e, this.start[e], this.start[e + 1] - 2);
      back.push(...(fwd ? whole.reverse() : whole).slice(1));
      n = fwd ? this.from[e] : this.to[e];
    }
    const s = starts[-2 - via[n]];
    back.push(...(n === this.from[s.edge]
      ? this.slice(s.edge, this.start[s.edge], s.seg).slice(1)
      : this.slice(s.edge, s.seg + 2, this.start[s.edge + 1] - 2).reverse().slice(1)));
    back.push(s.point, a);
    return back.reverse();
  }

  private slice(_edge: number, i0: number, i1: number): LonLat[] {
    const out: LonLat[] = [];
    for (let i = i0; i <= i1; i += 2) out.push([this.pts[i] / Q, this.pts[i + 1] / Q]);
    return out;
  }
}

export interface Region { id: string; name: string; box: [west: number, south: number, east: number, north: number]; road: boolean; rail: boolean }
/** Regions with mapped routes, as set in data.config.json when the data was built. */
let regions: Region[] = [];
export const setRegions = (r: Region[]) => { regions = r; };
export const regionNames = () => regions.map((r) => r.name).join(', ');
const cache = new Map<string, Promise<Network>>();

/** The network covering both points, or null where there is none. */
export function loadNetwork(kind: 'road' | 'rail', a: LonLat, b: LonLat): Promise<Network> | null {
  const region = regions.find(({ box: [w, s, e, n], ...has }) => has[kind] && [a, b].every(([x, y]) => x >= w && x <= e && y >= s && y <= n));
  if (!region) return null;
  const file = `${region.id}-${kind}`;
  let net = cache.get(file);
  if (!net) {
    net = fetch(`${import.meta.env.BASE_URL}data/${file}.bin`)
      .then((r) => { if (!r.ok) throw new Error(`Could not load ${file}`); return r.arrayBuffer(); })
      .then((b) => new Network(new Uint8Array(b)));
    net.catch(() => cache.delete(file));
    cache.set(file, net);
  }
  return net;
}
