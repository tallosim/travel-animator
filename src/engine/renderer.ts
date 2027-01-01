import * as THREE from 'three';
import { countryName, inRing, loadShape, stopName, type Shape } from '../data/places';
import { passes } from '../stops';
import type { Aspect, Look, Mode, Stop } from '../types';
import { angle, clamp, lerp, smooth, toLonLat, toVec, type LonLat } from './geo';
import { Globe, atmosphere, type Highlight } from './globe';
import { Ribbon } from './ribbon';
import { along, buildLegs, type Leg } from './routes';
import { FOV, buildTimeline, distFor, type Camera, type Timeline } from './timeline';
import { makeVehicle, type Vehicle } from './vehicles';

const FONT = '"Inter Variable", system-ui, sans-serif';
const BACKGROUND = '#191b1f';
export const CREDIT = 'Imagery: NASA, ESA WorldCover / modified Copernicus Sentinel data 2021  ·  © OpenStreetMap contributors, Overture Maps  ·  GeoNames';

/** Text in the corner of every video, usually the address of the site. Set when building; empty means none. */
export const WATERMARK = (import.meta.env.VITE_WATERMARK ?? '').trim();

/** Picture size for a shape, given the length of its shorter side. */
export function frameSize(aspect: Aspect, short: number): [number, number] {
  const [w, h] = aspect.split(':').map(Number), k = short / Math.min(w, h);
  const even = (x: number) => 2 * Math.round(x / 2); // video encoders want even sizes
  return [even(w * k), even(h * k)];
}

interface Outline { cc: string; highlight: Highlight; ribbon: Ribbon }
export interface Scene { stops: Stop[]; legs: Leg[]; timeline: Timeline }

