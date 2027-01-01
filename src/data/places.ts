import { km, type LonLat } from '../engine/geo';
import type { CustomPlace, Place, Stop } from '../types';
import { fold } from './fold';
import { setRegions, type Region } from './network';

export interface Country { name: string; polys: number[][][] }
/** Country outline rings as flat lon,lat arrays in degrees: polys[i][0] is the outer ring. */
export const countries = new Map<string, Country>();

interface Row { place: Place; keys: string[]; weight: number }
let rows: Row[] = [];

const get = async (file: string) => {
  const r = await fetch(`${import.meta.env.BASE_URL}data/${file}`);
  if (!r.ok) throw new Error(`Could not load ${file} (HTTP ${r.status})`);
  return r;
};

function cityRow(line: string): Row {
  const [name, region, cc, lat, lon, pop, alts, near] = line.split('\t');
  return {
    place: { name, cc, lat: +lat, lon: +lon, region, kind: 'city', ...(near && { near }) },
    keys: [fold(name), ...(alts ? alts.split('|').map(fold) : [])], weight: +pop + 10,
  };
}

// ---- villages: thousands of small files by first letters, loaded as the user types
let smallIndex: Promise<Record<string, string>> | null = null;
const smallFiles = new Map<string, Row[]>(), smallLoading = new Map<string, Promise<void>>();
const queryKey = (query: string) => fold(query.split(',')[0]);
/** The file with the names that start like q, once the index is known. */
function fileFor(q: string, index: Record<string, string>): string | null {
  for (let n = 2; n <= 5; n++) { const f = index[q.padEnd(n, '_').slice(0, n)]; if (f) return f; }
  return null;
}
let knownIndex: Record<string, string> | null = null;
/** Loads the villages a query could mean. Resolves to true when there is something new to search. */
export async function loadSmall(query: string): Promise<boolean> {
  const q = queryKey(query);
  if (!q) return false;
  smallIndex ??= get('small/index.json').then((r) => r.json() as Promise<Record<string, string>>);
  try { knownIndex = await smallIndex; } catch { smallIndex = null; return false; }
  const file = fileFor(q, knownIndex);
  if (!file || smallFiles.has(file)) return false;
  let job = smallLoading.get(file);
  if (!job) {
    job = get(`small/${file}.tsv`).then((r) => r.text()).then((t) => {
      if (smallFiles.size > 60) smallFiles.delete(smallFiles.keys().next().value!);
      smallFiles.set(file, t.split('\n').map(cityRow));
    });
    smallLoading.set(file, job);
  }
  try { await job; return true; } catch { return false; } finally { smallLoading.delete(file); }
}

export async function loadPlaces(): Promise<void> {
  const [cities, airports, parks, coverage, lands] = await Promise.all([
    get('cities.tsv').then((r) => r.text()), get('airports.tsv').then((r) => r.text()), get('parks.tsv').then((r) => r.text()),
    get('coverage.json').then((r) => r.json() as Promise<{ regions: Region[] }>),
    get('countries.json').then((r) => r.json() as Promise<Record<string, Country>>),
  ]);
  squares = null;
  for (const [cc, c] of Object.entries(lands)) {
    countries.set(cc, { name: c.name, polys: c.polys.map((rings) => rings.map((d) => decode(d, 1000))) });
  }
  const next: Row[] = [];
  setRegions(coverage.regions);
  for (const line of airports.split('\n').filter(Boolean)) {
    const [code, name, town, cc, lat, lon, rank, short] = line.split('\t');
    shortNames.set(code, short);
    next.push({
      place: { name, cc, lat: +lat, lon: +lon, region: town, kind: 'airport', code },
      keys: [fold(code), fold(name), fold(town)], weight: [3e5, 3e4, 3e3, 1e3][+rank],
    });
  }
  for (const line of parks.split('\n').filter(Boolean)) {
    const [name, cc, lat, lon, links, alts] = line.split('\t');
    next.push({
      place: { name, cc, lat: +lat, lon: +lon, kind: 'park' },
      keys: [fold(name), ...(alts ? alts.split('|').map(fold) : [])], weight: 1e3 + +links * 6e3, // known in many languages = well known
    });
  }
  for (const line of cities.split('\n')) next.push(cityRow(line));
  rows = next;
}

