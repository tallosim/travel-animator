/**
 * osm-tiles/ of the cache -> data/<region>-{road,rail}.bin : compact routing graphs.
 *
 * The tiles keep the lines but not the topology (no ramps, lines cut at tile edges), so it
 * is rebuilt here: crossings become junctions, loose ends are snapped to the line they meet,
 * and points within ~100 m are merged, which also fuses the two carriageways of a motorway.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { CACHE, OUTPUT, config } from './config.mjs';

const IN = `${CACHE}osm-tiles/`, FINE = `${CACHE}osm-fine/`, OUT = `${OUTPUT}data/`;
const EXT = 4096, WORLD = 256 * EXT; // one unit is ~25 m at 50 degrees north
const MERGE = 5, SNAP = 12, SIMPLIFY = 3;
const FERRY = 4, SECONDARY = 5;
/** The faster of two classes; class numbers are in no particular order. */
const RANK = [0, 1, 2, 3, 9, 4], better = (a, b) => (RANK[a] <= RANK[b] ? a : b);
mkdirSync(OUT, { recursive: true });

const lonOf = (x) => (x / WORLD) * 360 - 180;
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI;
const kmPerUnit = (y) => (40075 / WORLD) * Math.cos((latOf(y) * Math.PI) / 180);

/** Clip a polyline to the tile square, so neighbouring tiles meet instead of overlapping. */
function clip(pts) {
  const parts = [];
  let cur = [];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, ax], [dx, EXT - ax], [-dy, ay], [dy, EXT - ay]]) {
      if (p === 0) { if (q < 0) ok = false; } else { const r = q / p; if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r); }
    }
    if (!ok || t0 > t1) { if (cur.length > 1) parts.push(cur); cur = []; continue; }
    if (!cur.length || t0 > 0) { if (cur.length > 1) parts.push(cur); cur = [[ax + t0 * dx, ay + t0 * dy]]; }
    cur.push([ax + t1 * dx, ay + t1 * dy]);
    if (t1 < 1) { parts.push(cur); cur = []; }
  }
  if (cur.length > 1) parts.push(cur);
  return parts;
}

class Graph {
  xs = []; ys = []; hash = new Map(); edges = new Map();
  near(x, y, r, skip) {
    const c = Math.ceil(r / MERGE), gx = Math.floor(x / MERGE), gy = Math.floor(y / MERGE);
    let best = -1, bd = r * r;
    for (let i = -c; i <= c; i++) for (let j = -c; j <= c; j++) {
      for (const n of this.hash.get((gx + i) * 4194304 + gy + j) ?? []) {
        const d = (this.xs[n] - x) ** 2 + (this.ys[n] - y) ** 2;
        if (d <= bd && !skip?.(n)) { bd = d; best = n; }
      }
    }
    return best;
  }
  node(x, y) {
    let n = this.near(x, y, MERGE);
    if (n < 0) {
      n = this.xs.length;
      this.xs.push(x); this.ys.push(y);
      const k = Math.floor(x / MERGE) * 4194304 + Math.floor(y / MERGE), at = this.hash.get(k);
      if (at) at.push(n); else this.hash.set(k, [n]);
    }
    return n;
  }
  edge(a, b, cls) {
    if (a === b) return;
    const k = Math.min(a, b) * 67108864 + Math.max(a, b), had = this.edges.get(k);
    this.edges.set(k, had === undefined ? cls : better(had, cls));
  }
  adjacency() {
    const adj = Array.from({ length: this.xs.length }, () => []);
    for (const [k, c] of this.edges) { const b = k % 67108864, a = (k - b) / 67108864; adj[a].push([b, c]); adj[b].push([a, c]); }
    return adj;
  }
}

