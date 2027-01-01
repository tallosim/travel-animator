import { beforeAll, describe, expect, it, vi } from 'vitest';
import { countries, countryAt, loadPlaces, loadSmall, parseCoords, search, stopName } from '../src/data/places';
import { angle, km, slerp, toLonLat, toVec, type LonLat } from '../src/engine/geo';
import { REGIONS, file } from './data';
import { cuts } from '../src/engine/export';
import { buildLegs, type Leg } from '../src/engine/routes';
import { sameMoment } from '../src/engine/moment';
import { buildTimeline, spread } from '../src/engine/timeline';
import { DEFAULT_LOOK, fromFile, merge, newTrip, openingOf, toFile, uid } from '../src/store';
import sharp from 'sharp';
import { boatRoute, source } from '../src/data/boat';
import { seaRoute } from '../src/data/sea';
import { insert, moveTo, nudge, passes, paste, range } from '../src/stops';
import type { Mode, Stop } from '../src/types';

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url: string) => new Response(file(url)));
  source.alpha = async (key) => new Uint8Array(await sharp(file(`earth/${key}.webp`)).extractChannel(3).raw().toBuffer());
  await loadPlaces();
});
const stop = (q: string, mode: Mode, more: Partial<Stop> = {}): Stop => ({ id: uid(), mode, place: search(q, [], 1)[0], ...more });

describe('search', () => {
  it.each([['Budapest', 'HU'], ['CPH', 'DK'], ['Bécs', 'AT'], ['Wien', 'AT'], ['aarhus', 'DK'], ['Fonyód', 'HU'], ['Valparaíso', 'CL'], ['San Carlos de Bariloche', 'AR'], ['Győr', 'HU'], ['Portland, Maine', 'US']])('%s', async (q, cc) => {
    await loadSmall(q);
    expect(search(q, [], 1)[0]?.cc).toBe(cc);
  });
  it.skipIf(!REGIONS).each([
    ['Ærøskøbing', 'DK'], ['Iborfia', 'HU'], ['Gyürüs', 'HU'], ['Tunø By', 'DK'], ['Kivik', 'SE'], ['Jukkasjärvi', 'SE'], ['El Chaltén', 'AR'], ['Purmamarca', 'AR'],
    ['Reine', 'NO'], ['Hallstatt', 'AT'], ['Gimmelwald', 'CH'], ['Giethoorn', 'NL'], ['Oia', 'GR'], ['Monsanto', 'PT'], ['Portmagee', 'IE'], ['Vík í', 'IS'],
    ['Żabie', 'PL'], ['Ischl', 'AT'], ['Civita di Bagnoregio', 'IT'], ['Rocamadour', 'FR'], ['Portree', 'GB'], ["Villa O'Higgins", 'CL'],
  ])('knows the village %s', async (q, cc) => {
    await loadSmall(q);
    expect(search(q, [], 40).some((p) => p.cc === cc)).toBe(true);
  });
  it('never offers the same village twice', async () => {
    for (const q of ['fjäll', 'fjällb', 'neustadt', 'berga', 'san antonio', 'nov']) {
      await loadSmall(q);
      const ids = search(q, [], 200).map((p) => `${p.kind}|${p.code ?? ''}|${p.name}|${p.lat},${p.lon}`);
      expect(new Set(ids).size, q).toBe(ids.length);
    }
  });
  it('keeps big cities first', async () => {
    for (const [q, name] of [['par', 'Paris'], ['lond', 'London'], ['budap', 'Budapest'], ['berl', 'Berlin'], ['mosc', 'Moscow'], ['copenh', 'Copenhagen']]) { await loadSmall(q); expect(search(q, [], 1)[0].name, q).toBe(name); }
  });
  it.each([['Torres del Paine', 'CL'], ['Hortobágyi Nemzeti Park', 'HU'], ['Thy National Park', 'DK'], ['Mols Bjerge', 'DK'], ['Yosemite', 'US']])('finds the national park %s', (q, cc) => {
    expect(search(q, []).some((p) => p.kind === 'park' && p.cc === cc)).toBe(true);
  });
  it.each([['BUD', 'Budapest Airport'], ['GRU', 'São Paulo Guarulhos Airport'], ['USH', 'Ushuaia Airport'], ['LHR', 'London Heathrow Airport'], ['BRU', 'Brussels Airport'], ['MXP', 'Milan Malpensa Airport'], ['CPH', 'Copenhagen Airport'], ['AAR', 'Aarhus Airport'], ['CDG', 'Paris Charles de Gaulle Airport'], ['FRA', 'Frankfurt Airport']])('calls %s %s', (code, name) => {
    expect(stopName(stop(code, 'plane'))).toBe(name);
  });
  it('keeps a name the user typed', () => expect(stopName(stop('BUD', 'plane', { label: 'Home' }))).toBe('Home'));
  it('reads coordinates', () => {
    expect(parseCoords('47.5, 19.04')).toEqual({ lat: 47.5, lon: 19.04 });
    expect(parseCoords('-33.45 -70.66')).toEqual({ lat: -33.45, lon: -70.66 });
    expect(parseCoords('99, 10')).toBeNull();
    expect(parseCoords('Paris')).toBeNull();
  });
  it('finds the country of a point', () => {
    expect([countryAt(19.04, 47.5), countryAt(12.57, 55.68), countryAt(-70.65, -33.46), countryAt(-30, 40)]).toEqual(['HU', 'DK', 'CL', '']);
  });
});

