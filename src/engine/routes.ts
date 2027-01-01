import { Vector3 } from 'three';
import { boatRoute } from '../data/boat';
import { FERRY_COSTS, RAIL_COSTS, ROAD_COSTS, loadNetwork } from '../data/network';
import { countries, countryAt, waterBetween } from '../data/places';
import { seaRoute } from '../data/sea';
import type { Mode, Place, Stop } from '../types';
import { EARTH_KM, RAD, angle, clamp, km, slerp, toLonLat, toVec, type LonLat } from './geo';

/** A country the track runs through, from fraction u0 to u1. `at` is a point well inside, near where it enters. */
export interface Crossing { cc: string; u0: number; u1: number; at: LonLat }

export interface Leg {
  mode: Mode;
  /** Countries on the way, in order. Empty for planes, which only fly over them. */
  countries: Crossing[];
  /** Points evenly spaced along the ground track, on the unit sphere. */
  ground: Vector3[];
  /** The same points at flying height; identical to `ground` for everything but planes. */
  path: Vector3[];
  /** Track with the wiggles taken out, for the camera to follow. */
  calm: Vector3[];
  km: number;
  /** 'map': follows mapped roads, rails or shipping lanes; 'line': no data, drawn directly. */
  source: 'map' | 'line';
}

/** Rounds corners a little, so a vehicle turns instead of snapping round. */
function chaikin(p: Vector3[]): Vector3[] {
  if (p.length < 3) return p;
  const out = [p[0]];
  for (let i = 0; i < p.length - 1; i++) out.push(p[i].clone().lerp(p[i + 1], 0.25), p[i].clone().lerp(p[i + 1], 0.75));
  out.push(p[p.length - 1]);
  return out;
}
export function resample(p: Vector3[], n: number): { points: Vector3[]; length: number } {
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + angle(p[i - 1], p[i]));
  const length = cum[cum.length - 1], points: Vector3[] = [];
  for (let j = 0, k = 0; j <= n; j++) {
    const want = (length * j) / n;
    while (k < p.length - 2 && cum[k + 1] < want) k++;
    const seg = cum[k + 1] - cum[k];
    points.push(slerp(p[k], p[k + 1], seg > 0 ? clamp((want - cum[k]) / seg, 0, 1) : 0));
  }
  return { points, length };
}
/** Moving average over a share of the line. */
function calmDown(p: Vector3[], share: number): Vector3[] {
  const n = p.length - 1, r = Math.round(n * share);
  return p.map((_, i) => {
    const w = Math.min(r, i, n - i), v = new Vector3(); // shrinks to zero at the ends, so stops are hit exactly
    for (let j = i - w; j <= i + w; j++) v.add(p[j]);
    return v.normalize();
  });
}

/** Sideways displacement that vanishes at both ends. `side` is the left normal of the great circle. */
function bow(a: Vector3, b: Vector3, n: number, offset: (u: number) => number): Vector3[] {
  const side = new Vector3().crossVectors(a, b).normalize();
  return Array.from({ length: n + 1 }, (_, j) => {
    const d = offset(j / n);
    return slerp(a, b, j / n).multiplyScalar(Math.cos(d)).addScaledVector(side, Math.sin(d)).normalize();
  });
}

async function track(a: Place, b: Place, mode: Mode, repeat: number): Promise<{ line: Vector3[]; source: Leg['source'] }> {
  const A = toVec(a.lon, a.lat), B = toVec(b.lon, b.lat), d = angle(A, B);
  const from: LonLat = [a.lon, a.lat], to: LonLat = [b.lon, b.lat];
  const mapped = (p: LonLat[]) => ({ line: chaikin(chaikin(p.map(([x, y]) => toVec(x, y)))), source: 'map' as const });
  if (d > 1e-6) {
    if (mode === 'plane') {
      const k = repeat * Math.min(1, d * 6);
      return { line: bow(A, B, clamp(Math.ceil(d / RAD) * 4, 64, 600), (u) => k * d * Math.sin(Math.PI * u)), source: 'map' };
    }
    if (mode === 'hike') {
      // There is no trail data: draw a gently winding footpath.
      return { line: bow(A, B, 160, (u) => d * Math.sin(Math.PI * u) * (0.045 * Math.sin(u * 15 + repeat) + 0.02 * Math.sin(u * 37 + 1))), source: 'line' };
    }
    const net = mode === 'train' ? await loadNetwork('rail', from, to) : await loadNetwork('road', from, to);
    if (mode === 'ferry') {
      const line = net?.route(from, to, FERRY_COSTS, 25);
      if (line && lengthOf(line) < 2.5 * km(from, to) + 20) return mapped(line);
      // Over lakes, rivers and along the coast. Long voyages are left to the sea router.
      const boat = km(from, to) < 450 ? await boatRoute(from, to).catch(() => null) : null;
      if (boat && boat.land < 3 + 0.08 * boat.km && boat.km < 4 * km(from, to) + 20) return mapped(boat.line);
      const sea = seaRoute(from, to, [...countries.values()].map((c) => c.polys));
      if (sea) return mapped(sea);
    } else {
      const line = net?.route(from, to, mode === 'train' ? RAIL_COSTS : ROAD_COSTS, mode === 'train' ? 50 : 80, waterBetween);
      if (line && lengthOf(line) < 6 * km(from, to) + 40) return mapped(line);
    }
  }
  return { line: bow(A, B, 128, () => 0), source: 'line' };
}
const lengthOf = (p: LonLat[]) => p.slice(1).reduce((s, q, i) => s + km(p[i], q), 0);

