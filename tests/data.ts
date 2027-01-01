import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error plain JavaScript, shared with the data scripts
import { OUTPUT } from '../scripts/config.mjs';

/** A file of the data folder that the config names. */
export const file = (path: string) => readFileSync(`${OUTPUT}${path.replace(/^\/+/, '')}`);
export const has = (path: string) => existsSync(`${OUTPUT}${path}`);
/** Real routes, villages and rivers are only there with the regions of configs/europe-south-america.json. */
export const REGIONS = ['eu-road', 'eu-rail', 'sa-road'].every((f) => has(`data/${f}.bin`));
if (!REGIONS) console.warn('The data has no regions: tests of real routes and villages are skipped.');