function addTile(g, lines, ox, oy) {
  const segs = [], ends = [];
  lines.forEach((l, id) => {
    const pts = [];
    for (let i = 1; i < l.length; i += 2) pts.push([l[i], l[i + 1]]);
    for (const part of clip(pts)) {
      for (let i = 1; i < part.length; i++) segs.push({ a: part[i - 1], b: part[i], cls: l[0], id, cuts: [] });
      for (const p of [part[0], part.at(-1)]) ends.push({ p, id, cls: l[0] });
    }
  });
  const CELL = 64, cells = new Map();
  segs.forEach((s, n) => {
    const x0 = Math.floor((Math.min(s.a[0], s.b[0]) - SNAP) / CELL), x1 = Math.floor((Math.max(s.a[0], s.b[0]) + SNAP) / CELL);
    const y0 = Math.floor((Math.min(s.a[1], s.b[1]) - SNAP) / CELL), y1 = Math.floor((Math.max(s.a[1], s.b[1]) + SNAP) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x * 1000 + y, at = cells.get(k);
      if (at) at.push(n); else cells.set(k, [n]);
    }
  });
  for (const list of cells.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const s = segs[list[i]], t = segs[list[j]];
    if (s.cls === FERRY || t.cls === FERRY) continue;
    const rx = s.b[0] - s.a[0], ry = s.b[1] - s.a[1], qx = t.b[0] - t.a[0], qy = t.b[1] - t.a[1], den = rx * qy - ry * qx;
    if (Math.abs(den) < 1e-9) continue;
    const u = ((t.a[0] - s.a[0]) * qy - (t.a[1] - s.a[1]) * qx) / den, v = ((t.a[0] - s.a[0]) * ry - (t.a[1] - s.a[1]) * rx) / den;
    if (u > 0 && u < 1 && v > 0 && v < 1) { s.cuts.push(u); t.cuts.push(v); }
  }
  const links = [];
  for (const e of ends) {
    let best = null, bd = SNAP * SNAP;
    for (const n of cells.get(Math.floor(e.p[0] / CELL) * 1000 + Math.floor(e.p[1] / CELL)) ?? []) {
      const s = segs[n];
      if (s.id === e.id || s.cls === FERRY) continue;
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((e.p[0] - s.a[0]) * dx + (e.p[1] - s.a[1]) * dy) / len)) : 0;
      const d = (s.a[0] + t * dx - e.p[0]) ** 2 + (s.a[1] + t * dy - e.p[1]) ** 2;
      if (d < bd) { bd = d; best = { s, t }; }
    }
    if (best) { best.s.cuts.push(best.t); links.push([e.p, best.s, best.t, e.cls]); }
  }
  const at = (s, t) => g.node(ox + s.a[0] + t * (s.b[0] - s.a[0]), oy + s.a[1] + t * (s.b[1] - s.a[1]));
  for (const s of segs) {
    let prev = at(s, 0);
    for (const t of [...s.cuts.sort((a, b) => a - b), 1]) { const n = at(s, t); g.edge(prev, n, s.cls); prev = n; }
  }
  for (const [p, s, t, cls] of links) g.edge(g.node(ox + p[0], oy + p[1]), at(s, t), cls);
}

/** Join loose ends to whatever is close: small gaps in a line, and ferry piers to roads. */
function bridge(g) {
  const adj = g.adjacency();
  let n = 0;
  adj.forEach((nb, i) => {
    const ferry = nb.length > 0 && nb.every(([, c]) => c === FERRY);
    if (nb.length !== 1 && !ferry) return;
    const near = new Set([i]);
    for (let d = 0, front = [i]; d < 6; d++) { front = front.flatMap((a) => adj[a].map(([b]) => b)).filter((b) => !near.has(b)); front.forEach((b) => near.add(b)); }
    if (ferry && nb.length > 1) return;
    const km = kmPerUnit(g.ys[i]);
    const t = g.near(g.xs[i], g.ys[i], (ferry ? 6 : 0.9) / km, (c) => near.has(c) || (ferry && !adj[c].some(([, k]) => k !== FERRY)));
    if (t >= 0) { g.edge(i, t, ferry ? 2 : nb[0][1]); n++; }
  });
  return n;
}