describe('sea routes stay on the water', () => {
  const land = () => [...countries.values()].map((c) => c.polys);
  it.each<[string, LonLat, LonLat, number, number]>([
    ['Copenhagen - Oslo', [12.5655, 55.6759], [10.7461, 59.9127], 480, 620], ['Barcelona - Palma', [2.159, 41.3888], [2.6502, 39.5694], 200, 270],
    ['Buenos Aires - Montevideo', [-58.3772, -34.6132], [-56.1882, -34.9033], 190, 260], ['Lisbon - Athens', [-9.1333, 38.7167], [23.7162, 37.9795], 2900, 3900],
  ])('%s', (_n, a, b, lo, hi) => {
    const r = seaRoute(a, b, land())!;
    const len = r.slice(1).reduce((s, q, i) => s + km(r[i], q), 0);
    expect(len).toBeGreaterThan(lo);
    expect(len).toBeLessThan(hi);
    // Away from the ports, hardly any sample may be on land.
    let wet = 0, all = 0;
    for (let i = 2; i < r.length - 1; i++) for (let k = 0; k < 20; k++) {
      const x = r[i - 1][0] + ((r[i][0] - r[i - 1][0]) * k) / 20, y = r[i - 1][1] + ((r[i][1] - r[i - 1][1]) * k) / 20;
      all++; if (!countryAt(x, y)) wet++;
    }
    expect(wet / all).toBeGreaterThan(0.93);
  }, 20_000);
});