export class TripRenderer {
  readonly canvas: HTMLCanvasElement;
  /** Set to look around freely instead of playing the trip (used for picking a place). */
  free: { camera: Camera; pin: LonLat | null } | null = null;
  scene: Scene | null = null;
  private ctx: CanvasRenderingContext2D;
  private gl: THREE.WebGLRenderer;
  private camera = new THREE.PerspectiveCamera();
  private world = new THREE.Scene();
  private actors = new THREE.Scene();
  private sun = new THREE.DirectionalLight('#fff6e8', 2.3);
  private sky = new THREE.HemisphereLight('#dcebff', '#4a5046', 1.05);
  readonly globe: Globe;
  private routes: { line: Ribbon; shadow: Ribbon | null }[] = [];
  private outlines: Outline[] = [];
  private vehicles = new Map<string, Vehicle>();
  private dots: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private flags = new Map<string, HTMLImageElement>();
  private stops: Stop[] = [];
  private look!: Look;
  private version = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.gl = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.gl.setClearColor(BACKGROUND);
    this.gl.autoClear = false;
    this.globe = new Globe(Math.min(8, this.gl.capabilities.getMaxAnisotropy()));
    this.globe.group.renderOrder = 0;
    const air = atmosphere();
    air.renderOrder = -1;
    this.dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, uniforms: { size: { value: 20 } },
      vertexShader: /* glsl */ `attribute float alpha; uniform float size; varying float vA;
        void main() {
          vec3 d = position - cameraPosition; float t = clamp(-dot(cameraPosition, d) / dot(d, d), 0.0, 1.0);
          vA = length(cameraPosition + d * t) < 0.9992 ? 0.0 : alpha;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); gl_PointSize = size; }`,
      fragmentShader: /* glsl */ `varying float vA;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float core = 1.0 - smoothstep(0.36, 0.46, r), glow = pow(max(0.0, 1.0 - r), 1.6) * 0.5;
          float a = max(core, glow) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(1.0, 1.0, 1.0, a); }`,
    }));
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 30;
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 72), new THREE.MeshBasicMaterial({ color: '#fff', transparent: true, depthTest: false, side: THREE.DoubleSide }));
    this.ring.renderOrder = 31;
    this.world.add(air, this.globe.group, this.dots, this.ring);
    this.actors.add(this.sun, this.sun.target, this.sky);
  }

  async init() {
    await this.globe.init();
    await document.fonts.load(`600 20px ${FONT}`);
  }

  setSize(width: number, height: number) {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.setPixelRatio(1);
    this.gl.setSize(width, height, false);
  }

  /** Works out routes and timing for a trip. Returns null if a newer call overtook this one. */
  async setTrip(route: Stop[], look: Look): Promise<Scene | null> {
    const stops = route.map((s, i) => (s.via && !passes(route, i) ? { ...s, via: undefined } : s));
    const version = ++this.version;
    const legs = await buildLegs(stops);
    const timeline = buildTimeline(stops, legs, look), lands = [...new Set([...stops.map((s) => s.place.cc), ...timeline.stays.map((s) => s.cc)])].filter(Boolean);
    const names = stops.map(stopName).join('') + lands.map(countryName).join('');
    const shapes = new Map<string, Shape>();
    await Promise.all([
      ...(look.highlight ? [...new Set(timeline.stays.map((s) => s.cc))] : []).map(async (cc) => { shapes.set(cc, await loadShape(cc)); }),
      ...[500, 600, 720].map((w) => document.fonts.load(`${w} 20px ${FONT}`, `${names}${look.title}${look.subtitle}${WATERMARK}` || 'a').catch(() => [])),
      ...lands.map((cc) => this.loadFlag(cc)),
    ]);
    if (version !== this.version) return null;
    this.stops = stops;
    this.look = look;

    for (const r of this.routes) { r.line.dispose(); r.shadow?.dispose(); }
    this.routes = legs.map((l, i) => {
      const line = new Ribbon([l.path], { color: look.color, edge: '#0b2a52', core: 0.66, lift: l.mode === 'plane' ? 0 : 0.00002 });
      const shadow = l.mode === 'plane' ? new Ribbon([l.ground], { color: '#000' }) : null;
      line.order = 20 + i / 1000;
      this.world.add(line.mesh);
      if (shadow) { shadow.mesh.renderOrder = 12; this.world.add(shadow.mesh); }
      return { line, shadow };
    });

    const g = new THREE.BufferGeometry().setFromPoints(stops.length ? stops.map((s) => toVec(s.place.lon, s.place.lat)) : [new THREE.Vector3()]);
    g.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(Math.max(1, stops.length)), 1));
    this.dots.geometry.dispose();
    this.dots.geometry = g;

    for (const o of this.outlines) { o.highlight.mask?.dispose(); o.ribbon.dispose(); }
    this.outlines = look.highlight ? [...new Set(timeline.stays.map((s) => s.cc))].map((cc) => {
      // Countries without a stop are only seen from higher up, where a smaller mask will do.
      const stays = timeline.stays.filter((s) => s.cc === cc), stop = stays.find((s) => !s.transit);
      return this.outline(cc, (stop ?? stays[0]).at, shapes.get(cc), stop ? 4096 : 2048);
    }).filter((o) => o !== null) : [];
    this.globe.setWater(look.water);
    const raw = new THREE.Color(look.countryColor).getStyle();
    this.globe.tint.setStyle(raw, THREE.LinearSRGBColorSpace);
    this.vehicles.forEach((v) => v.root.removeFromParent());
    this.vehicles.clear();
    return (this.scene = { stops, legs, timeline });
  }

  private async loadFlag(cc: string) {
    if (this.flags.has(cc)) return;
    const img = new Image();
    img.src = `${import.meta.env.BASE_URL}flags/${cc.toLowerCase()}.svg`;
    try { await img.decode(); this.flags.set(cc, img); } catch { /* no flag for this territory */ }
  }

  /** Fill mask and border of the part of a country around a point (so not all overseas territories). */
  private outline(cc: string, [lon, lat]: LonLat, shape: Shape | undefined, detail: number): Outline | null {
    const all = shape?.areas.map((a) => a.r) ?? [];
    if (!shape || !all.length) return null;
    const boxes = all.map((p) => {
      let w = 180, e = -180, s = 90, n = -90;
      for (let i = 0; i < p[0].length; i += 2) { w = Math.min(w, p[0][i]); e = Math.max(e, p[0][i]); s = Math.min(s, p[0][i + 1]); n = Math.max(n, p[0][i + 1]); }
      return { w, e, s, n, gap: Math.max(w - lon, lon - e, s - lat, lat - n, 0) };
    });
    let home = all.findIndex((p) => inRing(lon, lat, p[0]));
    if (home < 0) home = boxes.reduce((b, x, i) => (x.gap < boxes[b].gap ? i : b), 0);
    const h = boxes[home], reach = 4 + 0.4 * Math.max(h.e - h.w, h.n - h.s);
    const near = all.filter((_, i) => { const b = boxes[i]; return i === home || (b.w < h.e + reach && b.e > h.w - reach && b.s < h.n + reach && b.n > h.s - reach); });
    const used = boxes.filter((_, i) => near.includes(all[i]));
    const w = Math.min(...used.map((b) => b.w)), e = Math.max(...used.map((b) => b.e)), s = Math.min(...used.map((b) => b.s)), n = Math.max(...used.map((b) => b.n));
    const k = Math.min(detail / Math.max(e - w, n - s), 500);
    const c = document.createElement('canvas');
    c.width = Math.ceil((e - w) * k) + 2;
    c.height = Math.ceil((n - s) * k) + 2;
    const x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#fff';
    x.beginPath();
    for (const rings of near) for (const r of rings) {
      for (let i = 0; i < r.length; i += 2) x[i ? 'lineTo' : 'moveTo']((r[i] - w) * k + 1, (n - r[i + 1]) * k + 1);
      x.closePath();
    }
    x.fill('evenodd');
    if (shape.grow) { x.strokeStyle = '#fff'; x.lineJoin = 'round'; x.lineWidth = 2 * shape.grow * k; x.stroke(); }
    const mask = new THREE.CanvasTexture(c);
    mask.flipY = false;
    mask.generateMipmaps = true;
    mask.minFilter = THREE.LinearMipmapLinearFilter;
    const lines = shape.areas.filter((a) => near.includes(a.r)).flatMap((a) => a.l).map((l) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < l.length; i += 2) {
        const was: LonLat | null = i ? [l[i - 2], l[i - 1]] : null;
        // Long straight borders need points in between to hug the globe.
        const steps = was ? Math.ceil(Math.hypot(l[i] - was[0], l[i + 1] - was[1]) / 0.5) : 1;
        for (let m = 1; m <= steps; m++) pts.push(was ? toVec(lerp(was[0], l[i], m / steps), lerp(was[1], l[i + 1], m / steps)) : toVec(l[i], l[i + 1]));
      }
      return pts;
    });
    const ribbon = new Ribbon(lines, { color: this.look.countryColor });
    ribbon.mesh.renderOrder = 10;
    ribbon.mesh.visible = false;
    this.world.add(ribbon.mesh);
    return { cc, ribbon, highlight: { mask, box: new THREE.Vector4(w - 1 / k, n + 1 / k, c.width / k, c.height / k), opacity: 0, from: toVec(lon, lat), drawn: 0, size: 2 * Math.sin(Math.min(Math.PI, Math.hypot(e - w, n - s) * (Math.PI / 180)) / 2) } };
  }

  // ------------------------------------------------------------- one frame

  /**
   * Draws the picture at time t. Everything is a pure function of t, so preview and export agree.
   * Returns imagery still on its way; the exporter waits for it and draws again.
   */
  render(t: number): Promise<void>[] {
    const { width: W, height: H } = this.canvas, short = Math.min(W, H), s = short / 1080;
    const scene = this.scene, tl = scene?.timeline;
    const cam: Camera = this.free?.camera ?? tl?.camera(t) ?? { target: toVec(15, 30), dist: 9, pitch: 0 };
    const playing = !this.free && scene && this.stops.length ? { legs: scene.legs, tl: scene.timeline } : null;
    const closing = playing && this.look.summary ? smooth(playing.tl.outro[0], playing.tl.outro[1], t) : 0;
    this.place(cam, W, H, closing * (H > W ? 0.05 : 0.085));
    const missing = this.globe.update(this.camera, short);
    const res = new THREE.Vector2(W, H);

    // Countries
    const lit: Highlight[] = [];
    this.outlines.forEach((o) => { o.ribbon.mesh.visible = false; });
    if (playing && this.look.highlight) playing.tl.stays.forEach((stay, i) => {
      const o = this.outlines.find((x) => x.cc === stay.cc);
      // The globe shows two countries at a time, so this one must be gone when the one after the next begins.
      const next = playing.tl.stays[i + 1], out = next ? clamp(next.t1 - stay.t1, 0.05, 0.5) : 0.5, length = stay.t1 - stay.t0;
      if (!o || t < stay.t0 || t > stay.t1 + out) return;
      const fade = smooth(stay.t0, stay.t0 + Math.min(0.55, 0.5 * length), t) * (1 - smooth(stay.t1, stay.t1 + out, t));
      if (fade <= 0 || lit.length > 1 || (i > 0 && lit.includes(o.highlight))) return;
      o.highlight.opacity = fade;
      lit.push(o.highlight);
      const drawn = smooth(stay.t0, stay.t0 + Math.min(1.1, 0.8 * length), t);
      o.highlight.drawn = drawn;
      o.ribbon.set(res, 5 * s, fade * 0.95, drawn * 1.13, 1 - smooth(0.8, 1, drawn));
    });
    this.globe.setHighlights(lit[0] ?? null, lit[1] ?? null, 3.2 * s);

    // Routes
    this.routes.forEach((r, i) => {
      const u = playing ? playing.tl.drawn(i, t) : 0, thin = lerp(1, 0.72, closing);
      r.line.set(res, 14 * s * thin, 1, u);
      r.shadow?.set(res, 5 * s, 0.2 * (1 - closing), u);
    });

    // Stops
    const alpha = this.dots.geometry.getAttribute('alpha') as THREE.BufferAttribute | undefined;
    if (alpha) {
      this.stops.forEach((st, i) => alpha.setX(i, playing && !st.via ? smooth(-0.35, 0.05, t - playing.tl.arrive[i]) : 0));
      alpha.needsUpdate = true;
    }
    this.dots.material.uniforms.size.value = 26 * s * lerp(1, 0.75, closing);
    this.drawRing(playing?.tl ?? null, t, cam);

    this.gl.clear();
    this.gl.render(this.world, this.camera);
    this.drawVehicle(playing, t);

    this.ctx.drawImage(this.gl.domElement, 0, 0);
    if (playing) this.overlay(playing.legs, playing.tl, t, W, H, s, closing);
    else if (this.free?.pin) this.pin(this.free.pin, s);
    return missing;
  }

  private place(c: Camera, W: number, H: number, raise: number) {
    const cam = this.camera, up = c.target.clone().normalize();
    const pole = new THREE.Vector3(0, 1, 0), north = pole.addScaledVector(up, -up.y);
    if (north.lengthSq() < 1e-8) north.set(1, 0, 0);
    north.normalize();
    cam.fov = THREE.MathUtils.radToDeg(H > W ? 2 * Math.atan((Math.tan(FOV / 2) * H) / W) : FOV);
    cam.aspect = W / H;
    cam.position.copy(up).addScaledVector(up, c.dist * Math.cos(c.pitch)).addScaledVector(north, -c.dist * Math.sin(c.pitch));
    cam.near = Math.max(1e-5, (cam.position.length() - 1) * 0.2);
    cam.far = c.dist + 4;
    cam.up.copy(north);
    cam.lookAt(up);
    cam.setViewOffset(W, H, 0, raise * H, W, H);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
  }

  /** World size of something that should fill fraction f of the picture's shorter side at p. */
  private sized(p: THREE.Vector3, f: number) { return f * 2 * Math.tan(FOV / 2) * this.camera.position.distanceTo(p); }

  private drawRing(tl: Timeline | null, t: number, cam: Camera) {
    this.ring.visible = false;
    if (!tl) return;
    for (let i = 0; i < this.stops.length; i++) {
      const at = t - tl.arrive[i] + 0.15, life = 1.15;
      if (this.stops[i].via || at < 0 || at > life) continue;
      const p = toVec(this.stops[i].place.lon, this.stops[i].place.lat), x = at / life;
      this.ring.visible = true;
      this.ring.position.copy(p);
      this.ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), p);
      this.ring.scale.setScalar(this.sized(p, 0.014 + 0.032 * (1 - (1 - x) ** 3)) * (cam.dist > 2 ? 0.7 : 1));
      this.ring.material.opacity = 0.9 * (1 - smooth(0.45, 1, x));
    }
  }

  private drawVehicle(playing: { legs: Leg[]; tl: Timeline } | null, t: number) {
    this.vehicles.forEach((v) => { v.root.visible = false; });
    const m = playing?.tl.motion(t);
    if (!playing || !m) return;
    const leg = playing.legs[m.leg], time = playing.tl.legs[m.leg];
    if (leg.km < 0.05) return;
    const v = this.vehicle(leg.mode), at = along(leg.path, m.u);
    // Grow on departure and shrink on arrival, unless the same vehicle drives straight on.
    const on = time.m0 && playing.legs[m.leg - 1]?.mode === leg.mode ? 1 : smooth(0, 0.1, m.p);
    const off = time.m1 && playing.legs[m.leg + 1]?.mode === leg.mode ? 1 : 1 - smooth(0.92, 1, m.p);
    const size = this.sized(at, v.size * this.look.vehicleSize) * Math.min(on, off);
    if (size <= 0) return;
    v.root.visible = true;
    const total = leg.km / 6371, half = Math.max(0.0025, Math.min(0.06, (0.5 * size) / total));
    v.cars.forEach((car, i) => {
      const u = m.u - (i * v.spacing * size) / total;
      car.visible = i === 0 || u > 0;
      if (!car.visible) return;
      const p = along(leg.path, u), up = p.clone().normalize();
      const x = along(leg.path, Math.min(1, u + half)).sub(along(leg.path, Math.max(0, u - half)));
      if (leg.mode !== 'plane') x.addScaledVector(up, -x.dot(up));
      if (x.lengthSq() < 1e-16) return;
      x.normalize();
      const z = new THREE.Vector3().crossVectors(x, up).normalize(), y = new THREE.Vector3().crossVectors(z, x);
      car.matrixAutoUpdate = false;
      car.matrix.makeBasis(x, y, z).scale(new THREE.Vector3(size, size, size)).setPosition(p);
      car.matrixWorldNeedsUpdate = true;
    });
    v.animate?.((t - time.t0) * 9);
    const up = at.clone().normalize(), right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this.sun.target.position.copy(at);
    this.sun.position.copy(at).add(up).addScaledVector(right, -0.7).addScaledVector(this.camera.up, 0.35);
    this.sky.position.copy(up);
    const near = this.camera.near;
    this.gl.clearDepth();
    this.gl.render(this.actors, this.camera);
    this.camera.near = near;
  }

  private vehicle(mode: Mode): Vehicle {
    let v = this.vehicles.get(mode);
    if (!v) { v = makeVehicle(mode, this.look.color); this.vehicles.set(mode, v); this.actors.add(v.root); }
    return v;
  }

  // ------------------------------------------------------------- text

  /** Screen position, or null when behind the planet. */
  project(p: THREE.Vector3): [number, number] | null {
    const c = this.camera.position, d = p.clone().sub(c), k = clamp(-c.dot(d) / d.lengthSq(), 0, 1);
    if (c.clone().addScaledVector(d, k).length() < 0.9992) return null;
    const q = p.clone().project(this.camera);
    return q.z > 1 ? null : [((q.x + 1) / 2) * this.canvas.width, ((1 - q.y) / 2) * this.canvas.height];
  }

  /** Longitude and latitude under a point of the canvas. */
  pick(x: number, y: number): LonLat | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / this.canvas.width) * 2 - 1, 1 - (y / this.canvas.height) * 2), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    return hit && toLonLat(hit);
  }

  private pin(at: LonLat, s: number) {
    const q = this.project(toVec(...at)), c = this.ctx;
    if (!q) return;
    c.beginPath(); c.arc(q[0], q[1], 15 * s, 0, 7); c.strokeStyle = '#fff'; c.lineWidth = 4 * s; c.stroke();
    c.beginPath(); c.arc(q[0], q[1], 6 * s, 0, 7); c.fillStyle = '#ff5b4a'; c.fill();
  }

  private font(px: number, weight = 600) { this.ctx.font = `${weight} ${px}px ${FONT}`; }

  private overlay(legs: Leg[], tl: Timeline, t: number, W: number, H: number, s: number, closing: number) {
    const c = this.ctx;
    c.textBaseline = 'middle';
    c.textAlign = 'left';

    // Place names: the stop being left, the one ahead, and at the end the two farthest apart.
    const keep = closing > 0 ? this.extremes() : [];
    const labels: { i: number; a: number }[] = [];
    this.stops.forEach((st, i) => {
      if (st.via) return;
      const into = tl.legs[i - 1], out = tl.legs[i];
      const show = into ? into.t0 + 0.35 * (into.t1 - into.t0) : tl.arrive[0] - 0.5, gone = out ? out.t0 + 0.6 * (out.t1 - out.t0) : tl.outro[0] + 0.3;
      let a = smooth(show, show + 0.35, t) * (1 - smooth(gone, gone + 0.35, t));
      if (keep.includes(i)) a = Math.max(a, smooth(0.55, 1, closing));
      if (a > 0.01) labels.push({ i, a });
    });
    const taken: [number, number, number, number][] = [];
    for (const { i, a } of labels.reverse()) {
      const st = this.stops[i], q = this.project(toVec(st.place.lon, st.place.lat));
      if (!q) continue;
      let size = lerp(38, 27, closing) * s;
      const text = stopName(st);
      this.font(size);
      const lines = wrap(c, text, W * 0.5), widest = Math.max(...lines.map((l) => c.measureText(l).width));
      if (widest > W * 0.72) this.font((size *= (W * 0.72) / widest)); // a long name shrinks to fit
      const flag = this.flags.get(st.place.cc), fw = flag ? size * 1.16 : 0, gap = flag ? size * 0.34 : 0;
      const w = Math.max(...lines.map((l) => c.measureText(l).width)) + fw + gap, h = lines.length * size * 1.16, px = size * 0.42, py = size * 0.26;
      const x = clamp(q[0] - w / 2, px + 14 * s, Math.max(px + 14 * s, W - w - px - 14 * s)), y = q[1] - 30 * s - h - py;
      const r: [number, number, number, number] = [x - px, y - py, x + w + px, y + h + py];
      if (taken.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1])) continue;
      taken.push(r);
      c.globalAlpha = a * 0.34;
      c.fillStyle = '#0c0f14';
      c.beginPath(); c.roundRect(r[0], r[1], r[2] - r[0], r[3] - r[1], size * 0.36); c.fill();
      c.globalAlpha = a;
      if (flag) this.flag(flag, x, y + (size * 1.16) / 2 - fw * 0.375, fw, s);
      c.fillStyle = '#fff';
      c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 6 * s;
      lines.forEach((l, j) => c.fillText(l, x + fw + gap, y + size * 1.16 * (j + 0.54)));
      c.shadowBlur = 0;
    }

    // Distance of the leg, counting up as it ends
    const unit = this.look.units === 'mi' ? 1 / 1.609344 : 1;
    if (this.look.counter) tl.legs.forEach((l, i) => {
      const a = smooth(l.t0 + 0.55 * (l.t1 - l.t0), l.t0 + 0.68 * (l.t1 - l.t0), t) * (1 - smooth(l.t1 + 0.25, l.t1 + 0.55, t));
      if (a <= 0.01) return;
      const value = `+${group(legs[i].km * unit * smooth(l.t0 + 0.5 * (l.t1 - l.t0), l.t1, t))}`;
      this.font(38 * s);
      const w = c.measureText(value).width;
      c.globalAlpha = a * 0.92;
      c.fillStyle = '#fff'; c.shadowColor = 'rgba(0,0,0,.6)'; c.shadowBlur = 10 * s;
      // Step below a place name that is in the way.
      let y = H * 0.655;
      for (const r of taken) if (r[0] < W / 2 + w && r[2] > W / 2 - w && r[1] < y + 24 * s && r[3] > y - 24 * s) y = r[3] + 62 * s;
      c.fillText(value, W / 2 - w / 2, y);
      this.font(17 * s);
      c.globalAlpha = a * 0.7;
      c.fillText(this.look.units, W / 2 + w / 2 + 6 * s, y + 7 * s);
      c.shadowBlur = 0;
    });

    // Country name, typed out on entering it
    if (this.look.countryNames) for (const [i, stay] of tl.stays.entries()) {
      // The name makes way for the next one, and types faster when there is little time.
      const room = (tl.stays[i + 1]?.t0 ?? Infinity) - stay.t0, gone = Math.min(0.35, room * 0.2), type = Math.min(0.5, room * 0.25);
      const at = t - stay.t0 - 0.1, hold = Math.min(2.3, Math.max(1.4, stay.t1 - stay.t0), Math.max(0.9, tl.outro[0] + 0.15 - stay.t0), room - gone);
      if (at < 0 || at > hold + gone) continue;
      const name = countryName(stay.cc), flag = this.flags.get(stay.cc), size = 58 * s;
      this.font(size);
      const fw = flag ? size * 0.98 : 0, gap = flag ? size * 0.38 : 0, w = c.measureText(name).width, x = W / 2 - (w + fw + gap) / 2, y = H * 0.875;
      const out = 1 - smooth(hold, hold + gone, at);
      c.globalAlpha = out * smooth(0, 0.2, at);
      if (flag) this.flag(flag, x, y - fw * 0.375 - size * 0.04, fw, s);
      c.fillStyle = '#fff'; c.shadowColor = 'rgba(0,0,0,.6)'; c.shadowBlur = 14 * s;
      const letters = [...name];
      letters.forEach((ch, j) => {
        const a = smooth(0, 0.16, at - 0.08 - (j * type) / letters.length);
        if (a <= 0) return;
        c.globalAlpha = out * a;
        c.fillText(ch, x + fw + gap + c.measureText(letters.slice(0, j).join('')).width, y);
      });
      c.shadowBlur = 0;
    }

    if (this.look.summary && closing > 0) this.summary(legs, tl, t, W, H, s);
    if (tl.title && t < tl.title + 0.6) this.title(tl, t, W, H, s);
    if (WATERMARK && this.look.watermark) this.watermark(W, s);
    c.globalAlpha = 1;
  }

  /** Top right, because the totals, the country names and the map credit are at the bottom. */
  private watermark(W: number, s: number) {
    const c = this.ctx, margin = 32 * s, max = W * 0.5;
    let size = 26 * s;
    this.font(size);
    const w = c.measureText(WATERMARK).width;
    if (w > max) this.font((size *= max / w));
    c.textAlign = 'right';
    c.globalAlpha = 0.75;
    c.fillStyle = '#fff'; c.shadowColor = 'rgba(0,0,0,.6)'; c.shadowBlur = 8 * s;
    c.fillText(WATERMARK, W - margin, margin + size / 2);
    c.shadowBlur = 0;
    c.textAlign = 'left';
  }

  private flag(img: HTMLImageElement, x: number, y: number, w: number, s: number) {
    const c = this.ctx;
    c.save();
    c.beginPath(); c.roundRect(x, y, w, w * 0.75, 3 * s); c.clip();
    c.drawImage(img, x, y, w, w * 0.75);
    c.restore();
  }

  /** Title and subtitle over the globe. They are there from the first frame, which is often used as the cover. */
  private title(tl: Timeline, t: number, W: number, H: number, s: number) {
    const c = this.ctx, a = 1 - smooth(tl.title - 0.1, tl.title + 0.5, t), drift = 1 + 0.025 * (t / tl.title), width = W * 0.84;
    c.globalAlpha = 0.5 * a;
    c.fillStyle = '#0a0d12';
    c.fillRect(0, 0, W, H);
    c.textAlign = 'center';
    c.fillStyle = '#fff';
    c.save();
    c.translate(W / 2, H / 2);
    c.scale(drift, drift);
    const { title, subtitle } = this.look, small = (title ? 38 : 64) * s;
    /** Sets the text as large as fits in a few lines. */
    const fit = (text: string, size: number, weight: number, most: number, min: number) => {
      for (;; size *= 0.92) {
        this.font(size, weight);
        const lines = balance(c, text, width, most);
        if (size <= min || (lines.length <= most && lines.every((l) => c.measureText(l).width <= width))) return { lines, size };
      }
    };
    const big = title ? fit(title, 104 * s, 720, 3, 40 * s) : { lines: [], size: 0 }, sub = subtitle ? fit(subtitle, small, 500, 2, 20 * s) : { lines: [], size: 0 };
    const bigH = big.lines.length * big.size * 1.1, gap = title && subtitle ? big.size * 0.32 : 0, subH = sub.lines.length * sub.size * 1.3;
    let y = -(bigH + gap + subH) / 2;
    c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 24 * s;
    c.globalAlpha = a;
    this.font(big.size || 1, 720);
    c.letterSpacing = `${-0.022 * big.size}px`;
    for (const l of big.lines) { c.fillText(l, 0, y + big.size * 0.55); y += big.size * 1.1; }
    c.letterSpacing = '0px';
    y += gap;
    c.globalAlpha = a * 0.86;
    this.font(sub.size || 1, 500);
    for (const l of sub.lines) { c.fillText(l, 0, y + sub.size * 0.65); y += sub.size * 1.3; }
    c.restore();
    c.shadowBlur = 0;
    c.textAlign = 'left';
  }

  private extremes(): number[] {
    const named = this.stops.map((_, i) => i).filter((i) => !this.stops[i].via);
    let best = [named[0]], far = 0;
    const v = this.stops.map((s) => toVec(s.place.lon, s.place.lat));
    for (const i of named) for (const j of named) if (i < j && angle(v[i], v[j]) > far) { far = angle(v[i], v[j]); best = [i, j]; }
    return best;
  }

  private summary(legs: Leg[], tl: Timeline, t: number, W: number, H: number, s: number) {
    const c = this.ctx, named = this.stops.filter((x) => !x.via), unit = this.look.units === 'mi' ? 1 / 1.609344 : 1;
    const unique = (f: (x: Stop) => string) => new Set(named.map(f).filter(Boolean)).size;
    const words: Record<Mode, [string, string]> = { plane: ['FLIGHT', 'FLIGHTS'], train: ['TRAIN', 'TRAINS'], car: ['DRIVE', 'DRIVES'], bus: ['BUS', 'BUSES'], ferry: ['FERRY', 'FERRIES'], hike: ['HIKE', 'HIKES'] };
    // Flights if there were any, else whichever way of travelling was used most.
    const count = (m: Mode) => legs.filter((l) => l.mode === m).length;
    const top = count('plane') ? 'plane' : (Object.keys(words) as Mode[]).reduce((a, b) => (count(b) > count(a) ? b : a), 'plane' as Mode);
    const places = unique((x) => `${x.place.lat.toFixed(2)},${x.place.lon.toFixed(2)}`), lands = new Set(tl.stays.map((x) => x.cc)).size;
    const cells: [number, string][] = [
      [places, places === 1 ? 'PLACE' : 'PLACES'],
      ...(count(top) ? [[count(top), words[top][count(top) === 1 ? 0 : 1]] as [number, string]] : []),
      [lands, lands === 1 ? 'COUNTRY' : 'COUNTRIES'],
      [legs.reduce((a, l) => a + l.km, 0) * unit, this.look.units.toUpperCase()],
    ];
    const start = lerp(tl.outro[0], tl.outro[1], 0.45), y = H * (H > W ? 0.8 : 0.865), width = Math.min(W * 0.88, 1000 * s);
    c.textAlign = 'center';
    cells.forEach(([value, name], i) => {
      const a = smooth(start + i * 0.12, start + 0.4 + i * 0.12, t), x = W / 2 + ((i + 0.5) / cells.length - 0.5) * width;
      c.globalAlpha = a;
      c.fillStyle = '#fff';
      c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 16 * s;
      const text = group(value * smooth(start + i * 0.12, tl.outro[1] + 0.4, t));
      let size = 78 * s;
      this.font(size, 650);
      const w = c.measureText(text).width, max = (width / cells.length) * 0.94;
      if (w > max) this.font((size *= max / w), 650);
      c.fillText(text, x, y);
      this.font(17 * s, 650);
      c.letterSpacing = `${1.5 * s}px`;
      c.globalAlpha = a * 0.8;
      c.fillText(name, x, y + 56 * s);
      c.letterSpacing = '0px';
    });
    // The map data licences ask for credit where the map is shown.
    this.font(14 * s, 500);
    c.globalAlpha = 0.5 * smooth(start, start + 0.6, t);
    c.fillStyle = '#fff';
    c.fillText(CREDIT, W / 2, H - 24 * s);
    c.shadowBlur = 0;
    c.textAlign = 'left';
  }

  freeCamera(at: LonLat, span: number): Camera { return { target: toVec(...at), dist: distFor(span), pitch: 0 }; }
}

const group = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+$)/g, '\u2009');

function wrap(c: CanvasRenderingContext2D, text: string, max: number): string[] {
  if (c.measureText(text).width <= max) return [text];
  const lines = [''];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1], next = last ? `${last} ${word}` : word;
    if (last && c.measureText(next).width > max && lines.length < 2) lines.push(word); else lines[lines.length - 1] = next;
  }
  return lines;
}

/** Breaks a text into at most `most` lines of similar length, which looks better in a title than a full first line. */
function balance(c: CanvasRenderingContext2D, text: string, max: number, most: number): string[] {
  const words = text.split(/\s+/), fill = (width: number) => {
    const lines = [words[0]];
    for (const w of words.slice(1)) { const next = `${lines[lines.length - 1]} ${w}`; if (c.measureText(next).width > width) lines.push(w); else lines[lines.length - 1] = next; }
    return lines;
  };
  const count = fill(max).length;
  if (count === 1 || count > most) return fill(max);
  let lo = 0, hi = max;
  for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (fill(mid).length <= count && fill(mid).every((l) => c.measureText(l).width <= max)) hi = mid; else lo = mid; }
  return fill(hi);
}
