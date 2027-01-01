/**
 * Reads the config file, checks it, and offers it to the data scripts and to Vite. Without a choice
 * that is configs/default.json.
 * Another file can be chosen with --config (scripts/data.mjs) or DATA_CONFIG, also from a .env file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
if (!process.env.DATA_CONFIG && existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
export const CONFIG_FILE = resolve(ROOT, process.env.DATA_CONFIG || 'configs/default.json');

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ROADS = ['motorway', 'trunk', 'primary', 'secondary'];
const problems = [];
const need = (ok, text) => { if (!ok) problems.push(text); return ok; };
const oneOf = (v, list, where) => need(list.includes(v), `${where} must be one of ${list.join(', ')}, not ${JSON.stringify(v)}`);
const isBox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[0] < b[2] && b[1] < b[3] && b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90;
const known = (o, keys, where) => { for (const k of Object.keys(o ?? {})) need(keys.includes(k), `${where} has an unknown setting "${k}" (known: ${keys.join(', ')})`); };

let raw;
try { raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch (err) { stop([err.code === 'ENOENT' ? 'the file does not exist' : err.message]); }
function stop(list) { console.error(`Problem in ${CONFIG_FILE}:\n${list.map((p) => `  - ${p}`).join('\n')}`); process.exit(2); }

// Settings of the older layout, which had one network and one list of settlements for all regions.
for (const [old, now] of Object.entries({ countryGroups: 'list the countries in each region', network: 'set it in each region, as regions[].network' }))
  need(!(old in raw), `"${old}" is no longer used: ${now}`);
for (const [old, now] of Object.entries({ everySettlement: 'regions[].everySettlement', limits: 'regions[].limits' }))
  need(!(old in (raw.places ?? {})), `"places.${old}" has moved into the regions: use ${now}`);
if (problems.length) stop(problems);

known(raw, ['paths', 'regions', 'imagery', 'places'], 'the file');
/** A list of country codes, which must all be among `of` if that is given. */
function countries(list, where, of) {
  if (!need(Array.isArray(list), `${where} must be a list of country codes`)) return [];
  return [...new Set(list)].filter((c) => need(/^[A-Z]{2}$/.test(c), `${where}: ${JSON.stringify(c)} is not a two-letter country code`) && need(!of || of.includes(c), `${where}: ${c} is not one of the region's countries`));
}
/** true = all of the region's countries, false = none, a list = only these, { except: list } = all but these. */
function settlements(v, where, of) {
  if (typeof v === 'boolean') return v ? of : [];
  if (Array.isArray(v)) return countries(v, where, of);
  if (!need(typeof v === 'object' && v && Object.keys(v).join() === 'except', `${where} must be true, false, a list of countries or { "except": [countries] }`)) return [];
  const not = countries(v.except, `${where}.except`, of);
  return of.filter((c) => !not.includes(c));
}
function networkOf(v, where) {
  known(v, ['roads', 'rail', 'ferries', 'rivers'], where);
  const n = { roads: ROADS, rail: true, ferries: true, rivers: true, ...v };
  if (need(Array.isArray(n.roads), `${where}.roads must be a list`)) n.roads.forEach((c) => oneOf(c, ROADS, `${where}.roads`));
  for (const k of ['rail', 'ferries', 'rivers']) need(typeof n[k] === 'boolean', `${where}.${k} must be true or false`);
  return n;
}

const regions = (raw.regions ?? []).map((r, i) => {
  const where = `regions[${i}]`;
  known(r, ['id', 'name', 'box', 'imageryBox', 'countries', 'coarseBorders', 'network', 'everySettlement', 'limits'], where);
  need(/^[a-z][a-z0-9]*$/.test(r.id ?? ''), `${where}.id must be lower-case letters or digits`);
  need(typeof r.name === 'string' && r.name, `${where}.name is missing`);
  need(isBox(r.box), `${where}.box must be [west, south, east, north] in degrees`);
  if (r.imageryBox) need(isBox(r.imageryBox), `${where}.imageryBox must be [west, south, east, north] in degrees`);
  const all = countries(r.countries, `${where}.countries`), coarse = new Set(countries(r.coarseBorders ?? [], `${where}.coarseBorders`, all)), limits = r.limits ?? {};
  countries(Object.keys(limits), `${where}.limits`, all);
  for (const [cc, b] of Object.entries(limits)) need(isBox(b), `${where}.limits.${cc} must be [west, south, east, north] in degrees`);
  return {
    id: r.id, name: r.name, box: r.box, imageryBox: r.imageryBox ?? r.box, countries: new Set(all), exactBorders: all.filter((c) => !coarse.has(c)),
    network: networkOf(r.network, `${where}.network`), everySettlement: settlements(r.everySettlement ?? false, `${where}.everySettlement`, all), limits,
  };
});
need(new Set(regions.map((r) => r.id)).size === regions.length, 'two regions have the same id');