describe('timeline', () => {
  const make = async (stops: Stop[]) => { const legs = await buildLegs(stops); return { legs, tl: buildTimeline(stops, legs, DEFAULT_LOOK) }; };
  it('moves the camera smoothly and always ends', async () => {
    const stops = [stop('Budapest', 'car'), stop('Vienna', 'train'), stop('Linz', 'car', { via: true }), stop('Munich', 'car'), stop('JFK', 'plane'), stop('Auckland', 'plane'), stop('Auckland', 'hike')];
    const { tl, legs } = await make(stops);
    expect(legs).toHaveLength(6);
    expect(tl.duration).toBeGreaterThan(10);
    let prev = tl.camera(0);
    for (let t = 1 / 60; t <= tl.duration; t += 1 / 60) {
      const c = tl.camera(t);
      expect(Number.isFinite(c.dist + c.pitch + c.target.x + c.target.y + c.target.z)).toBe(true);
      // Per frame, neither the view nor the zoom may jump: under a fifteenth of the picture.
      expect(angle(c.target, prev.target) / Math.min(1.5, c.dist * 0.54), `turn at ${t.toFixed(2)}`).toBeLessThan(1 / 15);
      expect(Math.abs(Math.log(c.dist / prev.dist)), `zoom at ${t.toFixed(2)}`).toBeLessThan(0.16);
      prev = c;
    }
  });
  it('copes with empty and single-stop trips and repeated places', async () => {
    expect((await make([])).tl.duration).toBe(0);
    expect((await make([stop('Budapest', 'car')])).tl.duration).toBeGreaterThan(2);
    const again = await make([stop('Budapest', 'car'), stop('Budapest', 'car'), stop('Budapest', 'train')]);
    for (let t = 0; t < again.tl.duration; t += 0.1) expect(Number.isFinite(again.tl.camera(t).target.x)).toBe(true);
  });
  it('fans out repeated flights', async () => {
    const { legs } = await make([stop('Budapest', 'car'), stop('London', 'plane'), stop('Budapest', 'plane'), stop('London', 'plane')]);
    const mid = legs.map((l) => l.ground[Math.floor(l.ground.length / 2)]);
    expect(angle(mid[0], mid[1])).toBeGreaterThan(0.002);
    expect(angle(mid[0], mid[2])).toBeCloseTo(angle(mid[0], mid[1]), 5);
    expect(angle(mid[1], mid[2])).toBeCloseTo(2 * angle(mid[0], mid[1]), 5); // one on either side
  });
  it.each([2, 3, 11, 40])('keeps %s flights between two cities apart but close together', async (n) => {
    const { legs } = await make(Array.from({ length: n + 1 }, (_, i) => stop(i % 2 ? 'Copenhagen' : 'Budapest', 'plane')));
    const mid = legs.map((l) => l.ground[Math.floor(l.ground.length / 2)]), d = angle(legs[0].ground[0], legs[0].ground[legs[0].ground.length - 1]);
    const gaps = mid.flatMap((p, i) => mid.slice(i + 1).map((q) => angle(p, q) / d));
    expect(Math.max(...gaps)).toBeLessThan(0.27);
    expect(Math.min(...gaps)).toBeGreaterThan(Math.min(0.03, 0.2 / n));
  });
});

describe('trip files', () => {
  const trip = () => newTrip('Tour', [stop('Budapest', 'car', { label: 'Home' }), stop('CPH', 'plane')]);
  it('survive a round trip', () => {
    const t = trip();
    t.look.water = 'satellite';
    const back = fromFile(toFile({ trips: [t], places: [] })).trips[0];
    const bare = (s: Stop[]) => s.map(({ id: _, ...r }) => r);
    expect({ ...back, stops: bare(back.stops) }).toEqual({ ...t, stops: bare(t.stops) });
  });
  it('keep the watermark unless it was turned off', () => {
    const read = (look: object) => fromFile(JSON.stringify({ app: 'travel-animator', trips: [{ name: 'X', stops: [], look }] })).trips[0].look.watermark;
    expect(read({})).toBe(true); // trips from before there was one
    expect(read({ watermark: false })).toBe(false);
  });
  it('never overwrite a trip that is already here', () => {
    const t = trip(), { bundle, open } = merge({ trips: [t], places: [] }, fromFile(toFile({ trips: [{ ...t, name: 'Other' }], places: [] })));
    expect(bundle.trips).toHaveLength(2);
    expect(bundle.trips.find((x) => x.id === t.id)?.name).toBe('Tour');
    expect(open).not.toBe(t.id);
  });
  it('reject other files and drop broken stops', () => {
    expect(() => fromFile('hello')).toThrow(/not valid JSON/);
    expect(() => fromFile('{"a":1}')).toThrow(/Travel Animator/);
    const bad = JSON.stringify({ app: 'travel-animator', trips: [{ name: 5, stops: [{ place: { name: 'X', lat: 200, lon: 0 } }, { mode: 'rocket', place: { name: 'Ok', lat: 1, lon: 2 } }], look: { speed: 'fast', color: 'url(x)' } }] });
    const t = fromFile(bad).trips[0];
    expect(t.stops).toHaveLength(1);
    expect(t.stops[0].mode).toBe('car');
    expect(t.look).toEqual(DEFAULT_LOOK);
  });
});

describe('route and country colours', () => {
  const read = (look: object) => { const { color, countryColor } = fromFile(JSON.stringify({ app: 'travel-animator', trips: [{ name: 'X', stops: [], look }] })).trips[0].look; return [color, countryColor]; };
  it('are the same blue to begin with, and kept apart', () => {
    expect(DEFAULT_LOOK.countryColor).toBe(DEFAULT_LOOK.color);
    expect(read({})).toEqual([DEFAULT_LOOK.color, DEFAULT_LOOK.color]);
    expect(read({ color: '#ff5a5f', countryColor: '#2fc98a' })).toEqual(['#ff5a5f', '#2fc98a']);
  });
  it('stay as they were in trips that only have one colour', () => {
    expect(read({ color: '#ff5a5f' })).toEqual(['#ff5a5f', '#ff5a5f']);
    expect(read({ color: '#ff5a5f', countryColor: 'red' })).toEqual(['#ff5a5f', '#ff5a5f']);
  });
});

