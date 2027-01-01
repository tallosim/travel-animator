import { useCallback, useEffect, useRef, useState } from 'react';
import type { Aspect, CustomPlace, Look, Mode, Place, Stop, Trip } from './types';

const TRIPS = 'travel-animator.trips', PLACES = 'travel-animator.places', CURRENT = 'travel-animator.current';
const MODES: Mode[] = ['plane', 'train', 'car', 'bus', 'ferry', 'hike'];
const ASPECTS: Aspect[] = ['16:9', '1:1', '4:5', '9:16'];

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const DEFAULT_LOOK: Look = {
  aspect: '1:1', speed: 1, hold: 0.7, units: 'km', color: '#2f86ff', countryColor: '#2f86ff', vehicleSize: 1,
  water: 'blue', opening: true, title: '', subtitle: '', openingTime: 2.8, highlight: true, countryNames: true, counter: true, summary: true, watermark: true,
};
export const NEW_TRIP = 'New trip';
/** The look with the texts that really appear: no title card for a trip that has no name yet. */
export const openingOf = ({ name, look }: Pick<Trip, 'name' | 'look'>): Look => ({ ...look, title: look.title.trim() || (name === NEW_TRIP ? '' : name.trim()), subtitle: look.subtitle.trim() });
export const newTrip = (name = NEW_TRIP, stops: Stop[] = []): Trip => ({ id: uid(), name, updated: Date.now(), stops, look: { ...DEFAULT_LOOK } });

function sampleTrip(): Trip {
  const at = (mode: Mode, name: string, cc: string, lat: number, lon: number, more: Partial<Place> = {}): Stop => ({ id: uid(), mode, place: { name, cc, lat, lon, kind: 'city', ...more } });
  return newTrip('Sample: Copenhagen to Santiago', [
    at('car', 'Copenhagen', 'DK', 55.6759, 12.5655), at('train', 'Aarhus', 'DK', 56.1567, 10.2108), at('bus', 'Hamburg', 'DE', 53.5511, 9.9937),
    at('train', 'Munich', 'DE', 48.1374, 11.5755), at('car', 'Schladming', 'AT', 47.3929, 13.6872), at('hike', 'Hallstatt', 'AT', 47.5622, 13.6493),
    at('car', 'Budapest', 'HU', 47.4979, 19.0402), at('plane', 'Santiago', 'CL', -33.4569, -70.6483), at('bus', 'Mendoza', 'AR', -32.8908, -68.8272),
    at('plane', 'Buenos Aires', 'AR', -34.6132, -58.3772), at('ferry', 'Montevideo', 'UY', -34.9033, -56.1882),
  ]);
}

// ---- reading untrusted data: files people upload, and whatever an older version stored
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown, max = 120) => (typeof x === 'string' ? x.slice(0, max) : '');
const num = (x: unknown, lo: number, hi: number, or: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : or);
const bool = (x: unknown, or: boolean) => (typeof x === 'boolean' ? x : or);

