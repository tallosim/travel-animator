/**
 * Country areas of OpenStreetMap, clipped to the coast, from Overture Maps (divisions theme).
 * They share their coastline with the water shapes, so borders and map line up.
 * Only the rows about countries are read out of the large files. Stored in borders/ of the cache.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { CACHE, plan } from './config.mjs';

const OUT = `${CACHE}borders/`, LIST = `${OUT}complete.json`;
const have = existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : null;
plan('country areas', have?.length ?? 1, have ? 0 : 1, 1500);
if (have) { console.log(`already there (${have.length} countries)`); process.exit(0); }
const S3 = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/';
mkdirSync(OUT, { recursive: true });
const list = async (q) => (await (await fetch(`${S3}?list-type=2&${q}`)).text());
const release = [...(await list('prefix=release/&delimiter=/')).matchAll(/<Prefix>(release\/[\d.-]+\/)<\/Prefix>/g)].map((m) => m[1]).sort().at(-1);
const keys = [...(await list(`prefix=${release}theme=divisions/type=division_area/`)).matchAll(/<Key>([^<]+\.parquet)<\/Key>/g)].map((m) => m[1]);
console.log(release, keys.length, 'files');
const t0 = Date.now();
const jobs = [];
await Promise.all(keys.map(async (key) => {
  const file = await asyncBufferFromUrl({ url: S3 + key }), metadata = await parquetMetadataAsync(file);
  let at = 0;
  for (const g of metadata.row_groups) {
    const rows = Number(g.num_rows), stats = g.columns.find((c) => c.meta_data.path_in_schema.join('.') === 'subtype').meta_data.statistics;
    if (!stats || stats.min_value <= 'country') jobs.push({ file, metadata, rowStart: at, rowEnd: at + rows });
    at += rows;
  }
}));
console.log(jobs.length, 'row groups may hold countries');
const found = [];
let failed = 0;
const pool = (n, todo, f) => Promise.all(Array.from({ length: n }, async () => {
  for (let j; (j = todo.shift()); ) for (let attempt = 0; ; attempt++) {
    try { await f(j); break; } catch (err) {
      if (attempt === 4) { failed++; console.error('FAILED', err.message); break; }
      await sleep(1000 * 2 ** attempt);
    }
  }
}));
await pool(16, jobs, async (j) => {
  const rows = await parquetReadObjects({ ...j, columns: ['subtype', 'class', 'country'], compressors });
  rows.forEach((r, i) => { if ((r.subtype === 'country' || r.subtype === 'dependency') && r.class === 'land') found.push({ ...j, row: j.rowStart + i, cc: r.country }); });
});
console.log(found.length, 'country areas', Math.round((Date.now() - t0) / 1000), 's');
const byCountry = Map.groupBy(found, (f) => f.cc);
const todo = [...byCountry].filter(([cc]) => !existsSync(`${OUT}${cc}.json.gz`));
let saved = 0;
await pool(12, todo, async ([cc, areas]) => {
  const polys = (await Promise.all(areas.map(async (f) => {
    const [{ geometry: g }] = await parquetReadObjects({ file: f.file, metadata: f.metadata, columns: ['geometry'], rowStart: f.row, rowEnd: f.row + 1, useOffsetIndex: true, compressors });
    return g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  }))).flat();
  writeFileSync(`${OUT}${cc}.json.gz.part`, gzipSync(JSON.stringify(polys), { level: 3 }));
  renameSync(`${OUT}${cc}.json.gz.part`, `${OUT}${cc}.json.gz`);
  if (++saved % 40 === 0) console.log(saved, 'saved', Math.round((Date.now() - t0) / 1000), 's');
});
console.log(saved, 'countries saved in', Math.round((Date.now() - t0) / 1000), 's');
if (!failed) writeFileSync(LIST, JSON.stringify([...byCountry.keys()].sort()));
process.exitCode = failed ? 1 : 0;
