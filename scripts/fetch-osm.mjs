/**
 * Downloads the main road, rail and ferry network of OpenStreetMap for the configured
 * regions, as vector tiles from OpenFreeMap (weekly OSM builds, made for bulk use).
 * Secondary roads and rivers only appear at zoom 9, but short pieces of other roads are missing
 * there, so those come from zoom 8. Only the needed lines are kept, in osm-tiles/ and osm-fine/ of
 * the cache.
 * Resumable.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { CACHE, PLAN, config, isoOf, outlines, plan } from './config.mjs';

const PARALLEL = 8;
// needs: which regions use a set. SEA: tiles out from the coast that are searched for ferry lines only.
const SETS = [
  { Z: 8, dir: `${CACHE}osm-tiles/`, classes: { motorway: 0, trunk: 1, primary: 2, rail: 3, ferry: 4 }, SEA: 4, mb: 0.064, needs: (n) => n.roads.length || n.rail || n.ferries },
  { Z: 9, dir: `${CACHE}osm-fine/`, classes: { secondary: 5, river: 6 }, SEA: 0, mb: 0.07, needs: (n) => n.roads.includes('secondary') || n.rivers },
]; // build-network.mjs and build-rivers.mjs rely on the class numbers
for (const s of SETS) mkdirSync(s.dir, { recursive: true });

const tx = (lon, N) => ((lon + 180) / 360) * N;
const ty = (lat, N) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N; };
const shapes = outlines();
if (!shapes) { console.log('roads, rails, ferries: known once the country outlines (step "sources") are downloaded'); process.exit(PLAN ? 0 : 1); }

/** Every tile the region's land touches, found by walking outlines and filling between them. */
function tilesFor({ box: [w, s, e, n], countries }, N) {
  const out = new Set();
  const inBox = (x, y) => x >= Math.floor(tx(w, N)) && x <= tx(e, N) && y >= Math.floor(ty(n, N)) && y <= ty(s, N);
  for (const f of shapes) {
    if (!countries.has(isoOf(f.properties))) continue;
    for (const poly of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) {
      const ring = poly[0].map(([x, y]) => [tx(x, N), ty(Math.max(-84, Math.min(84, y)), N)]);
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

function extract(buf, classes, ferryOnly) {
  const layers = new VectorTile(new PbfReader(buf)).layers, lines = [];
  for (const layer of [layers.transportation, layers.waterway]) for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i), p = f.properties;
    if (!(p.class in classes) || p.service || p.ramp || p.intermittent || f.type !== 2) continue;
    if (ferryOnly && p.class !== 'ferry') continue;
    for (const line of f.loadGeometry()) lines.push([classes[p.class], ...line.flatMap((q) => [q.x, q.y])]);
  }
  return lines;
}

// <region>.index.json remembers which tiles the region needs now (want) and what was kept of each
// downloaded one (have): 0 = everything, 1 = ferry lines only.
const indexes = {};
const jobs = SETS.flatMap(({ Z, dir, classes, SEA, mb, needs }) => config.regions.filter((r) => needs(r.network)).flatMap((r) => {
  const land = tilesFor(r, 2 ** Z), all = new Map(land.map((t) => [t, false]));
  for (const t of land) {
    const [x, y] = t.split('_').map(Number);
    for (let i = -SEA; i <= SEA; i++) for (let j = -SEA; j <= SEA; j++) {
      const k = `${x + i}_${y + j}`;
      if (!all.has(k)) all.set(k, true);
    }
  }
  const want = Object.fromEntries([...all].map(([t, ferryOnly]) => [t, ferryOnly ? 1 : 0])), file = `${dir}${r.id}.index.json`;
  const have = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).have : { ...want };
  const index = (indexes[file] = { file, want, have });
  return [...all].map(([t, ferryOnly]) => ({ t, Z, classes, mb, ferryOnly, index, file: `${dir}${r.id}_${t}.json.gz` }));
}));
const todo = jobs.filter((j) => !existsSync(j.file) || (!j.ferryOnly && j.index.have[j.t] === 1));
plan('roads, rails, ferries', jobs.length, todo.length, todo.reduce((n, j) => n + j.mb, 0));
const { tiles: [template] } = await (await fetch('https://tiles.openfreemap.org/planet')).json();
console.log(`${jobs.length} tiles, ${todo.length} to download from ${template}`);
let bytes = 0, failed = 0, done = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let job; (job = todo.shift()); ) {
    const [x, y] = job.t.split('_');
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(template.replace('{z}', job.Z).replace('{x}', x).replace('{y}', y), {
          headers: { 'User-Agent': 'travel-animator-setup/1.0' }, signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        const buf = res.status === 404 ? new Uint8Array() : new Uint8Array(await res.arrayBuffer());
        bytes += buf.length;
        writeFileSync(job.file, gzipSync(JSON.stringify(buf.length ? extract(buf, job.classes, job.ferryOnly) : [])));
        job.index.have[job.t] = job.ferryOnly ? 1 : 0;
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
