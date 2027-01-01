/**
 * Uploads the built data to the GitHub release "map-data" and starts a deploy. The deploy workflow
 * puts the newest archive of that release next to the frontend it builds.
 * Needs the GitHub CLI, signed in (`gh auth login`).
 *
 *   --pack <file>   only write the archive to this file, without uploading
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_FILE, OUTPUT, ROOT } from './config.mjs';

const TAG = 'map-data', FOLDERS = ['data', 'earth', 'flags'];
/** GitHub Pages publishes sites up to 1 GB. This leaves some room for the frontend. */
const MAX_MB = 950;
const NOTES = `The built map and place data of the website, uploaded by \`npm run data:upload\`. The deploy workflow uses the newest file.

Contains data from OpenStreetMap contributors (ODbL), Copernicus Sentinel data 2021 through ESA WorldCover (CC BY 4.0), GeoNames (CC BY 4.0), NASA, OurAirports, Wikidata, Natural Earth and flag-icons (MIT). See "Map data" in the README.`;

const { values } = parseArgs({ options: { pack: { type: 'string' } } });
const stop = (text) => { console.error(text); process.exit(1); };
const gh = (...args) => execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

// One file of each build step that every config has: without them the data is not complete.
const missing = ['data/cities.tsv', 'data/countries.json', 'data/coverage.json', 'data/rivers', 'data/borders', 'earth/tiles.json', 'flags'].filter((f) => !existsSync(OUTPUT + f));
if (missing.length) stop(`Not in ${OUTPUT}: ${missing.join(', ')}. Run "npm run data" first.`);
const mb = FOLDERS.flatMap((d) => readdirSync(OUTPUT + d, { recursive: true, withFileTypes: true })).reduce((sum, f) => sum + (f.isFile() ? statSync(join(f.parentPath, f.name)).size : 0), 0) / 1e6;
if (mb > MAX_MB) stop(`The data is ${Math.round(mb)} MB, too much for GitHub Pages (1 GB with the app). A lower imagery.detailLevel makes it much smaller.`);

const pack = (file) => {
  console.log(`Packing ${Math.round(mb)} MB from ${OUTPUT}`);
  // macOS would otherwise add its own "._" files.
  execFileSync('tar', ['--exclude', '.DS_Store', '-czf', file, '-C', OUTPUT, ...FOLDERS], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } });
};
if (values.pack) { pack(resolve(values.pack)); process.exit(0); }

try { gh('--version'); } catch { stop('This needs the GitHub CLI: https://cli.github.com'); }
const dir = mkdtempSync(join(tmpdir(), 'map-data-'));
try {
  const config = basename(CONFIG_FILE, '.json').replace(/[^\w-]+/g, '-');
  const name = `${config}-${new Date().toISOString().replace(/\.\d+|[-:]/g, '')}.tar.gz`, file = join(dir, name);
  const releases = JSON.parse(gh('release', 'list', '--limit', '100', '--json', 'tagName')); // also fails early when not signed in
  pack(file);
  if (!releases.some((r) => r.tagName === TAG)) gh('release', 'create', TAG, '--title', 'Map data', '--notes', NOTES, '--prerelease', '--latest=false');
  console.log(`Uploading ${name} (${Math.round(statSync(file).size / 1e6)} MB)`);
  gh('release', 'upload', TAG, file);

  // Only now remove the older ones, so there is always a complete file to deploy.
  const old = JSON.parse(gh('release', 'view', TAG, '--json', 'assets')).assets.filter((a) => a.name !== name);
  for (const a of old) gh('release', 'delete-asset', TAG, a.name, '--yes');
  gh('workflow', 'run', 'deploy.yml');
  console.log('Uploaded. The deploy has started: gh run list --workflow deploy.yml');
} catch (err) {
  if (err.status === undefined) throw err;
  process.exitCode = 1; // gh or tar has already said why
} finally {
  rmSync(dir, { recursive: true, force: true });
}
