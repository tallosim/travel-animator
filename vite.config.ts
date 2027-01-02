import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain JavaScript, shared with the data scripts
import { OUTPUT, ROOT } from './scripts/config.mjs';

/**
 * Writes the licence texts of everything that ships with the app to one file, which the footer links to.
 * Vite's own `build.license` leaves out the font, which is only CSS, and the flags, which are copied by build-places.mjs.
 */
const licenses = (): Plugin => ({
  name: 'licenses',
  apply: 'build',
  generateBundle() {
    const folders = new Set([`${ROOT}node_modules/flag-icons`]);
    for (const id of this.getModuleIds()) {
      const folder = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1];
      if (folder) folders.add(folder);
    }
    const parts = [...folders].map((folder) => {
      const { name, version, license, repository } = JSON.parse(readFileSync(`${folder}/package.json`, 'utf8'));
      const file = readdirSync(folder).find((f) => /^(licen[sc]e|copying)/i.test(f));
      if (!file) this.warn(`${name} has no licence file, add its notice by hand`);
      const source = String(repository?.url ?? repository ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, '').replace(/^git:/, 'https:').replace(/\.git$/, '');
      return { name, text: `${name} ${version}\nLicence: ${license}\nSource: ${source}\n\n${file ? readFileSync(`${folder}/${file}`, 'utf8').trim() : ''}\n` };
    }).sort((a, b) => a.name.localeCompare(b.name));
    this.emitFile({
      type: 'asset', fileName: 'third-party-licenses.txt',
      source: ['This app includes the following software, font and flags.\n', ...parts.map((p) => p.text)].join(`\n${'='.repeat(80)}\n\n`),
    });
  },
});

// Relative base: the built folder works from any path on any static host.
export default defineConfig({
  base: './',
  publicDir: OUTPUT, // the data folder set in the config file, see scripts/config.mjs
  plugins: [react(), licenses()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
