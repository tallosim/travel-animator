/**
 * Reads data.config.json, checks it, and offers it to the data scripts.
 * Another file can be chosen with --config (scripts/data.mjs) or DATA_CONFIG, also from a .env file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
if (!process.env.DATA_CONFIG && existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);
export const CONFIG_FILE = resolve(ROOT, process.env.DATA_CONFIG || 'data.config.json');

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

known(raw, ['paths', 'countryGroups', 'regions', 'imagery', 'network', 'places'], 'the file');
const groups = raw.countryGroups ?? {};
/** Country codes and group names -> a list of codes. */
function countries(list, where) {
  if (!need(Array.isArray(list), `${where} must be a list`)) return [];
  return [...new Set(list.flatMap((c) => groups[c] ?? (need(/^[A-Z]{2}$/.test(c), `${where}: "${c}" is neither a two-letter country code nor one of the countryGroups`) ? [c] : [])))];
}

const regions = (raw.regions ?? []).map((r, i) => {
  const where = `regions[${i}]`;
  known(r, ['id', 'name', 'countries', 'box', 'imageryBox', 'coarseBorders'], where);
  need(/^[a-z][a-z0-9]*$/.test(r.id ?? ''), `${where}.id must be lower-case letters or digits`);
  need(typeof r.name === 'string' && r.name, `${where}.name is missing`);
  need(isBox(r.box), `${where}.box must be [west, south, east, north] in degrees`);
  if (r.imageryBox) need(isBox(r.imageryBox), `${where}.imageryBox must be [west, south, east, north] in degrees`);
  const all = countries(r.countries, `${where}.countries`), coarse = new Set(countries(r.coarseBorders ?? [], `${where}.coarseBorders`));
  return { id: r.id, name: r.name, box: r.box, imageryBox: r.imageryBox ?? r.box, countries: new Set(all), exactBorders: all.filter((c) => !coarse.has(c)) };
});
need(new Set(regions.map((r) => r.id)).size === regions.length, 'two regions have the same id');

const imagery = { month: 'july', sentinel: true, detailLevel: 7, ...raw.imagery };
known(raw.imagery, ['month', 'sentinel', 'detailLevel'], 'imagery');
oneOf(imagery.month, MONTHS, 'imagery.month');
oneOf(imagery.detailLevel, [5, 6, 7], 'imagery.detailLevel');
need(typeof imagery.sentinel === 'boolean', 'imagery.sentinel must be true or false');

const network = { roads: ROADS, rail: true, ferries: true, ...raw.network };
known(raw.network, ['roads', 'rail', 'ferries'], 'network');
if (need(Array.isArray(network.roads), 'network.roads must be a list')) network.roads.forEach((c) => oneOf(c, ROADS, 'network.roads'));

const places = { worldMinPopulation: 5000, everySettlement: [], limits: {}, airports: true, nationalParks: true, ...raw.places };
known(raw.places, ['worldMinPopulation', 'everySettlement', 'limits', 'airports', 'nationalParks'], 'places');
oneOf(places.worldMinPopulation, [500, 1000, 5000, 15000], 'places.worldMinPopulation');
places.everySettlement = countries(places.everySettlement, 'places.everySettlement');
for (const [cc, b] of Object.entries(places.limits)) need(isBox(b), `places.limits.${cc} must be [west, south, east, north] in degrees`);
if (problems.length) stop(problems);

const dir = (p) => `${resolve(ROOT, p)}/`;
export const config = { regions, imagery: { ...imagery, monthNumber: String(MONTHS.indexOf(imagery.month) + 1).padStart(2, '0') }, network, places };
export const CACHE = dir(raw.paths?.cache ?? '.data-cache');
export const OUTPUT = dir(raw.paths?.output ?? 'public');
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