function simplify(pts) {
  const keep = new Uint8Array(pts.length), stack = [[0, pts.length - 1]];
  keep[0] = keep[pts.length - 1] = 1;
  while (stack.length) {
    const [i, j] = stack.pop(), [ax, ay] = pts[i], dx = pts[j][0] - ax, dy = pts[j][1] - ay, len = dx * dx + dy * dy;
    let k = -1, max = SIMPLIFY ** 2;
    for (let m = i + 1; m < j; m++) {
      const t = len ? Math.max(0, Math.min(1, ((pts[m][0] - ax) * dx + (pts[m][1] - ay) * dy) / len)) : 0;
      const d = (pts[m][0] - ax - t * dx) ** 2 + (pts[m][1] - ay - t * dy) ** 2;
      if (d > max) { max = d; k = m; }
    }
    if (k > 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Chains of plain points become single edges; near-identical parallels are dropped. */
function contract(g) {
  let edges = [...g.edges].map(([k, cls]) => { const b = k % 67108864, a = (k - b) / 67108864; return { a, b, cls, via: [] }; });
  const P = (n) => [g.xs[n], g.ys[n]];
  const km = (e) => {
    const p = [P(e.a), ...e.via.map(P), P(e.b)];
    let s = 0;
    for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) * kmPerUnit(p[i][1]);
    return s;
  };
  for (let pass = 0; pass < 4; pass++) {
    const at = new Map(), add = (n, e) => { const l = at.get(n); if (l) l.push(e); else at.set(n, [e]); };
    for (const e of edges) { add(e.a, e); add(e.b, e); }
    const through = (n) => { const l = at.get(n); return l.length === 2 && l[0] !== l[1] && l[0].cls === l[1].cls; };
    const used = new Set(), out = [];
    const walk = (start, e) => {
      const via = [];
      let n = start;
      for (;;) {
        used.add(e);
        const fwd = e.a === n, next = fwd ? e.b : e.a;
        via.push(...(fwd ? e.via : [...e.via].reverse()));
        if (next === start || !through(next)) { out.push({ a: start, b: next, cls: e.cls, via }); return; }
        via.push(next);
        n = next;
        e = at.get(n).find((o) => o !== e);
      }
    };
    for (const [n, l] of at) if (!through(n)) for (const e of l) if (!used.has(e)) walk(n, e);
    for (const e of edges) if (!used.has(e)) walk(e.a, e);
    const best = new Map(), kept = [];
    const deg = new Map();
    for (const e of out) { deg.set(e.a, (deg.get(e.a) ?? 0) + 1); deg.set(e.b, (deg.get(e.b) ?? 0) + 1); }
    for (const e of out) {
      e.km = km(e);
      if (e.a === e.b) continue;
      // Short stubs are leftovers of ramps and sidings.
      if (e.km < 1.2 && e.cls !== FERRY && (deg.get(e.a) === 1 || deg.get(e.b) === 1)) continue;
      const k = `${Math.min(e.a, e.b)}_${Math.max(e.a, e.b)}`, had = best.get(k);
      if (!had) { best.set(k, e); continue; }
      const [lo, hi] = had.km <= e.km ? [had, e] : [e, had];
      if (hi.km < lo.km * 1.4 + 1) best.set(k, { ...lo, cls: better(lo.cls, hi.cls) });
      else { kept.push(hi); best.set(k, lo); }
    }
    edges = [...best.values(), ...kept];
  }
  // Drop islands of network too small to travel on.
  const root = new Map(), find = (n) => { let r = n; while ((root.get(r) ?? r) !== r) r = root.get(r); while (n !== r) { const x = root.get(n) ?? n; root.set(n, r); n = x; } return r; };
  for (const e of edges) root.set(find(e.a), find(e.b));
  const size = new Map();
  for (const e of edges) size.set(find(e.a), (size.get(find(e.a)) ?? 0) + e.km);
  const top = [...size.values()].sort((a, b) => b - a).slice(0, 5).map(Math.round);
  return { top, edges: edges.filter((e) => size.get(find(e.a)) >= 30).map((e) => ({ ...e, pts: simplify([P(e.a), ...e.via.map(P), P(e.b)]) })) };
}

/** Varint stream: nodes (delta lon/lat, 1e-4 deg), then edges (from, to, class, points). */
function encode(g, edges) {
  const ids = new Map(), bytes = [];
  const u = (v) => { while (v > 127) { bytes.push((v & 127) | 128); v = Math.floor(v / 128); } bytes.push(v); };
  const z = (v) => u(v < 0 ? -v * 2 - 1 : v * 2);
  const q = ([x, y]) => [Math.round(lonOf(x) * 1e4), Math.round(latOf(y) * 1e4)];
  for (const e of edges) for (const n of [e.a, e.b]) if (!ids.has(n)) ids.set(n, ids.size);
  u(ids.size); u(edges.length);
  let px = 0, py = 0;
  for (const n of ids.keys()) { const [x, y] = q([g.xs[n], g.ys[n]]); z(x - px); z(y - py); px = x; py = y; }
  let pa = 0;
  for (const e of edges) {
    const a = ids.get(e.a), b = ids.get(e.b);
    z(a - pa); z(b - a); u(e.cls); u(e.pts.length - 2);
    pa = a;
    let [x, y] = q(e.pts[0]);
    for (const p of e.pts.slice(1, -1)) { const [nx, ny] = q(p); z(nx - x); z(ny - y); x = nx; y = ny; }
  }
  return { buf: Uint8Array.from(bytes), nodes: ids.size };
}

const ROAD_CLASS = { 0: 'motorway', 1: 'trunk', 2: 'primary', [SECONDARY]: 'secondary' };
const wanted = ({ roads, rail, ferries }, c, ferryOnly) => (c === FERRY ? ferries : !ferryOnly && (c === 3 ? rail : roads.includes(ROAD_CLASS[c])));
const kinds = ({ roads, rail, ferries }) => [...(roads.length || ferries ? ['road'] : []), ...(rail ? ['rail'] : [])];
if (process.argv[2]) graph(...process.argv[2].split(':'));
else {
  const jobs = config.regions.flatMap(({ id, network }) => kinds(network).map((k) => [id, k])), keep = new Set(jobs.map(([id, k]) => `${id}-${k}.bin`));
  for (const f of readdirSync(OUT)) if (/-(road|rail)\.bin$/.test(f) && !keep.has(f)) rmSync(OUT + f);
  // The app reads from this file which regions have mapped routes.
  writeFileSync(`${OUT}coverage.json`, JSON.stringify({ regions: config.regions.map(({ id, name, box, network }) => ({ id, name, box, road: kinds(network).includes('road'), rail: kinds(network).includes('rail') })) }));
  await Promise.all(jobs.map((j) => new Promise((ok, no) => spawn(process.execPath, [fileURLToPath(import.meta.url), j.join(':')], { stdio: 'inherit' }).on('exit', (c) => (c ? no(new Error(`${j.join('-')} failed`)) : ok())))));
}

function read(file) { return JSON.parse(gunzipSync(readFileSync(file))); }
/** Secondary roads of a zoom-8 tile, from the four zoom-9 tiles that make it up. */
function secondary(region, x, y) {
  const out = [];
  for (const dx of [0, 1]) for (const dy of [0, 1]) {
    const file = `${FINE}${region}_${x * 2 + dx}_${y * 2 + dy}.json.gz`;
    if (!existsSync(file)) continue;
    for (const l of read(file)) if (l[0] === SECONDARY) out.push(l.map((v, i) => (i === 0 ? v : (v + (i % 2 ? dx : dy) * EXT) / 2)));
  }
  return out;
}

function graph(region, kind) {
  const t0 = Date.now(), g = new Graph(), { network } = config.regions.find((r) => r.id === region), { want } = JSON.parse(readFileSync(`${IN}${region}.index.json`, 'utf8'));
  for (const t of Object.keys(want).sort((a, b) => (`${region}_${a}.` < `${region}_${b}.` ? -1 : 1))) {
    const file = `${IN}${region}_${t}.json.gz`;
    if (!existsSync(file)) continue;
    const [x, y] = t.split('_').map(Number);
    const lines = read(file).filter((l) => (kind === 'rail') === (l[0] === 3) && wanted(network, l[0], want[t] === 1));
    if (kind === 'road' && network.roads.includes('secondary')) lines.push(...secondary(region, x, y));
    if (lines.length) addTile(g, lines, x * EXT, y * EXT);
  }
  const bridged = bridge(g);
  const { edges, top } = contract(g);
  const { buf, nodes } = encode(g, edges);
  writeFileSync(`${OUT}${region}-${kind}.bin`, buf);
  const sum = (c) => Math.round(edges.filter((e) => e.cls === c).reduce((s, e) => s + e.km, 0));
  console.log(`${region}-${kind}: raw ${g.xs.length} pts, ${bridged} gaps joined -> ${nodes} junctions, ${edges.length} edges, ${(buf.length / 1e6).toFixed(1)} MB (${(gzipSync(buf).length / 1e6).toFixed(1)} gz), km by class ${[0, 1, 2, 3, 4, 5].map(sum)}, largest parts ${top}, ${Date.now() - t0} ms`);
}