/**
 * Flying the same pair again fans out sideways, like strands: the first straight, the others in turn
 * left and right of it. Returns the sideways shift in the middle, as a share of the distance.
 */
export function strand(index: number, count: number): number {
  const STEP = 0.034, WIDEST = 0.13; // many flights move closer together instead of spreading further
  const slot = Math.ceil(index / 2) * (index % 2 ? 1 : -1);
  return index ? slot * Math.min(STEP, WIDEST / Math.floor(count / 2)) : 0;
}

export async function buildLegs(stops: Stop[]): Promise<Leg[]> {
  const pair = (i: number) => [`${stops[i].place.lat},${stops[i].place.lon}`, `${stops[i + 1].place.lat},${stops[i + 1].place.lon}`].sort().join('|') + stops[i + 1].mode;
  const total = new Map<string, number>(), seen = new Map<string, number>();
  for (let i = 0; i + 1 < stops.length; i++) total.set(pair(i), (total.get(pair(i)) ?? 0) + 1);
  const jobs = stops.slice(1).map((stop, i) => {
    const a = stops[i].place, b = stop.place;
    const key = pair(i), index = seen.get(key) ?? 0, repeat = stop.mode === 'plane' ? strand(index, total.get(key)!) : index;
    seen.set(key, index + 1);
    // Which side a strand is on must not depend on the direction it is flown in.
    const flip = a.lon > b.lon || (a.lon === b.lon && a.lat > b.lat);
    return cached(a, b, stop.mode, flip ? -repeat : repeat);
  });
  return Promise.all(jobs);
}

const memo = new Map<string, Promise<Leg>>();
function cached(a: Place, b: Place, mode: Mode, repeat: number): Promise<Leg> {
  const key = [a.lat, a.lon, b.lat, b.lon, mode, repeat].join();
  let leg = memo.get(key);
  if (!leg) {
    leg = makeLeg(a, b, mode, repeat);
    leg.catch(() => memo.delete(key));
    if (memo.size > 400) memo.delete(memo.keys().next().value!);
    memo.set(key, leg);
  }
  return leg;
}
/**
 * The countries a track runs through. Roads and rivers often follow a border, and the outlines are
 * about a kilometre off, so a country only counts where the track gets properly inside it.
 */
export function crossings(line: Vector3[], mode: Mode): Crossing[] {
  if (mode === 'plane' || line.length < 2) return [];
  const INSIDE = 2, LEAST = 3; // km
  const rough = line.slice(1).reduce((s, p, i) => s + angle(line[i], p), 0) * EARTH_KM;
  const n = clamp(Math.round(rough / 1.5), 24, 1500), step = rough / n, points = resample(line, n).points.map((p) => toLonLat(p));
  const inside = ([x, y]: LonLat, cc: string) => {
    const v = INSIDE / 111.2, h = v / Math.max(0.05, Math.cos(y * RAD));
    // Land may end at the sea, but a ship off the coast is not in the country.
    return [[h, 0], [-h, 0], [0, v], [0, -v]].every(([a, b]) => { const c = countryAt(x + a, y + b); return c === cc || (!c && mode !== 'ferry'); });
  };
  const runs: { cc: string; from: number; to: number; count: number }[] = [];
  points.forEach((p, i) => {
    const cc = countryAt(...p), last = runs[runs.length - 1];
    if (!cc) return; // water belongs to no country, so bridges and ferries do not end a run
    if (last?.cc === cc) { last.to = i; last.count++; } else runs.push({ cc, from: i, to: i, count: 1 });
  });
  const out: Crossing[] = [];
  for (const r of runs) {
    if (r.count * step < LEAST) continue;
    const at = points.slice(r.from, r.to + 1).find((p) => countryAt(...p) === r.cc && inside(p, r.cc));
    if (!at) continue;
    const last = out[out.length - 1];
    if (last?.cc === r.cc) last.u1 = r.to / n; else out.push({ cc: r.cc, u0: r.from / n, u1: r.to / n, at });
  }
  return out;
}

async function makeLeg(a: Place, b: Place, mode: Mode, repeat: number): Promise<Leg> {
  const { line, source } = await track(a, b, mode, repeat);
  const rough = line.slice(1).reduce((s, p, i) => s + angle(line[i], p), 0);
  const { points, length } = resample(line, clamp(Math.round((rough * EARTH_KM) / 1.5), 360, 900));
  // Kinks narrower than the line itself, or tiny next to the whole leg, only look jagged: iron them
  // out. The closest view is about 70 km wide, where the line covers 900 m. Distance is kept.
  const share = clamp(0.9 / (length * EARTH_KM), 0.009, 0.08);
  const ground = source === 'map' && mode !== 'plane' ? resample(calmDown(calmDown(points, share), share), points.length - 1).points : points;
  let path = ground;
  if (mode === 'plane') {
    const top = clamp(length * 0.11, 0.0015, 0.13), n = ground.length - 1;
    path = ground.map((p, i) => p.clone().multiplyScalar(1 + top * Math.sin((Math.PI * i) / n) ** 0.8));
  }
  // A boat without a known way is drawn straight over land, which says nothing about where it went.
  const through = mode === 'ferry' && source === 'line' ? [] : crossings(line, mode);
  return { mode, countries: through, ground, path, calm: mode === 'plane' ? ground : calmDown(ground, 0.14), km: length * EARTH_KM, source };
}

/** Point at fraction u of an evenly spaced polyline. */
export function along(p: Vector3[], u: number, out = new Vector3()): Vector3 {
  const x = clamp(u, 0, 1) * (p.length - 1), i = Math.min(p.length - 2, Math.floor(x));
  return out.copy(p[i]).lerp(p[i + 1], x - i);
}
