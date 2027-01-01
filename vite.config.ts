import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain JavaScript, shared with the data scripts
import { OUTPUT } from './scripts/config.mjs';

// Relative base: the built folder works from any path on any static host.
export default defineConfig({
  base: './',
  publicDir: OUTPUT, // the data folder set in the config file, see scripts/config.mjs
  plugins: [react()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