const imagery = { month: 'july', worldLevel: 4, sentinel: true, detailLevel: 7, ...raw.imagery };
known(raw.imagery, ['month', 'worldLevel', 'sentinel', 'detailLevel'], 'imagery');
oneOf(imagery.month, MONTHS, 'imagery.month');
if (oneOf(imagery.worldLevel, [3, 4], 'imagery.worldLevel')) need(imagery.worldLevel === 4 || !regions.length, 'imagery.worldLevel must be 4 when there are regions: their detail builds on that image');
oneOf(imagery.detailLevel, [5, 6, 7], 'imagery.detailLevel');
need(typeof imagery.sentinel === 'boolean', 'imagery.sentinel must be true or false');

const places = { worldMinPopulation: 5000, airports: true, nationalParks: true, ...raw.places };
known(raw.places, ['worldMinPopulation', 'airports', 'nationalParks'], 'places');
need(Number.isInteger(places.worldMinPopulation) && places.worldMinPopulation >= 500, 'places.worldMinPopulation must be a whole number from 500');
/** GeoNames has lists from these sizes; the closest one below is filtered (build-places.mjs). */
places.worldList = [15000, 5000, 1000, 500].find((n) => n <= places.worldMinPopulation);
for (const k of ['airports', 'nationalParks']) need(typeof places[k] === 'boolean', `places.${k} must be true or false`);
if (problems.length) stop(problems);

const dir = (p) => `${resolve(ROOT, p)}/`;
/** Countries with every settlement -> the box they are cut to, if any. A country in two regions counts once. */
const everySettlement = new Map();
for (const r of regions) for (const cc of r.everySettlement) if (!everySettlement.has(cc)) everySettlement.set(cc, r.limits[cc]);
export const config = { regions, settlements: everySettlement, imagery: { ...imagery, monthNumber: String(MONTHS.indexOf(imagery.month) + 1).padStart(2, '0') }, places };
export const CACHE = dir(raw.paths?.cache ?? '.data-cache');
export const OUTPUT = dir(raw.paths?.output ?? 'public');
/**
 * The sea shapes of OpenStreetMap: in full detail for regions. The world map alone shows at most 1 km
 * per pixel, for which the simplified file is enough (24 MB instead of 914).
 */
const sea = (name, mb, mercator) => ({ url: `https://osmdata.openstreetmap.de/download/${name}.zip`, zip: `${CACHE}ocean/${name}.zip`, mb, mercator });
export const SEA = regions.length ? sea('water-polygons-split-4326', 914, false) : sea('simplified-water-polygons-split-3857', 24, true);
/** With DATA_PLAN set, the download scripts only say what they would do. */
export const PLAN = !!process.env.DATA_PLAN;

/** ISO code of a country in the Natural Earth file, which has its own codes for a few. */
export const isoOf = (p) => ({ CYN: 'CY', KOS: 'XK' })[p.ADM0_A3] ?? p.ISO_A2_EH;
/** Natural Earth's country outlines, or null before they are downloaded. */
export function outlines() {
  const f = `${CACHE}ne/countries.geojson`;
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).features : null;
}
/** Boxes of the detailed imagery, rounded outwards to whole level-5 tiles. */
export const detailBoxes = regions.map(({ imageryBox: [w, s, e, n] }) => {
  const T = 180 / 32, down = (v, o) => Math.floor((v - o) / T + 1e-9) * T + o, up = (v, o) => Math.ceil((v - o) / T - 1e-9) * T + o;
  return [down(w, -180), down(s, -90), up(e, -180), up(n, -90)];
});
/** Ends a download script after saying what it has to do, when only planning. */
export function plan(name, total, missing, mb) {
  if (!PLAN) return;
  console.log(`${name}: ${missing ? `${missing.toLocaleString('en')} of ${total.toLocaleString('en')} to download${mb ? `, about ${mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`}` : ''}` : `complete (${total.toLocaleString('en')})`}`);
  process.exit(0);
}