describe('country shapes', () => {
  it.each(['DK', 'HU', 'AT', 'CL', 'AR', 'US', 'CN'])('%s holds a city well inside it and only lines on land', async (cc) => {
    const { loadShape, inRing } = await import('../src/data/places');
    const inside = { DK: [9.4, 56.45], HU: [19.04, 47.5], AT: [16.37, 48.21], CL: [-70.65, -33.45], AR: [-58.4, -34.61], US: [-77.04, 38.9], CN: [116.4, 39.9] }[cc]!;
    const s = await loadShape(cc);
    expect(s.areas.some((a) => inRing(inside[0], inside[1], a.r[0]))).toBe(true);
    const border = s.areas.flatMap((a) => a.l).reduce((t, l) => { for (let i = 2; i < l.length; i += 2) t += km([l[i - 2], l[i - 1]], [l[i], l[i + 1]]); return t; }, 0);
    // Denmark borders on land over 67 km, Hungary over about 2,200 km.
    const [lo, hi] = { DK: [40, 130], HU: [1900, 2700], AT: [2200, 3100], CL: [5500, 11000], AR: [8000, 15000], US: [7000, 16000], CN: [17000, 32000] }[cc]!;
    // Without regions the outlines are coarser, which makes winding borders shorter.
    expect(border).toBeGreaterThan(REGIONS ? lo : lo * 0.75);
    expect(border).toBeLessThan(hi);
  });
});

describe('slerp', () => {
  it.each([0.0001, 0.002, 0.005, 0.05, 1, 60, 179])('stays between two points %s degrees apart', (gap) => {
    const a = toVec(10, 56), b = toVec(10 + gap, 56), whole = angle(a, b);
    for (const t of [0.25, 0.5, 0.75]) {
      const p = slerp(a, b, t);
      expect(angle(a, p) / whole).toBeCloseTo(t, 3);
      expect(angle(p, b) / whole).toBeCloseTo(1 - t, 3);
    }
  });
  it('draws short drives without kinks', async () => {
    const at = (lat: number, lon: number): Stop => ({ id: uid(), mode: 'car', place: { name: 'x', cc: 'DK', lat, lon, kind: 'city' } });
    const [leg] = await buildLegs([at(56.1567, 10.2108), at(56.3, 10.619)]);
    for (let i = 6; i < leg.ground.length - 4; i++) { // the ends turn off the road towards the stop
      const u = leg.ground[i - 1].clone().sub(leg.ground[i - 2]), v = leg.ground[i].clone().sub(leg.ground[i - 1]);
      expect(u.angleTo(v), `corner at point ${i}`).toBeLessThan(0.45);
    }
  });
});

