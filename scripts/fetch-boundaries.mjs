/**
 * Exact country areas (including territorial waters) for the configured regions, from
 * OpenStreetMap through Nominatim. One small request per country, one per second as its usage
 * policy asks. The rest of the world uses the coarser shapes of fetch-borders.mjs.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { CACHE, config, plan } from './config.mjs';

const OUT = `${CACHE}boundaries/`;
mkdirSync(OUT, { recursive: true });
const codes = [...new Set(config.regions.flatMap((r) => r.exactBorders))], todo = codes.filter((c) => !existsSync(`${OUT}${c}.json.gz`));
plan('exact country areas', codes.length, todo.length, todo.length * 0.1);
let failed = 0;
for (const cc of todo) {
  const t0 = Date.now(), name = new Intl.DisplayNames(['en'], { type: 'region' }).of(cc);
  const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ country: name, countrycodes: cc.toLowerCase(), featureType: 'country', format: 'json', limit: '1', polygon_geojson: '1', polygon_threshold: '0.0004' })}`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'travel-animator-setup/1.0' }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const g = (await res.json())[0]?.geojson;
    if (!/Polygon$/.test(g?.type ?? '')) throw new Error('no area found');
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    writeFileSync(`${OUT}${cc}.json.gz`, gzipSync(JSON.stringify(polys)));
  } catch (err) { failed++; console.error(`${cc} ${name}: ${err.message}`); }
  await sleep(Math.max(0, 1100 - (Date.now() - t0)));
}
console.log(failed ? `${failed} countries not found, their coarser shape is used` : 'all countries saved');
