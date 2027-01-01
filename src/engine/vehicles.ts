import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Mode } from '../types';

/**
 * Small toy-like models. Nose towards +x, up +y, about one unit long, standing on y = 0.
 * `cars` are separate pieces placed one behind the other along the route (trains).
 */
export interface Vehicle { root: THREE.Group; cars: THREE.Object3D[]; spacing: number; size: number; animate?: (phase: number) => void }

const mats = new Map<string, THREE.MeshStandardMaterial>();
const mat = (color: string, rough = 0.5, metal = 0) => {
  const k = `${color}${rough}${metal}`;
  let m = mats.get(k);
  if (!m) mats.set(k, (m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, side: THREE.DoubleSide })));
  return m;
};
const GLASS = '#1d2733', WHITE = '#f4f6f8', DARK = '#23262b';

function box(p: THREE.Object3D, size: [number, number, number], at: [number, number, number], color: string, r = 0.02, rough = 0.5) {
  const m = new THREE.Mesh(new RoundedBoxGeometry(...size, 3, Math.min(r, ...size.map((s) => s / 2.01))), mat(color, rough));
  m.position.set(...at);
  p.add(m);
  return m;
}
function wheels(p: THREE.Object3D, xs: number[], r: number, half: number) {
  const g = new THREE.CylinderGeometry(r, r, 0.05, 20).rotateX(Math.PI / 2), hub = new THREE.CylinderGeometry(r * 0.5, r * 0.5, 0.056, 12).rotateX(Math.PI / 2);
  for (const x of xs) for (const z of [-half, half]) for (const [geo, c] of [[g, DARK], [hub, '#aeb4bb']] as const) {
    const m = new THREE.Mesh(geo, mat(c));
    m.position.set(x, r, z);
    p.add(m);
  }
}
/** Flat plate cut from an outline in the x-z plane (or x-y when `upright`). */
function plate(p: THREE.Object3D, outline: [number, number][], thick: number, color: string, y: number, upright = false) {
  const s = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.004, bevelSegments: 2 }).translate(0, 0, -thick / 2);
  if (!upright) g.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(g, mat(color, 0.45));
  m.position.y = y;
  p.add(m);
}
/** Loft: circular cross sections [x, radius, y] along the nose-tail axis. */
function loft(p: THREE.Object3D, rings: [number, number, number][], color: string, squash = 1) {
  const pos: number[] = [], index: number[] = [], N = 24;
  rings.forEach(([x, r, y], i) => {
    for (let j = 0; j <= N; j++) {
      const a = (j / N) * Math.PI * 2;
      pos.push(x, y + Math.sin(a) * r, Math.cos(a) * r * squash);
      if (i && j < N) { const q = i * (N + 1) + j, o = q - N - 1; index.push(o, q, o + 1, o + 1, q, q + 1); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  p.add(new THREE.Mesh(g, mat(color, 0.35)));
}

function plane(accent: string): THREE.Group {
  const g = new THREE.Group();
  loft(g, [[0.5, 0.001, -0.012], [0.49, 0.018, -0.01], [0.46, 0.036, -0.005], [0.41, 0.052, 0], [0.34, 0.058, 0], [-0.22, 0.058, 0], [-0.36, 0.042, 0.012], [-0.46, 0.02, 0.026], [-0.5, 0.006, 0.032]], WHITE);
  for (const s of [-1, 1]) {
    plate(g, [[0.13, s * 0.04], [-0.1, s * 0.5], [-0.17, s * 0.5], [-0.11, s * 0.04]], 0.012, '#e6eaee', -0.018);
    plate(g, [[-0.36, s * 0.02], [-0.46, s * 0.19], [-0.5, s * 0.19], [-0.46, s * 0.02]], 0.008, '#e6eaee', 0.028);
    const e = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.021, 0.13, 20).rotateZ(-Math.PI / 2), mat('#d5dae0', 0.3));
    e.position.set(0.06, -0.05, s * 0.17);
    const f = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.004, 20).rotateZ(-Math.PI / 2), mat(DARK));
    f.position.set(0.126, -0.05, s * 0.17);
    g.add(e, f);
  }
  plate(g, [[-0.33, 0.045], [-0.45, 0.2], [-0.51, 0.2], [-0.47, 0.035]], 0.01, accent, 0, true);
  box(g, [0.035, 0.02, 0.07], [0.435, 0.028, 0], GLASS, 0.008, 0.2);
  for (const s of [-1, 1]) for (let x = -0.24; x < 0.36; x += 0.035) box(g, [0.014, 0.014, 0.004], [x, 0.012, s * 0.0565], '#5b6a7c', 0.002);
  return g;
}
function car(): THREE.Group {
  const g = new THREE.Group(), body = '#eef1f4';
  box(g, [0.96, 0.15, 0.4], [0, 0.17, 0], body, 0.06, 0.3);
  box(g, [0.9, 0.05, 0.39], [0, 0.1, 0], '#3a3f46', 0.02);
  const cabin = new THREE.Shape([[-0.38, 0], [-0.24, 0.145], [0.08, 0.155], [0.27, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
  const glass = new THREE.ExtrudeGeometry(cabin, { depth: 0.33, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2 }).translate(0, 0.235, -0.165);
  g.add(new THREE.Mesh(glass, mat(GLASS, 0.15)));
  box(g, [0.3, 0.02, 0.32], [-0.08, 0.398, 0], body, 0.01, 0.3);
  for (const s of [-1, 1]) {
    box(g, [0.025, 0.14, 0.012], [-0.06, 0.315, s * 0.178], body, 0.004);
    box(g, [0.02, 0.045, 0.09], [0.47, 0.19, s * 0.13], '#fff6d8', 0.008, 0.2);
    box(g, [0.02, 0.045, 0.09], [-0.47, 0.2, s * 0.13], '#d8362f', 0.008);
  }
  wheels(g, [0.3, -0.3], 0.085, 0.185);
  return g;
}
function bus(accent: string): THREE.Group {
  const g = new THREE.Group();
  box(g, [1, 0.28, 0.27], [0, 0.22, 0], WHITE, 0.035, 0.35);
  box(g, [1.004, 0.075, 0.274], [0, 0.125, 0], accent, 0.03, 0.35);
  box(g, [0.9, 0.1, 0.278], [-0.02, 0.275, 0], GLASS, 0.015, 0.15);
  box(g, [0.02, 0.15, 0.235], [0.495, 0.26, 0], GLASS, 0.008, 0.15);
  for (const x of [-0.3, 0.1]) box(g, [0.2, 0.035, 0.18], [x, 0.37, 0], '#d3d8de', 0.012);
  for (const s of [-1, 1]) for (let x = -0.34; x < 0.4; x += 0.145) box(g, [0.012, 0.1, 0.004], [x, 0.275, s * 0.14], WHITE, 0.001);
  wheels(g, [0.31, -0.28], 0.07, 0.12);
  return g;
}
function trainCar(accent: string, kind: -1 | 0 | 1): THREE.Group {
  const g = new THREE.Group(), body = new THREE.Group();
  if (kind === 0) box(body, [0.96, 0.27, 0.27], [0, 0.21, 0], WHITE, 0.05, 0.3);
  else {
    const s = new THREE.Shape();
    s.moveTo(-0.48, 0.08); s.lineTo(0.4, 0.08); s.quadraticCurveTo(0.56, 0.09, 0.47, 0.17); s.quadraticCurveTo(0.34, 0.32, 0.16, 0.345); s.lineTo(-0.48, 0.345); s.closePath();
    const e = new THREE.ExtrudeGeometry(s, { depth: 0.21, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.03, bevelSegments: 4 }).translate(0, 0, -0.105);
    body.add(new THREE.Mesh(e, mat(WHITE, 0.3)));
    const w = box(body, [0.17, 0.014, 0.19], [0.325, 0.298, 0], GLASS, 0.006, 0.15);
    w.rotation.z = -0.62;
  }
  box(body, [kind ? 0.74 : 0.9, 0.085, 0.276], [kind ? -0.12 : 0, 0.255, 0], GLASS, 0.01, 0.15);
  box(body, [kind ? 0.84 : 0.965, 0.045, 0.279], [kind ? -0.06 : 0, 0.15, 0], accent, 0.01, 0.35);
  box(g, [0.8, 0.07, 0.18], [0, 0.05, 0], DARK, 0.02);
  if (kind === -1) body.rotation.y = Math.PI;
  g.add(body);
  return g;
}
function ferry(accent: string): THREE.Group {
  const g = new THREE.Group();
  const deck: [number, number][] = [[-0.5, -0.15], [0.26, -0.15], [0.42, -0.09], [0.52, 0], [0.42, 0.09], [0.26, 0.15], [-0.5, 0.15]];
  plate(g, deck, 0.1, accent, 0.05);
  plate(g, deck.map(([x, z]) => [x * 0.985, z * 0.97] as [number, number]), 0.05, WHITE, 0.125);
  box(g, [0.66, 0.08, 0.25], [-0.08, 0.19, 0], WHITE, 0.015);
  box(g, [0.56, 0.07, 0.22], [-0.11, 0.265, 0], WHITE, 0.015);
  box(g, [0.13, 0.065, 0.26], [0.13, 0.33, 0], WHITE, 0.012);
  box(g, [0.012, 0.03, 0.22], [0.196, 0.337, 0], GLASS, 0.003);
  for (const [y, z, n] of [[0.19, 0.126, 0.58], [0.265, 0.111, 0.48]]) for (const s of [-1, 1]) box(g, [n, 0.026, 0.004], [-0.1, y, s * z], GLASS, 0.002);
  box(g, [0.13, 0.13, 0.085], [-0.24, 0.36, 0], accent, 0.02);
  box(g, [0.132, 0.03, 0.087], [-0.24, 0.43, 0], DARK, 0.008);
  for (const s of [-1, 1]) for (const x of [-0.05, -0.33]) box(g, [0.1, 0.028, 0.03], [x, 0.312, s * 0.1], '#ff8a3d', 0.012);
  return g;
}
function hiker(accent: string): { g: THREE.Group; animate: (phase: number) => void } {
  const g = new THREE.Group(), skin = '#e9b48f', limbs: [THREE.Group, number][] = [];
  const limb = (y: number, z: number, len: number, r: number, color: string, tip: string, phase: number) => {
    const l = new THREE.Group();
    l.position.set(0, y, z);
    const a = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 12), mat(color, 0.8));
    a.position.y = -len / 2;
    l.add(a);
    box(l, [r * 3.4, r * 1.7, r * 2.3], [r * 0.7, -len - r * 0.5, 0], tip, r * 0.7);
    g.add(l);
    limbs.push([l, phase]);
  };
  limb(0.42, 0.075, 0.33, 0.052, '#4b5563', '#6b4226', 1);
  limb(0.42, -0.075, 0.33, 0.052, '#4b5563', '#6b4226', -1);
  limb(0.76, 0.18, 0.24, 0.038, accent, skin, -0.8);
  limb(0.76, -0.18, 0.24, 0.038, accent, skin, 0.8);
  box(g, [0.19, 0.38, 0.28], [0, 0.61, 0], accent, 0.08, 0.8);
  box(g, [0.18, 0.36, 0.26], [-0.17, 0.66, 0], '#e2543a', 0.06, 0.8);
  box(g, [0.1, 0.1, 0.34], [-0.17, 0.89, 0], '#f0c14b', 0.05, 0.8);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 24, 18), mat(skin, 0.8));
  head.position.set(0.02, 0.94, 0);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.175, 0.016, 28), mat('#c9a66b', 0.9));
  brim.position.set(0.02, 0.985, 0);
  const hat = new THREE.Mesh(new THREE.SphereGeometry(0.108, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat('#c9a66b', 0.9));
  hat.position.set(0.02, 0.99, 0);
  g.add(head, brim, hat);
  return { g, animate: (p) => limbs.forEach(([l, k]) => { l.rotation.z = Math.sin(p) * 0.55 * k; }) };
}

export function makeVehicle(mode: Mode, accent: string): Vehicle {
  const root = new THREE.Group();
  let cars: THREE.Object3D[], spacing = 0, size = 0.1, animate: Vehicle['animate'];
  if (mode === 'plane') { cars = [plane(accent)]; size = 0.17; }
  else if (mode === 'car') { cars = [car()]; size = 0.105; }
  else if (mode === 'bus') { cars = [bus(accent)]; size = 0.13; }
  else if (mode === 'ferry') { cars = [ferry(accent)]; size = 0.15; }
  else if (mode === 'train') { cars = [trainCar(accent, 1), trainCar(accent, 0), trainCar(accent, 0), trainCar(accent, -1)]; size = 0.075; spacing = 1.02; }
  else { const h = hiker(accent); cars = [h.g]; size = 0.085; animate = h.animate; }
  root.add(...cars);
  return { root, cars, spacing, size, animate };
}