describe('several stops at once', () => {
  const list = (names: string) => [...names].map((n): Stop => ({ id: n, mode: 'car', place: { name: n, cc: 'DK', lat: 56, lon: 10, kind: 'city' } }));
  const text = (s: Stop[]) => s.map((x) => x.place.name).join('');
  const ids = (s: string) => new Set(s);
  it.each([['bc', 0, 'bcadef'], ['bc', 6, 'adefbc'], ['bc', 2, 'abcdef'], ['be', 4, 'acdbef'], ['abcdef', 3, 'abcdef'], ['a', 1, 'abcdef'], ['f', 0, 'fabcde']])('moves %s to gap %s', (who, gap, want) => {
    expect(text(moveTo(list('abcdef'), ids(who), gap))).toBe(want);
  });
  it.each<[string, -1 | 1, string]>([['cd', -1, 'acdbef'], ['cd', 1, 'abecdf'], ['ab', -1, 'abcdef'], ['ef', 1, 'abcdef'], ['bd', -1, 'bdacef'], ['ac', 1, 'bdacef'], ['', 1, 'abcdef']])('nudges %s by %s', (who, by, want) => {
    expect(text(nudge(list('abcdef'), ids(who), by))).toBe(want);
  });
  it('pastes copies with their own ids after the selection, or at the end', () => {
    const a = list('abcd'), one = paste(a, a.slice(0, 2), ids('bc')), two = paste(a, a.slice(0, 2), ids(''));
    expect(text(one.stops)).toBe('abcabd');
    expect(text(two.stops)).toBe('abcdab');
    expect(new Set(one.stops.map((s) => s.id)).size).toBe(6);
    expect(one.stops.filter((s) => one.ids.has(s.id)).map((s) => s.place.name)).toEqual(['a', 'b']);
    expect(text(a)).toBe('abcd');
  });
  it('inserts a stop and guesses how you get there', () => {
    const at = (name: string, lat: number, lon: number, kind: 'city' | 'airport' = 'city') => ({ name, cc: '', lat, lon, kind });
    const trip: Stop[] = [{ id: '1', mode: 'car', place: at('Aarhus', 56.2, 10.2) }, { id: '2', mode: 'train', place: at('Copenhagen', 55.7, 12.6) }, { id: '3', mode: 'plane', place: at('Santiago', -33.5, -70.6) }];
    const show = (s: Stop[]) => s.map((x) => `${x.place.name} ${x.mode}`).join(', ');
    expect(show(insert(trip, at('Odense', 55.4, 10.4), 1))).toBe('Aarhus car, Odense train, Copenhagen train, Santiago plane');
    expect(show(insert(trip, at('Lisbon', 38.7, -9.1), 2))).toBe('Aarhus car, Copenhagen train, Lisbon plane, Santiago plane');
    expect(show(insert(trip, at('Malmö', 55.6, 13), 2))).toBe('Aarhus car, Copenhagen train, Malmö car, Santiago plane');
    expect(show(insert(trip, at('Aalborg', 57, 9.9), 0))).toBe('Aalborg car, Aarhus train, Copenhagen train, Santiago plane');
    expect(show(insert(trip, at('Valparaíso', -33, -71.6), 3))).toBe('Aarhus car, Copenhagen train, Santiago plane, Valparaíso car');
    expect(show(insert([], at('Aarhus', 56.2, 10.2), 0))).toBe('Aarhus car');
  });
  it('selects a range in either direction', () => {
    expect(range(list('abcdef'), 'e', 'b').join('')).toBe('bcde');
    expect(range(list('abc'), 'gone', 'b')).toEqual(['b']);
  });
  it('ignores a pass-through mark on the first and last stop', () => {
    const a = list('abc').map((s) => ({ ...s, via: true }));
    expect(a.map((_, i) => passes(a, i))).toEqual([false, true, false]);
  });
});

describe.skipIf(!REGIONS)('driving to places off the main roads', () => {
  const at = (name: string, lon: number, lat: number, mode: Mode = 'car'): Stop => ({ id: uid(), mode, place: { name, cc: '', lat, lon, kind: 'city' } });
/** Longest stretch without land underneath, in km. */
  const swim = (l: Leg) => { const p = l.ground.map((v) => toLonLat(v)); let run = 0, max = 0; for (let i = 1; i < p.length; i++) { run = countryAt(...p[i]) ? 0 : run + km(p[i - 1], p[i]); max = Math.max(max, run); } return max; };
  it('takes the ferry to an island without main roads', async () => {
    const [leg] = await buildLegs([at('Athens', 23.7162, 37.9795), at('Santorini', 25.43, 36.42)]);
    expect(leg.source).toBe('map');
    expect(leg.km).toBeGreaterThan(230);
    expect(leg.km).toBeLessThan(380);
  });
  // The last number is the longest stretch that may look like water: bridges, and roads right at the
  // shore, which the simplified outline used here cuts off.
  it.each<[string, Stop, Stop, number, number, number]>([
    ['Aarhus - Mols Bjerge', at('Aarhus', 10.2108, 56.1567), at('Mols Bjerge', 10.5125, 56.2075), 42, 50, 2],
    ['El Calafate - El Chaltén', at('El Calafate', -72.2768, -50.3375), at('El Chaltén', -72.8863, -49.3315), 200, 230, 1],
    ['Aarhus - Ebeltoft', at('Aarhus', 10.2108, 56.1567), at('Ebeltoft', 10.682, 56.1944), 48, 58, 5],
    ['Naples - Sorrento', at('Naples', 14.2681, 40.8518), at('Sorrento', 14.3756, 40.6263), 42, 55, 4],
    ['Bergen - Voss', at('Bergen', 5.328, 60.393), at('Voss', 6.4156, 60.6285), 90, 120, 9],
    ['Split - Omiš', at('Split', 16.4402, 43.5089), at('Omiš', 16.6886, 43.4447), 22, 32, 9],
  ])('%s stays on land', async (_n, a, b, lo, hi, water) => {
    const [leg] = await buildLegs([a, b]);
    expect(leg.source).toBe('map');
    expect(leg.km).toBeGreaterThan(lo);
    expect(leg.km).toBeLessThan(hi);
    expect(swim(leg)).toBeLessThan(water);
  });
});

