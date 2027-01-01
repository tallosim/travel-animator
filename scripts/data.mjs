/**
 * The one entry point for the map and place data. What gets loaded is set in a file of configs/.
 *
 *   node scripts/data.mjs            download what is missing, then build
 *   node scripts/data.mjs plan       show what the config asks for and what is missing
 *   node scripts/data.mjs fetch      only download
 *   node scripts/data.mjs build      only build, from what is downloaded
 *
 *   --config <file>     use this config file instead of DATA_CONFIG or configs/default.json
 *   --only <a,b>        only these steps, e.g. --only parks,places
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { config: { type: 'string' }, only: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
} catch (err) { console.error(err.message); process.exit(2); }
const { values, positionals: [command = 'all'] } = args;
if (values.config) process.env.DATA_CONFIG = resolve(values.config);
const { CONFIG_FILE, CACHE, OUTPUT, config } = await import('./config.mjs');
const { regions, settlements, places, imagery } = config;
const routes = regions.some(({ network: n }) => n.roads.length || n.rail || n.ferries || n.rivers);

// Each step runs once the steps it needs are done. `when` leaves out what the config does not ask for.
const STEPS = [
  { id: 'sources', stage: 'fetch', file: 'fetch-sources', what: 'NASA images, city and airport lists, country outlines', needs: [] },
  { id: 'parks', stage: 'fetch', file: 'fetch-parks', what: 'national parks', needs: [], when: places.nationalParks },
  { id: 'osm', stage: 'fetch', file: 'fetch-osm', what: 'roads, rails, ferry lines and rivers', needs: ['sources'], when: routes },
  { id: 'water', stage: 'fetch', file: 'fetch-water', what: 'coastline, lakes and rivers', needs: ['osm'] }, // same server as osm
  { id: 'sentinel', stage: 'fetch', file: 'fetch-sentinel', what: 'Sentinel-2 imagery', needs: ['sources'], when: imagery.sentinel && regions.length > 0 },
  { id: 'borders', stage: 'fetch', file: 'fetch-borders', what: 'country areas, worldwide', needs: [], when: regions.length > 0 },
  { id: 'boundaries', stage: 'fetch', file: 'fetch-boundaries', what: 'exact country areas', needs: [], when: regions.some((r) => r.exactBorders.length) },
  { id: 'places', stage: 'build', file: 'build-places', what: 'place search and flags', needs: [] },
  { id: 'network', stage: 'build', file: 'build-network', what: 'routing graphs', needs: [] },
  { id: 'rivers', stage: 'build', file: 'build-rivers', what: 'rivers for boat trips', needs: [] },
  { id: 'ocean', stage: 'build', file: 'split-ocean', what: 'sea shapes', needs: [] },
  { id: 'textures', stage: 'build', file: 'build-textures', what: 'world map', needs: ['ocean'] },
  { id: 'detail', stage: 'build', file: 'build-detail', what: 'detailed map', needs: ['textures'] },
  { id: 'outlines', stage: 'build', file: 'build-borders', what: 'country highlight', needs: ['detail'] },
].filter((s) => s.when !== false);

const stages = { all: ['fetch', 'build'], fetch: ['fetch'], build: ['build'], plan: ['fetch'] }[command];
const only = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
const unknown = only?.filter((o) => !STEPS.some((s) => s.id === o)) ?? [];
if (values.help || !stages || unknown.length) {
  if (!stages) console.error(`Unknown command "${command}".`);
  if (unknown.length) console.error(`Not a step of this config: ${unknown.join(', ')}.`);
  console.log('Usage: node scripts/data.mjs [all | plan | fetch | build] [--config file] [--only step,step]\nSteps:');
  for (const s of STEPS) console.log(`  ${s.id.padEnd(11)}${s.stage.padEnd(7)}${s.what}`);
  process.exit(values.help ? 0 : 2);
}

const count = (n) => `${n} ${n === 1 ? 'country' : 'countries'}`;
const describe = ({ name, countries, network: n, everySettlement: e }) => `  ${name}: ${count(countries.size)}; ${[...n.roads, n.rail && 'rail', n.ferries && 'ferries', n.rivers && 'rivers'].filter(Boolean).join(', ') || 'no routes'}; every settlement in ${e.length === countries.size ? 'all' : e.length ? `${e.length} of them` : 'none'}\n`;
console.log(`Config:   ${CONFIG_FILE}\nRegions:  ${regions.map((r) => r.name).join(', ') || 'none'}
${regions.map(describe).join('')}Map:      NASA ${imagery.month}, ${imagery.worldLevel < 4 ? 2 : 1} km per pixel${regions.length ? `, detail to ${{ 5: '500 m', 6: '250 m', 7: '125 m' }[imagery.detailLevel]} ${imagery.sentinel ? 'from Sentinel-2' : 'from NASA only'}` : ''}
Places:   over ${places.worldMinPopulation.toLocaleString('en')} people worldwide${settlements.size ? `; every settlement in ${count(settlements.size)}` : ''}${places.airports ? '; airports' : ''}${places.nationalParks ? '; national parks' : ''}
Cache:    ${CACHE}\nOutput:   ${OUTPUT}\n`);

/** Runs a script with its output prefixed by the step's name. */
const run = (step) => new Promise((ok, no) => {
  const t0 = Date.now();
  const p = spawn(process.execPath, [fileURLToPath(new URL(`${step.file}.mjs`, import.meta.url))], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(command === 'plan' && { DATA_PLAN: '1' }) } });
  for (const stream of [p.stdout, p.stderr]) createInterface({ input: stream }).on('line', (l) => { if (l.trim()) console.log(`${step.id.padEnd(11)}${l}`); });
  p.on('close', (code) => {
    if (code) return no(new Error(step.id));
    if (command !== 'plan') console.log(`${step.id.padEnd(11)}done in ${Math.round((Date.now() - t0) / 1000)} s`);
    ok();
  });
});

const failed = [];
for (const stage of stages) {
  const steps = STEPS.filter((s) => s.stage === stage && (!only || only.includes(s.id))), jobs = new Map();
  const start = (step) => {
    if (!jobs.has(step.id)) jobs.set(step.id, (async () => {
      const before = await Promise.all(steps.filter((s) => step.needs.includes(s.id)).map(start));
      if (before.includes(false)) { console.log(`${step.id.padEnd(11)}skipped, because an earlier step failed`); return false; }
      try { await run(step); return true; } catch { failed.push(step.id); return false; }
    })());
    return jobs.get(step.id);
  };
  await Promise.all(steps.map(start));
  if (failed.length) break; // do not build from incomplete downloads
}
if (failed.length) {
  console.error(`\nFailed: ${failed.join(', ')}. Run the same command again: finished downloads are kept.`);
  process.exit(1);
}
if (command !== 'plan') console.log(`\n${command === 'fetch' ? 'Everything is downloaded.' : 'The data is ready.'}`);
