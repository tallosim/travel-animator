/**
 * Water of OpenStreetMap, which shoreline.mjs turns into the coast of the map:
 *  - the sea in full detail, one large file from osmdata.openstreetmap.de (914 MB)
 *  - lakes and wide rivers from OpenFreeMap vector tiles: zoom 5 for the whole world, zoom 9 for
 *    the configured regions
 */
import { createWriteStream, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { CACHE, detailBoxes, plan } from './config.mjs';

const OUT = `${CACHE}inland/`, SEA = `${CACHE}ocean/water-polygons-split-4326.zip`;
mkdirSync(OUT, { recursive: true });
mkdirSync(`${CACHE}ocean`, { recursive: true });
const tx = (lon, n) => Math.floor(((lon + 180) / 360) * n);
const ty = (lat, n) => { const s = Math.sin((lat * Math.PI) / 180); return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n); };

const jobs = [];
for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) jobs.push([5, x, y]);
// The level-5 picture tiles that cover the detailed regions, rounded outwards.
for (const [w, s, e, n] of detailBoxes)
  for (let x = tx(w, 512); x <= tx(e, 512); x++) for (let y = ty(n, 512); y <= ty(s, 512); y++) jobs.push([9, x, y]);

const todo = [...new Map(jobs.map((j) => [j.join('_'), j])).values()].map((j) => ({ j, file: `${OUT}${j.join('_')}.json.gz` })).filter((t) => !existsSync(t.file));
plan('coastline (1 file) and lakes', jobs.length + 1, todo.length + (existsSync(SEA) ? 0 : 1), todo.length * 0.076 + (existsSync(SEA) ? 0 : 914));
const sea = (async () => {
  if (existsSync(SEA)) return;
  const res = await fetch('https://osmdata.openstreetmap.de/download/water-polygons-split-4326.zip', { headers: { 'User-Agent': 'travel-animator-setup/1.0' } });
  if (!res.ok) throw new Error(`sea: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${SEA}.part`));
  renameSync(`${SEA}.part`, SEA);
  console.log('sea done');
})();
function water(buf) {
  const layer = new VectorTile(new PbfReader(buf)).layers.water, out = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i), p = f.properties;
    if (f.type !== 3 || p.intermittent || p.brunnel || p.class === 'ocean' || p.class === 'swimming_pool') continue;
    for (const poly of classifyRings(f.loadGeometry())) out.push(poly.map((r) => r.flatMap((q) => [q.x, q.y])));
  }
  return out;
}

const { tiles: [template] } = await (await fetch('https://tiles.openfreemap.org/planet')).json();
console.log(`${jobs.length} tiles, ${todo.length} to download`);
let bytes = 0, failed = 0;
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let t; (t = todo.shift()); ) for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(template.replace('{z}', t.j[0]).replace('{x}', t.j[1]).replace('{y}', t.j[2]), { headers: { 'User-Agent': 'travel-animator-setup/1.0' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      const buf = res.status === 404 ? null : new Uint8Array(await res.arrayBuffer());
      bytes += buf?.length ?? 0;
      writeFileSync(t.file, gzipSync(JSON.stringify(buf?.length ? water(buf) : [])));
      break;
    } catch (err) {
      if (attempt === 4) { failed++; console.error(`FAILED ${t.j}: ${err.message}`); break; }
      await sleep(1000 * 2 ** attempt);
    }
  }
}));
console.log(`done, ${(bytes / 1e6) | 0} MB, ${failed} failed`);
await sea;
process.exitCode = failed ? 1 : 0;