export function readPlace(x: unknown): Place | null {
  if (!isObj(x) || !str(x.name).trim() || typeof x.lat !== 'number' || typeof x.lon !== 'number' || !(Math.abs(x.lat) <= 90) || !(Math.abs(x.lon) <= 180)) return null;
  return {
    name: str(x.name), cc: /^[A-Z]{2}$/.test(str(x.cc)) ? str(x.cc) : '', lat: x.lat, lon: x.lon,
    kind: x.kind === 'airport' || x.kind === 'park' || x.kind === 'custom' ? x.kind : 'city',
    ...(str(x.region) && { region: str(x.region) }), ...(str(x.code) && { code: str(x.code, 4) }),
  };
}
export function readStops(x: unknown): Stop[] {
  return (Array.isArray(x) ? x : []).flatMap((s): Stop[] => {
    const place = isObj(s) && readPlace(s.place);
    if (!place) return [];
    return [{ id: uid(), place, mode: MODES.includes(s.mode as Mode) ? (s.mode as Mode) : 'car', ...(str(s.label) && { label: str(s.label) }), ...(s.via === true && { via: true }) }];
  });
}
const hex = (x: unknown, or: string) => (/^#[0-9a-f]{6}$/i.test(str(x)) ? str(x) : or);
export function readTrip(x: unknown): Trip | null {
  if (!isObj(x) || !Array.isArray(x.stops)) return null;
  const l = isObj(x.look) ? x.look : {}, d = DEFAULT_LOOK;
  const stops = readStops(x.stops);
  return {
    id: str(x.id, 40) || uid(), name: str(x.name) || 'Untitled trip', updated: num(x.updated, 0, 1e14, Date.now()), stops,
    look: {
      aspect: ASPECTS.includes(l.aspect as Aspect) ? (l.aspect as Aspect) : d.aspect, speed: num(l.speed, 0.25, 4, d.speed), hold: num(l.hold, 0, 10, d.hold),
      units: l.units === 'mi' ? 'mi' : 'km', color: hex(l.color, d.color),
      // Trips from before the two could differ keep the look they had.
      countryColor: hex(l.countryColor, hex(l.color, d.countryColor)), vehicleSize: num(l.vehicleSize, 0.4, 2.5, d.vehicleSize),
      water: l.water === 'satellite' ? 'satellite' : 'blue', opening: bool(l.opening, d.opening), title: str(l.title, 80), subtitle: str(l.subtitle), openingTime: num(l.openingTime, 1, 10, d.openingTime), highlight: bool(l.highlight, d.highlight), countryNames: bool(l.countryNames, d.countryNames), counter: bool(l.counter, d.counter), summary: bool(l.summary, d.summary), watermark: bool(l.watermark, d.watermark),
    },
  };
}
const readCustom = (x: unknown): CustomPlace | null => { const p = readPlace(x); return p && { ...p, kind: 'custom', id: (isObj(x) && str(x.id, 40)) || uid() }; };
const list = <T,>(x: unknown, read: (v: unknown) => T | null): T[] => (Array.isArray(x) ? x.flatMap((v) => read(v) ?? []) : []);

// ---- files
export interface Bundle { trips: Trip[]; places: CustomPlace[] }
export const toFile = (b: Bundle) => JSON.stringify({ app: 'travel-animator', version: 1, ...b }, null, 2);
export function fromFile(text: string): Bundle {
  let x: unknown;
  try { x = JSON.parse(text); } catch { throw new Error('This file is not a trip file: it is not valid JSON.'); }
  if (!isObj(x) || x.app !== 'travel-animator') throw new Error('This file was not saved by Travel Animator.');
  const b = { trips: list(x.trips, readTrip), places: list(x.places, readCustom) };
  if (!b.trips.length && !b.places.length) throw new Error('This file has no trips in it.');
  return b;
}
export function download(data: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
export const fileName = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'trip';

/** Adds uploaded trips next to the existing ones; nothing already here is overwritten. */
export function merge(have: Bundle, add: Bundle): { bundle: Bundle; open: string | null } {
  const ids = new Set(have.trips.map((t) => t.id));
  const trips = add.trips.map((t) => (ids.has(t.id) ? { ...t, id: uid(), name: `${t.name} (uploaded)` } : t));
  const key = (p: Place) => `${p.name}|${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`, known = new Set(have.places.map(key));
  return { bundle: { trips: [...trips, ...have.trips], places: [...have.places, ...add.places.filter((p) => !known.has(key(p))).map((p) => ({ ...p, id: uid() }))] }, open: trips[0]?.id ?? null };
}

const load = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };

export function useLibrary() {
  const [trips, setTrips] = useState<Trip[]>(() => { const t = list(load(TRIPS), readTrip); return t.length ? t : [sampleTrip()]; });
  const [places, setPlaces] = useState<CustomPlace[]>(() => list(load(PLACES), readCustom));
  const [id, setId] = useState<string>(() => String(load(CURRENT) ?? ''));
  const [saveError, setSaveError] = useState<string | null>(null);
  const trip = trips.find((t) => t.id === id) ?? trips[0];

  const latest = useRef({ trips, places, id });
  latest.current = { trips, places, id: trip.id };
  const save = useCallback(() => {
    try {
      const s = latest.current;
      localStorage.setItem(TRIPS, JSON.stringify(s.trips));
      localStorage.setItem(PLACES, JSON.stringify(s.places));
      localStorage.setItem(CURRENT, JSON.stringify(s.id));
      setSaveError(null);
    } catch { setSaveError('Your browser is not letting this page save. Download the trip to keep it.'); }
  }, []);
  useEffect(() => { const h = setTimeout(save, 250); return () => clearTimeout(h); }, [trips, places, trip.id, save]);
  useEffect(() => { addEventListener('pagehide', save); return () => removeEventListener('pagehide', save); }, [save]);

  const update = useCallback((change: (t: Trip) => Partial<Trip>) =>
    setTrips((all) => all.map((t) => (t.id === latest.current.id ? { ...t, ...change(t), updated: Date.now() } : t))), []);
  return { trips, setTrips, trip, open: setId, update, places, setPlaces, saveError };
}