describe('the preview after a change', () => {
  const at = (name: string, lon: number, lat: number): Stop => ({ id: name, mode: 'plane', place: { name, cc: '', lat, lon, kind: 'city' } });
  const all = { A: at('A', 10, 56), B: at('B', 12, 55), C: at('C', 19, 47), D: at('D', 2, 48), E: at('E', -3, 40) };
  const scene = async (names: string, look = DEFAULT_LOOK) => { const stops = [...names].map((n) => all[n as keyof typeof all]); return { stops, timeline: buildTimeline(stops, await buildLegs(stops), look) }; };
  /** Degrees between what two scenes show. */
  const apart = (a: Awaited<ReturnType<typeof scene>>, t: number, b: typeof a, u: number) => (angle(a.timeline.camera(t).target, b.timeline.camera(u).target) * 180) / Math.PI;
  it.each([['ABCDE', 'ACBDE'], ['ABCDE', 'CABDE'], ['ABCDE', 'ABDEC'], ['ABCDE', 'BC'], ['ABC', 'ADEBC']])('stays at C when %s becomes %s', async (from, to) => {
    const a = await scene(from), b = await scene(to), t = a.timeline.arrive[from.indexOf('C')] + 0.3, u = sameMoment(a, b, t);
    expect(apart(a, t, b, u)).toBeLessThan(0.01);
    expect(b.timeline.motion(u)).toBeNull();
  });
  it('stays at the same point of a leg that is still there, also at another speed', async () => {
    const a = await scene('ABCD'), l = a.timeline.legs[1], t = l.t0 + 0.3 * (l.t1 - l.t0);
    for (const b of [await scene('DABC'), await scene('ABCD', { ...DEFAULT_LOOK, speed: 2 })]) expect(apart(a, t, b, sameMoment(a, b, t))).toBeLessThan(0.5);
  });
  it('goes to the nearer end when the leg is gone', async () => {
    const a = await scene('ABCD'), b = await scene('ACBD'), l = a.timeline.legs[1];
    const early = b.timeline.camera(sameMoment(a, b, l.t0 + 0.2 * (l.t1 - l.t0))), late = b.timeline.camera(sameMoment(a, b, l.t0 + 0.8 * (l.t1 - l.t0)));
    expect(angle(early.target, toVec(12, 55))).toBeLessThan(1e-3);
    expect(angle(late.target, toVec(19, 47))).toBeLessThan(1e-3);
  });
  it('goes to a neighbour when the stop is deleted, and to the start in another trip', async () => {
    const a = await scene('ABC'), t = a.timeline.arrive[1] + 0.3, b = await scene('AC'), c = await scene('DE');
    expect(angle(b.timeline.camera(sameMoment(a, b, t)).target, toVec(10, 56))).toBeLessThan(1e-3);
    expect(sameMoment(a, c, t)).toBe(0);
  });
  it('leaves the start, the closing view and an unchanged trip alone', async () => {
    const a = await scene('ABC'), b = await scene('ACB');
    expect(sameMoment(a, b, 0)).toBe(0);
    expect(sameMoment(a, b, a.timeline.duration)).toBeCloseTo(b.timeline.duration, 6);
    for (let t = 0; t <= a.timeline.duration; t += 0.37) expect(sameMoment(a, a, t)).toBeCloseTo(t, 6);
  });
});

