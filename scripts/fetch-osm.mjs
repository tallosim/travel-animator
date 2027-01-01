/**
 * Downloads the main road, rail and ferry network of OpenStreetMap for the configured
 * regions, as zoom-8 vector tiles from OpenFreeMap (weekly OSM builds, made for bulk use).
 * Only the needed lines are kept, in osm-tiles/ of the cache. Resumable.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { CACHE, PLAN, config, isoOf, outlines, plan } from './config.mjs';

const OUT = `${CACHE}osm-tiles/`;
const Z = 8, N = 2 ** Z, PARALLEL = 8;
mkdirSync(OUT, { recursive: true });

const tx = (lon) => ((lon + 180) / 360) * N;
const ty = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
const shapes = outlines();
if (!shapes) { console.log('roads, rails, ferries: known once the country outlines (step "sources") are downloaded'); process.exit(PLAN ? 0 : 1); }

/** Every tile the region's land touches, found by walking outlines and filling between them. */
function tilesFor({ box: [w, s, e, n], countries }) {
  const out = new Set();
  const inBox = (x, y) => x >= Math.floor(tx(w)) && x <= tx(e) && y >= Math.floor(ty(n)) && y <= ty(s);
  for (const f of shapes) {
    if (!countries.has(isoOf(f.properties))) continue;
    for (const poly of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) {
      const ring = poly[0].map(([x, y]) => [tx(x), ty(Math.max(-84, Math.min(84, y)))]);
      ring.forEach(([x, y], i) => {
        const [px, py] = ring[Math.max(0, i - 1)], k = Math.ceil(Math.hypot(x - px, y - py) * 4) || 1;
        for (let j = 0; j <= k; j++) {
          const a = Math.floor(px + ((x - px) * j) / k), b = Math.floor(py + ((y - py) * j) / k);
          if (inBox(a, b)) out.add(`${a}_${b}`);
        }
      });
      const ys = ring.map((p) => p[1]);
      for (let row = Math.floor(Math.min(...ys)); row <= Math.max(...ys); row++) {
        const y = row + 0.5, xs = [];
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
          if (ring[i][1] > y !== ring[j][1] > y) xs.push(ring[i][0] + ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]));
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2)
          for (let c = Math.floor(xs[i]); c <= xs[i + 1]; c++) if (inBox(c, row)) out.add(`${c}_${row}`);
      }
    }
  }
  return [...out];
}

// Class index stored with each line; build-network.mjs relies on this order.
const CLASSES = { motorway: 0, trunk: 1, primary: 2, rail: 3, ferry: 4 };
function extract(buf, ferryOnly) {
  const layer = new VectorTile(new PbfReader(buf)).layers.transportation;
  const lines = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i), p = f.properties;
    if (!(p.class in CLASSES) || p.service || f.type !== 2) continue;
    if (ferryOnly && p.class !== 'ferry') continue;
    for (const line of f.loadGeometry()) lines.push([CLASSES[p.class], ...line.flatMap((q) => [q.x, q.y])]);
  }
  return lines;
}

const SEA = 4; // tiles out from the coast that are searched for ferry lines only
// <region>.index.json remembers which tiles the region needs now (want) and what was kept of each
// downloaded one (have): 0 = everything, 1 = ferry lines only.
const indexes = {};
const jobs = config.regions.flatMap((r) => {
  const land = tilesFor(r), all = new Map(land.map((t) => [t, false]));
  for (const t of land) {
    const [x, y] = t.split('_').map(Number);
    for (let i = -SEA; i <= SEA; i++) for (let j = -SEA; j <= SEA; j++) {
      const k = `${x + i}_${y + j}`;
      if (!all.has(k)) all.set(k, true);
    }
  }
  const want = Object.fromEntries([...all].map(([t, ferryOnly]) => [t, ferryOnly ? 1 : 0])), file = `${OUT}${r.id}.index.json`;
  const have = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).have : { ...want };
  indexes[r.id] = { file, want, have };
  return [...all].map(([t, ferryOnly]) => ({ t, ferryOnly, region: r.id, file: `${OUT}${r.id}_${t}.json.gz` }));
});
const todo = jobs.filter((j) => !existsSync(j.file) || (!j.ferryOnly && indexes[j.region].have[j.t] === 1));
plan('roads, rails, ferries', jobs.length, todo.length, todo.length * 0.064);
const { tiles: [template] } = await (await fetch('https://tiles.openfreemap.org/planet')).json();
console.log(`${jobs.length} tiles, ${todo.length} to download from ${template}`);
let bytes = 0, failed = 0, done = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let job; (job = todo.shift()); ) {
    const [x, y] = job.t.split('_');
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(template.replace('{z}', Z).replace('{x}', x).replace('{y}', y), {
          headers: { 'User-Agent': 'travel-animator-setup/1.0' }, signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        const buf = res.status === 404 ? new Uint8Array() : new Uint8Array(await res.arrayBuffer());
        bytes += buf.length;
        writeFileSync(job.file, gzipSync(JSON.stringify(buf.length ? extract(buf, job.ferryOnly) : [])));
        indexes[job.region].have[job.t] = job.ferryOnly ? 1 : 0;
        break;
      } catch (err) {
        if (attempt === 4) { failed++; console.error(`FAILED ${job.t}: ${err.message}`); break; }
        await sleep(1000 * 2 ** attempt);
      }
    }
    if (++done % 500 === 0) console.log(`${done} tiles, ${(bytes / 1e6) | 0} MB`);
  }
}));
for (const { file, want, have } of Object.values(indexes)) writeFileSync(file, JSON.stringify({ want, have }));
console.log(`${done} tiles, ${(bytes / 1e6) | 0} MB, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
