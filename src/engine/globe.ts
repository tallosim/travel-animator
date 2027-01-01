import * as THREE from 'three';
import { FOV } from './timeline';
import { RAD, toVec } from './geo';
import type { Look } from '../types';

/** Pixels per side of a tile, see scripts/build-textures.mjs. */
const TILE_PX = 1350;
const MAX_LEVEL = 7;
const STEP = 180 / 256; // one grid for all levels, so neighbouring tiles share vertices exactly
const KEEP = 72; // textures held on the GPU

interface Tile { key: string; level: number; col: number; row: number; center: THREE.Vector3; radius: number; mesh: THREE.Mesh | null }
interface Tex { texture: THREE.Texture | null; state: 'loading' | 'ready' | 'failed'; wait: Promise<void>; used: number }

export interface Highlight {
  mask: THREE.Texture | null; box: THREE.Vector4; opacity: number;
  /** The coast is drawn outwards from this point; `drawn` runs from 0 to 1 over the country's `size`. */
  from: THREE.Vector3; size: number; drawn: number;
}

const vertexShader = /* glsl */ `
  attribute vec2 ll; varying vec2 vLL; varying vec3 vP;
  void main() { vLL = ll; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
const fragmentShader = /* glsl */ `
  uniform sampler2D map; uniform vec4 rect;      // rect: west, north, degrees across
  uniform sampler2D maskA; uniform sampler2D maskB; uniform vec4 boxA; uniform vec4 boxB;
  uniform float opA; uniform float opB; uniform vec3 tint;
  uniform bool natural; uniform vec4 penA; uniform vec4 penB; uniform float pen; // where the coast is drawn from, how far; line width in pixels
  varying vec2 vLL; varying vec3 vP;
  float inside(sampler2D m, vec4 b) {
    vec2 uv = vec2(vLL.x - b.x, b.y - vLL.y) / b.zw;
    return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? 0.0 : texture2D(m, uv).r;
  }
  const float PX = 1.0 / 1350.0;
  vec3 photo(vec2 uv) { return texture2D(map, clamp(uv, 0.0004, 0.9996)).rgb; }
  float shore(vec2 uv) { return (texture2D(map, clamp(uv, 0.0004, 0.9996)).a * 255.0 - 128.0) / 15.75; }
  float outline(float country, vec4 p) { float r = distance(vP, p.xyz); return country * (1.0 - smoothstep(p.w * 0.97, p.w, r)); }
  void main() {
    vec2 uv = vec2(vLL.x - rect.x, rect.y - vLL.y) / rect.z;
    // Alpha holds the distance to the shore in photo pixels, positive on water. Take the land colour
    // from a little inland and the water colour from a little out at sea, and put a sharp edge between.
    float d = shore(uv);
    vec2 n = vec2(shore(uv + vec2(PX, 0.0)) - shore(uv - vec2(PX, 0.0)), shore(uv + vec2(0.0, PX)) - shore(uv - vec2(0.0, PX)));
    float slope = length(n); // about 2 beside a shore, 0 in the flat middle of a river
    n = slope > 0.05 ? normalize(n) : vec2(0.0);
    vec3 dry = photo(uv - n * PX * max(0.0, d + 1.5)), wet = photo(uv + n * PX * max(0.0, 1.5 - d));
    float soft = clamp(fwidth(d), 0.02, 3.0) * 0.75;
    // Lakes never get further than 1.5 pixels from their shore in the data, so looking 2.5 pixels
    // out tells them from the sea.
    float open = smoothstep(1.56, 1.75, max(d, max(shore(uv + n * PX * (2.5 - d)), shore(uv + n * PX * (4.0 - d)))));
    // Enclosed fjords are a little too light and reddish in the photo: hold them to the colour range
    // of open shallow sea (ice excepted).
    vec3 held = wet * min(1.0, 0.506 / max(wet.b, 0.01));
    held.r = min(held.r, held.b * 0.21);
    // All shallow sea has one colour in the source; this hides faint joints between tiles.
    held = mix(held, vec3(0.102, 0.278, 0.502), smoothstep(0.42, 0.47, held.b));
    wet = mix(held, wet, smoothstep(0.3, 0.45, wet.r));
    vec3 photographed = wet;
    // Deep lakes are black in the photo; give all lakes the colour of shallow sea, unless frozen.
    wet = mix(mix(vec3(0.10, 0.28, 0.50), wet, smoothstep(0.6, 0.75, min(wet.r, wet.b))), wet, open);
    // Blue Marble's sea is nearly black; lift it, the shallows less than the deep, and brighten the
    // land slightly. Lakes are a step darker than the sea. Ice at sea stays white.
    vec3 land = pow(dry, vec3(0.86)) * 1.06;
    vec3 water = mix(pow(wet, vec3(0.92, 0.54, 0.58)) * vec3(0.83, 0.716, 0.865) * mix(0.9, 1.0, open), pow(wet, vec3(0.86)) * 1.06, smoothstep(0.24, 0.40, wet.r));
    float sea = smoothstep(-soft, soft, d);
    vec3 c = mix(land, water, sea);
    if (natural) {
      // The sea exactly as NASA shows it. Rivers and lakes are not cut out at all: there the photo is
      // shown as it is. Narrow inlets never get far from their shore, so look around for open sea.
      float near = d;
      for (int i = 0; i < 8; i++) {
        vec2 a = vec2(cos(float(i) * 0.7854), sin(float(i) * 0.7854)) * PX;
        near = max(near, max(shore(uv + a * 4.0), shore(uv + a * 9.0)));
      }
      float coast = smoothstep(1.6, 2.1, near);
      vec3 original = mix(photographed, pow(photographed, vec3(0.86)) * 1.06, smoothstep(0.35, 0.5, photographed.r));
      c = mix(pow(photo(uv), vec3(0.86)) * 1.06, mix(land, original, sea), coast);
      sea *= coast; // so that the country highlight covers rivers and lakes too
    }
    float inA = inside(maskA, boxA) * opA, inB = inside(maskB, boxB) * opB;
    float h = max(inA, inB) * (1.0 - sea);
    c = mix(c, tint * (0.45 + 0.75 * dot(c, vec3(0.3, 0.5, 0.2))), 0.46 * h);
    // The coast of a highlighted country, drawn right on the shoreline.
    float perPx = max(length(dFdx(uv)), length(dFdy(uv))) / PX, half_ = min(pen * 0.5, 6.5 / perPx);
    float line = (1.0 - smoothstep(half_ - 0.6, half_ + 0.6, abs(d) / perPx)) * open * (d > 0.0 ? smoothstep(0.5, 1.3, slope) : 1.0);
    c = mix(c, tint, line * max(outline(inA, penA), outline(inB, penB)));
    vec3 N = normalize(vP), V = normalize(cameraPosition - vP);
    float rim = 1.0 - max(dot(N, V), 0.0);
    c *= 1.0 - 0.25 * pow(rim, 2.5);
    c += vec3(0.20, 0.42, 0.85) * pow(rim, 4.0) * 0.55;
    gl_FragColor = vec4(c, 1.0);
  }`;

export class Globe {
  readonly group = new THREE.Group();
  readonly tint = new THREE.Color();
  private tiles = new Map<string, Tile>();
  private textures = new Map<string, Tex>();
  private available = new Set<string>();
  private frame = 0;
  private blank = new THREE.DataTexture(new Uint8Array([20, 34, 58, 255]), 1, 1);
  private none = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  private shared = {
    maskA: { value: this.none as THREE.Texture }, maskB: { value: this.none as THREE.Texture },
    boxA: { value: new THREE.Vector4(0, 0, 1, 1) }, boxB: { value: new THREE.Vector4(0, 0, 1, 1) },
    opA: { value: 0 }, opB: { value: 0 }, tint: { value: this.tint },
    natural: { value: false }, penA: { value: new THREE.Vector4() }, penB: { value: new THREE.Vector4() }, pen: { value: 4 },
  };
  /** Called when a texture arrives, so a paused preview can repaint. */
  onLoad: (() => void) | null = null;

  constructor(private anisotropy: number) {
    this.blank.needsUpdate = this.none.needsUpdate = true;
  }

  async init() {
    const r = await fetch(`${import.meta.env.BASE_URL}earth/tiles.json`);
    if (!r.ok) throw new Error(`Could not load the map imagery (HTTP ${r.status})`);
    this.available = new Set(await r.json() as string[]);
    await Promise.all(['0/0_0', '0/1_0'].map((k) => this.texture(k).wait));
  }

  setWater(w: Look['water']) { this.shared.natural.value = w === 'satellite'; }

  setHighlights(a: Highlight | null, b: Highlight | null, pen: number) {
    const s = this.shared;
    s.pen.value = pen;
    if (a) s.penA.value.set(a.from.x, a.from.y, a.from.z, a.drawn * a.size * 1.05);
    if (b) s.penB.value.set(b.from.x, b.from.y, b.from.z, b.drawn * b.size * 1.05);
    s.maskA.value = a?.mask ?? this.none; s.opA.value = a?.opacity ?? 0; if (a) s.boxA.value.copy(a.box);
    s.maskB.value = b?.mask ?? this.none; s.opB.value = b?.opacity ?? 0; if (b) s.boxB.value.copy(b.box);
  }

  /** Chooses the tiles for this view. Returns the textures it would like but does not have yet. */
  update(camera: THREE.PerspectiveCamera, minSidePx: number): Promise<void>[] {
    this.frame++;
    const pos = camera.position, D = pos.length();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const pixel = (2 * Math.tan(FOV / 2)) / minSidePx;
    const sphere = new THREE.Sphere(), missing: Promise<void>[] = [];
    for (const m of this.group.children) m.visible = false;

    const visit = (level: number, col: number, row: number) => {
      const t = this.tile(level, col, row);
      sphere.set(t.center, t.radius);
      if (!frustum.intersectsSphere(sphere)) return;
      // Entirely behind the horizon plane.
      if (t.center.dot(pos) / D + t.radius < 1 / D) return;
      const near = Math.max(pos.distanceTo(t.center) - t.radius, D - 1, 1e-4);
      const texel = ((180 / 2 ** level) * RAD) / TILE_PX;
      if (level < MAX_LEVEL && texel > near * pixel * 1.15 && this.hasChildren(level, col, row)) {
        for (let i = 0; i < 4; i++) visit(level + 1, col * 2 + (i & 1), row * 2 + (i >> 1));
        return;
      }
      this.show(t, missing);
    };
    visit(0, 0, 0);
    visit(0, 1, 0);
    this.evict();
    return missing;
  }

  private hasChildren(l: number, c: number, r: number) {
    for (let i = 0; i < 4; i++) if (this.available.has(`${l + 1}/${c * 2 + (i & 1)}_${r * 2 + (i >> 1)}`)) return true;
    return false;
  }

  /** Draw a tile with its own texture, or the best ancestor's until (or unless) it exists. */
  private show(t: Tile, missing: Promise<void>[]) {
    let wanted = true;
    for (let l = t.level, c = t.col, r = t.row; l >= 0; l--, c >>= 1, r >>= 1) {
      const key = `${l}/${c}_${r}`;
      if (!this.available.has(key)) continue;
      const tex = wanted ? this.texture(key) : this.textures.get(key);
      if (wanted && tex?.state === 'loading') missing.push(tex.wait);
      if (tex?.state !== 'failed') wanted = false;
      if (tex?.state === 'ready') {
        tex.used = this.frame;
        const mesh = (t.mesh ??= this.mesh(t)), u = (mesh.material as THREE.ShaderMaterial).uniforms, size = 180 / 2 ** l;
        u.map.value = tex.texture;
        (u.rect.value as THREE.Vector4).set(-180 + c * size, 90 - r * size, size, 0);
        mesh.visible = true;
        return;
      }
    }
  }

  private texture(key: string): Tex {
    const had = this.textures.get(key);
    if (had) return had;
    const tex: Tex = { texture: null, state: 'loading', used: this.frame, wait: Promise.resolve() };
    tex.wait = fetch(`${import.meta.env.BASE_URL}earth/${key}.webp`)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
      .then((b) => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
      .then((img) => {
        const x = new THREE.Texture(img);
        x.flipY = false;
        x.premultiplyAlpha = false; // alpha is the shore distance, not transparency
        x.generateMipmaps = true;
        x.minFilter = THREE.LinearMipmapLinearFilter;
        x.anisotropy = this.anisotropy;
        x.needsUpdate = true;
        x.onUpdate = () => { img.close(); x.onUpdate = null; };
        tex.texture = x;
        tex.state = 'ready';
        this.onLoad?.();
      })
      .catch(() => { tex.state = 'failed'; });
    this.textures.set(key, tex);
    return tex;
  }

  private evict() {
    if (this.textures.size <= KEEP) return;
    const old = [...this.textures].filter(([k, t]) => t.state === 'ready' && t.used < this.frame - 2 && !k.startsWith('0/')).sort((a, b) => a[1].used - b[1].used);
    for (const [k, t] of old.slice(0, this.textures.size - KEEP)) { t.texture!.dispose(); this.textures.delete(k); }
  }

  private tile(level: number, col: number, row: number): Tile {
    const key = `${level}/${col}_${row}`;
    let t = this.tiles.get(key);
    if (!t) {
      const s = 180 / 2 ** level, w = -180 + col * s, n = 90 - row * s;
      const center = toVec(w + s / 2, n - s / 2);
      let radius = 0;
      for (const [x, y] of [[w, n], [w + s, n], [w, n - s], [w + s, n - s], [w, n - s / 2], [w + s / 2, n], [w + s / 2, n - s]]) radius = Math.max(radius, center.distanceTo(toVec(x, y)));
      t = { key, level, col, row, center, radius, mesh: null };
      this.tiles.set(key, t);
    }
    return t;
  }

  private mesh(t: Tile): THREE.Mesh {
    const s = 180 / 2 ** t.level, n = Math.round(s / STEP), pos: number[] = [], ll: number[] = [], index: number[] = [];
    const v = new THREE.Vector3();
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const lon = -180 + t.col * s + (i * s) / n, lat = 90 - t.row * s - (j * s) / n;
      toVec(lon, lat, v);
      pos.push(v.x, v.y, v.z);
      ll.push(lon, lat);
      if (i < n && j < n) { const a = j * (n + 1) + i, b = a + n + 1; index.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('ll', new THREE.Float32BufferAttribute(ll, 2));
    g.setIndex(index);
    const m = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { map: { value: this.blank }, rect: { value: new THREE.Vector4() }, ...this.shared } });
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return mesh;
  }
}

/** Soft blue air around the edge of the planet. */
export function atmosphere(): THREE.Mesh {
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `varying vec3 vP;
      void main() {
        vec3 d = normalize(vP - cameraPosition);
        float miss = length(cross(cameraPosition, d));   // how far the view ray passes from the centre
        float a = smoothstep(1.035, 1.0, miss);
        gl_FragColor = vec4(vec3(0.28, 0.55, 1.0) * a * a * 0.55, 1.0);
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(1.04, 128, 96), m);
}
