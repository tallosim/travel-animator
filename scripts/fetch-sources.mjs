/** Downloads the NASA, GeoNames, OurAirports and Natural Earth files the config asks for. Resumable. */
import { createWriteStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CACHE, config, plan } from './config.mjs';

const { month, monthNumber, worldLevel } = config.imagery, { places, settlements } = config;
const NASA = `https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/${month}/world.topo.bathy.2004${monthNumber}.3x21600x`;
const GEO = 'https://download.geonames.org/export/dump/';
const files = { // file in the cache: [address, rough size in MB]
  [`nasa/${month}/global.jpg`]: [`${NASA}10800.jpg`, 27],
  ...Object.fromEntries((worldLevel < 4 ? [] : [...'ABCD']).flatMap((l) => [1, 2].map((n) => [`nasa/${month}/${l}${n}.jpg`, [`${NASA}21600.${l}${n}.jpg`, 52]]))),
  ...Object.fromEntries([`cities${places.worldList}.zip`, 'admin1CodesASCII.txt', 'countryInfo.txt', ...[...settlements.keys()].map((c) => `${c}.zip`)].map((f) => [`geonames/${f}`, [GEO + f, 2]])),
  ...(places.airports && { 'airports/airports.csv': ['https://davidmegginson.github.io/ourairports-data/airports.csv', 13] }),
  'ne/countries.geojson': ['https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson', 13],
};
const todo = Object.entries(files).filter(([f]) => !existsSync(CACHE + f));
plan('files', Object.keys(files).length, todo.length, todo.reduce((n, [, [, mb]]) => n + mb, 0));
console.log(`${Object.keys(files).length} files, ${todo.length} to download`);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job; (job = todo.shift()); ) {
    const [file, [url]] = job, path = CACHE + file;
    const res = await fetch(url, { headers: { 'User-Agent': 'travel-animator-setup/1.0' } });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    mkdirSync(dirname(path), { recursive: true });
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${path}.part`));
    renameSync(`${path}.part`, path);
    console.log(file);
  }
}));
