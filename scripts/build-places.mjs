/** GeoNames, OurAirports, Wikidata and Natural Earth -> public/data/{cities,airports,parks}.tsv, small/ and countries.json */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { CACHE, OUTPUT, ROOT, config } from './config.mjs';
import { fold } from '../src/data/fold.js';

const OUT = `${OUTPUT}data/`, { places, settlements: every } = config;
// Check first: what is there now stays usable when something still has to be downloaded.
const missing = [`cities${places.worldList}.zip`, ...[...every.keys()].map((cc) => `${cc}.zip`)].filter((f) => !existsSync(`${CACHE}geonames/${f}`));
if (missing.length) { console.error(`Not downloaded yet: ${missing.join(', ')}. Run "npm run data" to download and build.`); process.exit(1); }
mkdirSync(OUT, { recursive: true });
mkdirSync(`${OUTPUT}flags`, { recursive: true });

const unzip = (zip, file) =>
  execFileSync('unzip', ['-p', `${CACHE}geonames/${zip}`, file], { maxBuffer: 2 ** 30 }).toString('utf8');
const text = (f) => readFileSync(CACHE + f, 'utf8');

// ---- cities
const admin1 = new Map(text('geonames/admin1CodesASCII.txt').split('\n').map((l) => l.split('\t')).map((p) => [p[0], p[1]]));
const GONE = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH']); // historical, abandoned, destroyed
/** One row per settlement: [name, region, country, lat, lon, population, other names], by GeoNames id. */
function settlements(dump, keep = () => true) {
  const out = new Map();
  for (const line of dump.split('\n')) {
    const p = line.split('\t');
    if (p.length < 15 || p[6] !== 'P' || GONE.has(p[7]) || !keep(p)) continue;
    const pop = Number(p[14]) || 0, names = new Set([p[1].toLowerCase(), p[2].toLowerCase()]);
    const alts = p[1] !== p[2] ? [p[2]] : [];
    // Alternate Latin spellings (Wien, Vienna, Bécs) for the places people look up by another name.
    if (pop >= 50_000) for (const a of p[3].split(',')) {
      if (alts.length >= 14) break;
      if (a.length < 3 || a.length > 28 || names.has(a.toLowerCase()) || !/^[\p{Script=Latin}' .-]+$/u.test(a)) continue;
      names.add(a.toLowerCase());
      alts.push(a);
    }
    out.set(p[0], [p[1], admin1.get(`${p[8]}.${p[10]}`) ?? '', p[8], (+p[4]).toFixed(4), (+p[5]).toFixed(4), pop, alts.join('|')]);
  }
  return out;
}
// GeoNames' lists also hold smaller capitals and seats of regions (PPLC, PPLA); so does one filtered here.
const least = places.worldMinPopulation, big = least === places.worldList ? undefined : (p) => +p[14] >= least || p[7] === 'PPLC' || p[7] === 'PPLA';
const core = settlements(unzip(`cities${places.worldList}.zip`, `cities${places.worldList}.txt`), big);
const cities = [...core.values()].sort((a, b) => b[5] - a[5]);
writeFileSync(`${OUT}cities.tsv`, cities.map((c) => c.join('\t')).join('\n'));
console.log(`cities: ${cities.length}`);

// ---- every settlement of the configured countries, in small files by the first letters of each word
// of the name, so that the app only loads what is being typed
const SMALL = `${OUT}small/`, MAX = 350_000; // characters per file before it is split by one more letter
rmSync(SMALL, { recursive: true, force: true });
mkdirSync(SMALL, { recursive: true });
const grid = new Map(); // towns by half degree, to say which one a village is near
for (const c of cities) { const k = `${Math.floor(c[3] * 2)},${Math.floor(c[4] * 2)}`; grid.set(k, [...(grid.get(k) ?? []), c]); }
function nearestTown([, , cc, lat, lon]) {
  const y = Math.floor(lat * 2), x = Math.floor(lon * 2), kx = Math.cos((lat * Math.PI) / 180);
  let best = '', bd = Infinity;
  for (const r of [1, 3]) {
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const c of grid.get(`${y + i},${x + j}`) ?? []) {
      if (c[2] !== cc || c[5] < 3000) continue;
      // A well-known city a little farther away says more than the suburb next door.
      const d = (Math.hypot(c[3] - lat, (c[4] - lon) * kx) + 0.02) / c[5] ** 0.4;
      if (d < bd) { bd = d; best = c[0]; }
    }
    if (best) break;
  }
  return best;
}
const words = new Map(); // first two letters -> [folded name from that word on, row]
let small = 0;
const per = [];
for (const [cc, limit] of every) {
  const [w, s, e, n] = limit ?? [-181, -91, 181, 91]; // Russia, for example, only up to the Urals
  const rows = [...settlements(unzip(`${cc}.zip`, `${cc}.txt`), (p) => !core.has(p[0]) && +p[5] > w && +p[5] < e && +p[4] > s && +p[4] < n).values()];
  for (const r of rows) {
    const row = [...r, nearestTown(r)].join('\t');
    const starts = new Set([r[0], ...(r[6] ? r[6].split('|') : [])].flatMap((n) => { const f = fold(n).split(' '); return f.map((w, i) => (i === 0 || w.length > 3 ? f.slice(i).join(' ') : '')); }).filter(Boolean));
    for (const s of new Set([...starts].map((s) => s.padEnd(2, '_')))) { const k = s.slice(0, 2), l = words.get(k); if (l) l.push([s, row]); else words.set(k, [[s, row]]); }
  }
  small += rows.length;
  per.push(`${cc} ${rows.length}`);
}
const index = [];
function save(key, entries) {
  const unique = new Map(entries.map((e) => [e[1], e]));
  if ([...unique.keys()].reduce((n, r) => n + r.length + 1, 0) > MAX && key.length < 5) {
    const next = new Map();
    for (const e of entries) { const k = e[0].padEnd(key.length + 1, '_').slice(0, key.length + 1), l = next.get(k); if (l) l.push(e); else next.set(k, [e]); }
    for (const [k, l] of next) save(k, l);
    return;
  }
  // Letters outside a-z would make awkward file names.
  const file = [...key].map((c) => (/[a-z0-9_]/.test(c) ? c : c === ' ' ? '-' : c.codePointAt(0).toString(16))).join('');
  index.push([key, file]);
  writeFileSync(`${SMALL}${file}.tsv`, [...unique.keys()].join('\n'));
}
for (const [k, l] of words) save(k, l);
writeFileSync(`${SMALL}index.json`, JSON.stringify(Object.fromEntries(index)));
console.log(`small places: ${small} in ${index.length} files (${per.join(', ')})`);

// ---- airports
function parseCsv(src) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const head = rows.shift();
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const RANK = { large_airport: 0, medium_airport: 1, small_airport: 2, seaplane_base: 3, heliport: 3 };
const airports = !places.airports ? [] : parseCsv(text('airports/airports.csv'))
  .filter((a) => a.type in RANK && a.iata_code.length === 3 && (RANK[a.type] < 2 || a.scheduled_service === 'yes'))
  .map((a) => [a.iata_code, a.name.trim().replace(/\s+/g, ' '), a.municipality, a.iso_country, (+a.latitude_deg).toFixed(4), (+a.longitude_deg).toFixed(4), RANK[a.type]])
  .sort((a, b) => a[6] - b[6] || a[0].localeCompare(b[0]));
/**
 * Short names for the video: "Budapest Airport", "London Heathrow Airport". The town alone is
 * enough where it has one airport; otherwise the airport's own name is added, without honours.
 */
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const townOf = (a) => a[2].split(/[,/(]/)[0].trim();
const military = /air ?base|air force|naval|army|heliport|seaplane|airfield/i;
const inTown = new Map();
for (const a of airports) if (townOf(a) && !military.test(a[1])) { const k = `${a[3]}|${plain(townOf(a))}`; inTown.set(k, (inTown.get(k) ?? 0) + 1); }
// Names nobody would guess from the data.
const KNOWN = {
  CDG: 'Paris Charles de Gaulle', ORY: 'Paris Orly', JFK: 'New York JFK', EWR: 'New York Newark', AEP: 'Buenos Aires Aeroparque', SHA: 'Shanghai Hongqiao',
  FCO: 'Rome Fiumicino', BGY: 'Milan Bergamo', LIN: 'Milan Linate', DCA: 'Washington National', NRT: 'Tokyo Narita', BRC: 'Bariloche', FRA: 'Frankfurt', IGR: 'Iguazú',
};
const bigCities = new Map(); // folded first word of large cities -> their folded names, by country
for (const c of cities) if (c[5] >= 150_000) for (const n of [c[0], ...c[6].split('|')]) if (n.length > 3) { const k = `${c[2]}|${plain(n).split(/[ -]/)[0]}`; bigCities.set(k, [...(bigCities.get(k) ?? []), plain(n)]); }
/** Does the airport's own name start with a large city of its country? */
const namesCity = (own, cc) => (bigCities.get(`${cc}|${plain(own).split(/[ -]/)[0]}`) ?? []).some((n) => plain(own).replace(/-/g, ' ').startsWith(n.replace(/-/g, ' ')));
function short(a) {
  if (KNOWN[a[0]]) return `${KNOWN[a[0]]} Airport`;
  const town = townOf(a), hint = /\(([^)]+)\)/.exec(a[2])?.[1];
  const kind = /air ?base/i.test(a[1]) ? 'Air Base' : 'Airport';
  // "São Paulo/Guarulhos–Governor André Franco Montoro International Airport" -> "São Paulo Guarulhos"
  let own = a[1].replace(/\([^)]*\)/g, ' ').split(/\s[-–]\s|–|\s\/\s/)[0].replace(/\//g, ' ')
    .replace(/\b(international|intl|regional|municipal|domestic|metropolitan|airport|airpark|airfield|aerodrome|air ?base|de|del)\s*$/gi, '');
  own = own.replace(/\b(international|intl|regional|municipal|domestic|metropolitan|airport|airpark|airfield|aerodrome|air ?base)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const alone = inTown.get(`${a[3]}|${plain(town)}`) <= 1, starts = plain(own).startsWith(plain(town).split(' ')[0]);
  // The town is often a suburb (Zaventem for Brussels), so a city in the airport's own name wins.
  if (own && !starts && own.length <= 24 && namesCity(own, a[3])) return `${own} ${kind}`;
  if (town.length > 24) return town;
  if (!town) return `${own || a[0]} ${kind}`;
  if (own && starts && own.length <= 14 && !(alone && own.length > town.length)) return `${own} ${kind}`;
  if (alone) return `${town} ${kind}`;
  const rest = hint || (plain(own).startsWith(plain(town)) ? own.slice(town.length).replace(/^[\s-]+/, '') : own);
  const full = `${town} ${rest}`.trim();
  return full.length <= 24 ? `${full} ${kind}` : rest && rest.length <= 20 ? `${rest} ${kind}` : `${town} ${a[0]}`;
}
for (const a of airports) a.push(short(a));
writeFileSync(`${OUT}airports.tsv`, airports.map((a) => a.join('\t')).join('\n'));
console.log(`airports: ${airports.length}`);

// ---- national parks
const parkFile = `${CACHE}parks/parks.json`;
const parks = (places.nationalParks ? JSON.parse(readFileSync(parkFile, 'utf8')) : []).sort((a, b) => b.links - a.links).map((p) => {
  const others = [...new Set(p.labels)].filter((l) => l !== p.name && /^[\p{Script=Latin}'’ .,()/&-]+$/u.test(l)).slice(0, 8);
  return [p.name, p.cc, p.lat.toFixed(4), p.lon.toFixed(4), p.links, others.join('|')].map((v) => String(v).replace(/\s+/g, ' ')).join('\t');
});
writeFileSync(`${OUT}parks.tsv`, parks.join('\n'));
console.log(`national parks: ${parks.length}`);

// ---- countries: name + outline (Natural Earth 1:10m, simplified)
const TOL = 0.004; // degrees
function simplify(pts) {
  const keep = new Uint8Array(pts.length);
  let far = 0, best = -1;
  pts.forEach(([x, y], i) => { const d = (x - pts[0][0]) ** 2 + (y - pts[0][1]) ** 2; if (d > best) { best = d; far = i; } });
  keep[0] = keep[far] = keep[pts.length - 1] = 1;
  const stack = [[0, far], [far, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = pts[i], dx = pts[j][0] - ax, dy = pts[j][1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = TOL * TOL;
    for (let m = i + 1; m < j; m++) {
      const t = len ? Math.max(0, Math.min(1, ((pts[m][0] - ax) * dx + (pts[m][1] - ay) * dy) / len)) : 0;
      const d = (pts[m][0] - ax - t * dx) ** 2 + (pts[m][1] - ay - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}
/** Ring -> delta-coded integers, 1/1000 degree, without the closing point. */
function encode(ring) {
  const out = [];
  let px = 0, py = 0;
  for (const [lon, lat] of simplify(ring).slice(0, -1)) {
    const x = Math.round(lon * 1000), y = Math.round(lat * 1000);
    out.push(x - px, y - py);
    px = x; py = y;
  }
  return out;
}
const SHORT = {
  US: 'United States', GB: 'United Kingdom', KR: 'South Korea', KP: 'North Korea', CZ: 'Czechia', RU: 'Russia',
  CD: 'DR Congo', CG: 'Congo', BA: 'Bosnia & Herzegovina', MK: 'North Macedonia', AE: 'United Arab Emirates',
  NL: 'Netherlands', TR: 'Türkiye', VA: 'Vatican City', LA: 'Laos', SY: 'Syria', MO: 'Macao', PS: 'Palestine',
};
const names = new Map(text('geonames/countryInfo.txt').split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split('\t')).map((p) => [p[0], p[4]]));
const countries = {};
for (const [cc, name] of names) countries[cc] = { name: SHORT[cc] ?? name, polys: [] };
for (const f of JSON.parse(text('ne/countries.geojson')).features) {
  let cc = f.properties.ISO_A2_EH;
  if (f.properties.ADM0_A3 === 'KOS') cc = 'XK';
  if (!countries[cc]) continue;
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  countries[cc].polys.push(...polys.map((rings) => rings.map(encode).filter((r) => r.length >= 6)).filter((r) => r.length));
}
writeFileSync(`${OUT}countries.json`, JSON.stringify(countries));
let flags = 0;
for (const cc of Object.keys(countries)) {
  const src = `${ROOT}node_modules/flag-icons/flags/4x3/${cc.toLowerCase()}.svg`;
  if (existsSync(src)) { copyFileSync(src, `${OUTPUT}flags/${cc.toLowerCase()}.svg`); flags++; }
}
console.log(`countries: ${Object.keys(countries).length}, flags: ${flags}`);
