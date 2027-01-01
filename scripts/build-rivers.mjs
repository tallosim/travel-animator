/**
 * osm-fine/ of the cache -> data/rivers/<col>_<row>.bin : river lines for boat trips, in squares of
 * 5.625 degrees. Lakes are not included: the app sees them in the map tiles (src/data/boat.ts).
 *
 * Each file is a varint stream: number of lines, then per line the number of points and their
 * longitude and latitude in 1e-4 degrees, as differences from the point before.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CACHE, OUTPUT, config } from './config.mjs';

const IN = `${CACHE}osm-fine/`, OUT = `${OUTPUT}data/rivers/`, RIVER = 6, SQUARE = 180 / 32, N = 2 ** 9 * 4096, TOL = 6; // tile units, about 70 m
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

function simplify(p) {
  const keep = new Uint8Array(p.length), stack = [[0, p.length - 1]];
  keep[0] = keep[p.length - 1] = 1;
  while (stack.length) {
    const [i, j] = stack.pop(), [ax, ay] = p[i], dx = p[j][0] - ax, dy = p[j][1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = TOL * TOL;
    for (let m = i + 1; m < j; m++) {
      const t = len ? Math.max(0, Math.min(1, ((p[m][0] - ax) * dx + (p[m][1] - ay) * dy) / len)) : 0, d = (p[m][0] - ax - t * dx) ** 2 + (p[m][1] - ay - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => keep[i]);
}

const squares = new Map();
let lines = 0;
for (const { id, network } of config.regions) if (network.rivers) for (const t of Object.keys(JSON.parse(readFileSync(`${IN}${id}.index.json`, 'utf8')).want)) {
  const [x, y] = t.split('_').map(Number);
  for (const l of JSON.parse(gunzipSync(readFileSync(`${IN}${id}_${t}.json.gz`)))) {
    if (l[0] !== RIVER) continue;
    const pts = [];
    for (let i = 1; i < l.length; i += 2) pts.push([x * 4096 + l[i], y * 4096 + l[i + 1]]);
    const ll = simplify(pts).map(([X, Y]) => [Math.round(((X / N) * 360 - 180) * 1e4), Math.round(((Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / N))) * 180) / Math.PI) * 1e4)]);
    const key = `${Math.floor((ll[0][0] / 1e4 + 180) / SQUARE)}_${Math.floor((90 - ll[0][1] / 1e4) / SQUARE)}`, list = squares.get(key);
    if (list) list.push(ll); else squares.set(key, [ll]);
    lines++;
  }
}
let bytes = 0;
for (const [key, list] of squares) {
  const out = [], u = (v) => { while (v > 127) { out.push((v & 127) | 128); v = Math.floor(v / 128); } out.push(v); }, z = (v) => u(v < 0 ? -v * 2 - 1 : v * 2);
  u(list.length);
  let px = 0, py = 0;
  for (const l of list) { u(l.length); for (const [a, b] of l) { z(a - px); z(b - py); px = a; py = b; } }
  writeFileSync(`${OUT}${key}.bin`, Uint8Array.from(out));
  bytes += out.length;
}
writeFileSync(`${OUT}index.json`, JSON.stringify([...squares.keys()].sort()));
console.log(`${lines.toLocaleString('en')} river lines in ${squares.size} squares, ${(bytes / 1e6).toFixed(1)} MB`);