/** A country for the highlight. Its coast is not included: the globe outlines that by itself. */
export interface Shape {
  /** Degrees by which the areas must be widened to reach over the coast. */
  grow: number;
  /** r: rings of an area (the first is the outer one), l: its borders on land. */
  areas: { r: number[][]; l: number[][] }[];
}
const shapes = new Map<string, Promise<Shape>>();
export function loadShape(cc: string): Promise<Shape> {
  let o = shapes.get(cc);
  if (!o) {
    o = get(`borders/${cc}.json`).then((r) => r.json() as Promise<Shape>)
      .then((s) => ({ grow: s.grow, areas: s.areas.map((a) => ({ r: a.r.map((d) => decode(d, 1e4)), l: a.l.map((d) => decode(d, 1e4)) })) }))
      .catch(() => { shapes.delete(cc); return { grow: 0, areas: [] }; });
    shapes.set(cc, o);
  }
  return o;
}
/** Delta-coded integers back to degrees. */
function decode(d: number[], unit: number): number[] {
  const out = new Array<number>(d.length);
  for (let i = 0, x = 0, y = 0; i < d.length; i += 2) { out[i] = (x += d[i]) / unit; out[i + 1] = (y += d[i + 1]) / unit; }
  return out;
}

const shortNames = new Map<string, string>();
/** What a stop is called in the video: the user's own text, or a short form of the place's name. */
export const stopName = (s: Stop) => s.label || (s.place.kind === 'airport' && shortNames.get(s.place.code ?? '')) || s.place.name;
export const countryName = (cc: string) => countries.get(cc)?.name ?? '';

/** "47.5, 19.04" or "47.5 19.04", as copied from a maps app. */
export function parseCoords(text: string): { lat: number; lon: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function search(query: string, custom: CustomPlace[], limit = 8): Place[] {
  // "Portland, Oregon" / "Aarhus DK": the part after the comma narrows by region or country.
  const [head, ...tail] = query.split(',');
  const q = fold(head), where = fold(tail.join(' '));
  if (!q) return [];
  const hits: [score: number, place: Place][] = [];
  const consider = (r: Row) => {
    let s = 0;
    for (let i = 0; i < r.keys.length; i++) {
      const k = r.keys[i];
      let v = 0;
      if (k === q) v = 4; else if (k.startsWith(q)) v = 2; else if (k.includes(` ${q}`)) v = 1;
      if (v > s) s = v;
      if (r.place.kind === 'airport' && i === 0 && v === 4) s = 9;
    }
    if (!s) return;
    if (where) {
      const p = r.place;
      if (![p.region ?? '', p.near ?? '', p.cc, countryName(p.cc)].some((x) => fold(x).startsWith(where))) return;
    }
    hits.push([s * 2 + Math.log10(r.weight), r.place]);
  };
  for (const p of custom) consider({ place: p, keys: [fold(p.name)], weight: 1e8 });
  for (const r of rows) consider(r);
  const file = knownIndex && fileFor(q, knownIndex);
  if (file) for (const r of smallFiles.get(file) ?? []) consider(r);
  // The sources list some villages twice: keep the first of the same name within about 3 km.
  const out: Place[] = [];
  for (const [, p] of hits.sort((a, b) => b[0] - a[0])) {
    if (out.some((o) => o.kind === p.kind && Math.abs(o.lat - p.lat) < 0.03 && Math.abs(o.lon - p.lon) < 0.05 && fold(o.name) === fold(p.name))) continue;
    if (out.push(p) >= limit) break;
  }
  return out;
}

export function inRing(x: number, y: number, r: number[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
    if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
  return inside;
}
/** Areas by one-degree square, so that looking up a point only considers what is around it. */
let squares: Map<number, { cc: string; rings: number[][] }[]> | null = null;
const square = (x: number, y: number) => (Math.floor(x) + 180) * 200 + Math.floor(y) + 90;
function indexAreas() {
  const index: NonNullable<typeof squares> = new Map();
  for (const [cc, { polys }] of countries) for (const rings of polys) {
    const r = rings[0], area = { cc, rings };
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (let i = 0; i < r.length; i += 2) { w = Math.min(w, r[i]); e = Math.max(e, r[i]); s = Math.min(s, r[i + 1]); n = Math.max(n, r[i + 1]); }
    for (let x = Math.floor(w); x <= e; x++) for (let y = Math.floor(s); y <= n; y++) { const k = square(x, y), l = index.get(k); if (l) l.push(area); else index.set(k, [area]); }
  }
  return index;
}
export function countryAt(lon: number, lat: number): string {
  squares ??= indexAreas();
  return squares.get(square(lon, lat))?.find(({ rings }) => inRing(lon, lat, rings[0]) && !rings.slice(1).some((h) => inRing(lon, lat, h)))?.cc ?? '';
}
/** Kilometres of open sea on the straight line between two points, sampled about every 400 m. */
export function waterBetween(a: LonLat, b: LonLat): number {
  const d = km(a, b), n = Math.max(4, Math.min(60, Math.ceil(d / 0.4)));
  let wet = 0;
  for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; if (!countryAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) wet++; }
  return (d * wet) / n;
}
