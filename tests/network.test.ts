import { describe, expect, it } from 'vitest';
import { FERRY_COSTS, Network, RAIL_COSTS, ROAD_COSTS } from '../src/data/network';
import { km, type LonLat } from '../src/engine/geo';
import { REGIONS, file } from './data';

const load = (f: string) => (REGIONS ? new Network(file(`data/${f}.bin`)) : null);
const length = (p: LonLat[]) => p.slice(1).reduce((s, q, i) => s + km(p[i], q), 0);
const C: Record<string, LonLat> = {
  budapest: [19.0402, 47.4979], vienna: [16.3738, 48.2082], munich: [11.5755, 48.1374], madrid: [-3.7038, 40.4168],
  copenhagen: [12.5655, 55.6759], aarhus: [10.2108, 56.1567], hamburg: [9.9937, 53.5511], stockholm: [18.0649, 59.3326],
  fonyod: [17.5575, 46.743], leon: [-5.5703, 42.6], schladming: [13.6872, 47.3929], london: [-0.1257, 51.5085], paris: [2.3488, 48.8534],
  dublin: [-6.2489, 53.3331], cagliari: [9.1191, 39.2305], oslo: [10.7461, 59.9127], rome: [12.4839, 41.8947],
  santiago: [-70.6483, -33.4569], mendoza: [-68.8272, -32.8908], baires: [-58.3772, -34.6132], bariloche: [-71.3082, -41.1456], temuco: [-72.5904, -38.7397],
  athens: [23.7162, 37.9795], istanbul: [28.9497, 41.0138], helsingor: [12.5921, 56.0361], helsingborg: [12.6944, 56.0467], tallinn: [24.7535, 59.437], helsinki: [24.9354, 60.1695],
};

// [from, to, approximate real distance in km]
const check = (net: Network | null, costs: typeof ROAD_COSTS, rows: [string, string, number][], slack: number, longestStep = 200) => {
  for (const [a, b, real] of rows) it(`${a} - ${b} is about ${real} km`, () => {
    const t0 = performance.now();
    const path = net!.route(C[a], C[b], costs, 60);
    expect(path).not.toBeNull();
    const len = length(path!);
    console.log(`${a}-${b}: ${len.toFixed(0)} km (real ${real}), ${path!.length} pts, ${(performance.now() - t0).toFixed(0)} ms`);
    expect(path![0]).toEqual(C[a]);
    expect(path!.at(-1)).toEqual(C[b]);
    expect(Math.abs(len - real) / real).toBeLessThan(slack);
    for (let i = 1; i < path!.length; i++) expect(km(path![i - 1], path![i])).toBeLessThan(longestStep);
  });
};

describe.skipIf(!REGIONS)('roads, Europe', () => check(load('eu-road'), ROAD_COSTS, [
  ['budapest', 'vienna', 243], ['budapest', 'fonyod', 150], ['leon', 'madrid', 340], ['budapest', 'schladming', 490], ['budapest', 'munich', 660],
  ['copenhagen', 'aarhus', 310], ['copenhagen', 'hamburg', 345], ['copenhagen', 'stockholm', 655], ['rome', 'athens', 1270], ['madrid', 'istanbul', 3560], ['oslo', 'rome', 2530],
], 0.16));
describe.skipIf(!REGIONS)('roads that need a ferry or tunnel', () => check(load('eu-road'), ROAD_COSTS, [
  ['london', 'paris', 460], ['dublin', 'london', 590], ['rome', 'cagliari', 530],
], 0.3, 400));
describe.skipIf(!REGIONS)('roads, Chile and Argentina', () => check(load('sa-road'), ROAD_COSTS, [
  ['santiago', 'mendoza', 365], ['santiago', 'temuco', 680], ['mendoza', 'baires', 1050], ['baires', 'bariloche', 1580],
], 0.16));
describe.skipIf(!REGIONS)('rail', () => check(load('eu-rail'), RAIL_COSTS, [
  ['budapest', 'vienna', 265], ['hamburg', 'munich', 780], ['paris', 'london', 490], ['copenhagen', 'stockholm', 620], ['madrid', 'paris', 1400],
], 0.2));
describe.skipIf(!REGIONS)('ferry lines', () => check(load('eu-road'), FERRY_COSTS, [
  ['helsingor', 'helsingborg', 7], ['tallinn', 'helsinki', 85],
], 0.6));