describe.skipIf(!REGIONS)('boat trips on inland waters', () => {
  it.each<[string, LonLat, LonLat, number, number, LonLat[]]>([
    // The Telemark canal is 105 km long and goes by Ulefoss, Lunde and Kviteseid.
    ['Skien - Dalen', [9.609, 59.2096], [8.0049, 59.445], 95, 118, [[9.266, 59.282], [9.1, 59.3], [8.49, 59.4]]],
    ['Passau - Vienna', [13.4637, 48.5748], [16.3738, 48.2082], 270, 330, [[14.29, 48.31], [15.6, 48.4]]],
    ['Siófok - Keszthely', [18.058, 46.904], [17.2433, 46.7681], 60, 80, []],
    ['Como - Bellagio', [9.0832, 45.8081], [9.2575, 45.9873], 22, 34, []],
  ])('%s', async (_n, a, b, lo, hi, via) => {
    const r = (await boatRoute(a, b))!;
    const len = r.line.slice(1).reduce((s, q, i) => s + km(r.line[i], q), 0);
    expect(len).toBeGreaterThan(lo);
    expect(len).toBeLessThan(hi);
    for (const p of via) expect(Math.min(...r.line.flatMap((q, i) => (i ? [0, 0.25, 0.5, 0.75].map((t) => km([r.line[i - 1][0] + (q[0] - r.line[i - 1][0]) * t, r.line[i - 1][1] + (q[1] - r.line[i - 1][1]) * t], p)) : []))), `passes ${p}`).toBeLessThan(3);
  }, 20_000);
});

describe('the opening title', () => {
  const look = { ...DEFAULT_LOOK, title: 'Norway', subtitle: 'Summer 2026' };
  const time = async (l: typeof look) => { const stops = [stop('Budapest', 'car'), stop('Vienna', 'car')]; return buildTimeline(stops, await buildLegs(stops), l); };
  it('adds time at the start, and nothing when it is off or empty', async () => {
    const plain = await time(DEFAULT_LOOK), on = await time(look), off = await time({ ...look, opening: false });
    expect(off.duration).toBeCloseTo(plain.duration, 9);
    expect(off.title).toBe(0);
    expect(on.duration - plain.duration).toBeCloseTo(on.title, 9);
    expect((await time({ ...look, title: '' })).title).toBe(on.title); // a subtitle alone also counts
  });
  it('lasts as long as set, at any speed', async () => {
    const plain = (await time(DEFAULT_LOOK)).duration, fast = (await time({ ...DEFAULT_LOOK, speed: 2 })).duration;
    for (const openingTime of [1, 6.5, 10]) {
      expect((await time({ ...look, openingTime })).duration - plain).toBeCloseTo(openingTime, 9);
      expect((await time({ ...look, openingTime, speed: 2 })).duration - fast).toBeCloseTo(openingTime, 9);
    }
  });
  it.each([1, 2.8, 10])('turns the globe slowly and sets off without a jolt, in %s s', async (openingTime) => {
    const tl = await time({ ...look, openingTime });
    let prev = tl.camera(0);
    for (let t = 1 / 60; t < tl.arrive[0] + 0.5; t += 1 / 60) {
      const c = tl.camera(t);
      expect(angle(c.target, prev.target) / Math.min(1.5, c.dist * 0.54), `turn at ${t.toFixed(2)}`).toBeLessThan(t < tl.title ? 0.008 : 1 / 15);
      expect(Math.abs(Math.log(c.dist / prev.dist)), `zoom at ${t.toFixed(2)}`).toBeLessThan(0.16);
      prev = c;
    }
  });
  it('uses the trip name unless a title is typed, but not the name of an unnamed trip', () => {
    const named = { ...newTrip('Norway 2026'), look: { ...DEFAULT_LOOK } };
    expect(openingOf(named).title).toBe('Norway 2026');
    expect(openingOf({ ...named, look: { ...DEFAULT_LOOK, title: ' Fjords ', subtitle: ' by boat ' } })).toMatchObject({ title: 'Fjords', subtitle: 'by boat' });
    expect(openingOf(newTrip()).title).toBe('');
  });
});

describe('countries on the way', () => {
  const visit = async (...stops: Stop[]) => { const legs = await buildLegs(stops); return { legs, tl: buildTimeline(stops, legs, DEFAULT_LOOK) }; };
  it.skipIf(!REGIONS).each<[string, string, Mode, string]>([
    ['Copenhagen', 'Vienna', 'car', 'DK DE* CZ* AT'],
    ['Aarhus', 'Salzburg', 'car', 'DK DE* AT'],
    ['Copenhagen', 'Lisbon', 'car', 'DK DE* NL* BE* FR* ES* PT'],
    ['Budapest', 'Amsterdam', 'train', 'HU AT* DE* NL'],
    ['Santiago', 'Buenos Aires', 'bus', 'CL AR'],
    ['Zurich', 'Innsbruck', 'car', 'CH LI* AT'], // 6 km of Liechtenstein
    ['Freiburg', 'Karlsruhe', 'car', 'DE'], // along the French border
    ['Basel', 'Strasbourg', 'car', 'CH FR'], // along the German border
    ['Aarhus', 'Copenhagen', 'car', 'DK'],
    ['Vienna', 'Budapest', 'ferry', 'AT SK* HU'], // the Danube runs through Bratislava
    ['Basel', 'Strasbourg', 'ferry', 'CH FR'],
    ['Copenhagen', 'Oslo', 'ferry', 'DK NO'], // past Sweden
    ['Stockholm', 'Helsinki', 'ferry', 'SE FI'],
    ['Copenhagen', 'Vienna', 'plane', 'DK AT'], // flying over does not count
  ])('%s - %s by %s: %s', async (a, b, mode, want) => {
    const { tl } = await visit(stop(a, 'car'), stop(b, mode)), { stays } = tl;
    expect(stays.map((s) => s.cc + (s.transit ? '*' : '')).join(' ')).toBe(want);
    stays.forEach((s, i) => {
      expect(s.t1 - s.t0).toBeGreaterThan(0.6);
      if (i) { expect(s.t0).toBeGreaterThanOrEqual(stays[i - 1].t1 - 1e-9); expect(s.t0).toBeLessThan(tl.legs[0].t1); }
    });
  }, 20_000);
  it('lights a country up when the vehicle crosses the border', async () => {
    const { legs, tl } = await visit(stop('Aarhus', 'car'), stop('Salzburg', 'car'));
    expect(tl.drawn(0, tl.stays[1].t0)).toBeCloseTo(legs[0].countries[1].u0, 2);
  });
  it('also counts countries around a place that is only passed', async () => {
    const { tl } = await visit(stop('Copenhagen', 'car'), stop('Prague', 'car', { via: true }), stop('Vienna', 'car'), stop('Copenhagen', 'plane'));
    expect(tl.stays.map((s) => s.cc).join(' ')).toBe('DK DE CZ AT DK');
  });
  it('keeps crowded times apart without moving the others', () => {
    expect(spread([1, 5, 9], 1, 0, 10)).toEqual([1, 5, 9]);
    expect(spread([1, 5, 5.2, 9], 1, 0, 10).map((x) => +x.toFixed(6))).toEqual([1, 4.6, 5.6, 9]);
    expect(spread([9.8, 9.9, 9.95], 1, 0, 10).map((x) => +x.toFixed(6))).toEqual([8, 9, 10]);
    expect(spread([], 1, 0, 10)).toEqual([]);
  });
});

describe('splitting the video', () => {
  const lengths = (duration: number, split: number, fps = 30) => { const at = cuts(duration, { type: 'mp4', fps, split }); return at.slice(1).map((f, i) => f - at[i]); };
  it('keeps it whole when off, short enough, or a GIF', () => {
    expect(cuts(83.2, { type: 'mp4', fps: 30, split: 0 })).toEqual([0, 2496]);
    expect(cuts(60, { type: 'mp4', fps: 30, split: 60 })).toEqual([0, 1800]);
    expect(cuts(83.2, { type: 'gif', fps: 30, split: 15 })).toEqual([0, 1248]);
  });
  it.each([[60.01, 60], [61, 60], [83.21, 15], [301.7, 15], [95.55, 30]])('cuts %d seconds into even parts of up to %d', (duration, split) => {
    for (const fps of [30, 60]) {
      const parts = lengths(duration, split, fps);
      expect(parts.length).toBe(Math.ceil(duration / split));
      expect(Math.max(...parts)).toBeLessThanOrEqual(split * fps);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      expect(parts.reduce((a, b) => a + b)).toBe(Math.ceil(duration * fps));
    }
  });
});
