import * as THREE from 'three';

const vertexShader = /* glsl */ `
  attribute vec3 prev; attribute vec3 next; attribute float side; attribute float dist;
  uniform vec2 res; uniform float width;
  varying float vSide; varying float vDist; varying vec3 vP;
  const float EPS = 1e-4;
  vec2 px(vec4 c) { return c.xy / c.w * res * 0.5; }
  // Pull a neighbour that is behind the camera to just in front of it.
  vec4 front(vec4 from, vec4 p) { return p.w > EPS ? p : mix(from, p, clamp((from.w - EPS) / max(from.w - p.w, 1e-9), 0.0, 1.0)); }
  void main() {
    mat4 m = projectionMatrix * viewMatrix;
    vec4 c = m * vec4(position, 1.0);
    vec2 p = px(c), d0 = p - px(front(c, m * vec4(prev, 1.0))), d1 = px(front(c, m * vec4(next, 1.0))) - p;
    d0 = length(d0) > 1e-3 ? normalize(d0) : vec2(0.0);
    d1 = length(d1) > 1e-3 ? normalize(d1) : vec2(0.0);
    vec2 t = d0 + d1;
    t = length(t) > 1e-3 ? normalize(t) : (length(d1) > 0.0 ? d1 : vec2(1.0, 0.0));
    vec2 n = vec2(-t.y, t.x);
    float miter = length(d1) > 0.0 ? 1.0 / clamp(dot(n, vec2(-d1.y, d1.x)), 0.5, 1.0) : 1.0;
    c.xy += n * side * miter * width / res * c.w;
    gl_Position = c; vSide = side; vDist = dist; vP = position;
  }`;
const fragmentShader = /* glsl */ `
  uniform vec3 color; uniform float shine; uniform float opacity; uniform float reveal; uniform float head; uniform float width;
  varying float vSide; varying float vDist; varying vec3 vP;
  void main() {
    if (vDist > reveal) discard;
    // Hidden by the planet?
    vec3 d = vP - cameraPosition;
    float t = clamp(-dot(cameraPosition, d) / dot(d, d), 0.0, 1.0);
    if (length(cameraPosition + d * t) < 0.9992) discard;
    float a = abs(vSide), aa = 1.5 / width;
    vec3 c = mix(color, vec3(1.0), shine * (1.0 - a));
    c = mix(c, vec3(1.0), head * smoothstep(reveal - 0.12, reveal, vDist));
    gl_FragColor = vec4(c, opacity * (1.0 - smoothstep(1.0 - 2.0 * aa, 1.0, a)));
  }`;

export interface RibbonStyle { color: THREE.ColorRepresentation; edge?: THREE.ColorRepresentation; core?: number; lift?: number }

/**
 * Lines of constant width on screen, that can be drawn up to a fraction of their length. The dark
 * edge is a wider line underneath: drawn as one, it would show on top wherever the line bends
 * tightly and overlaps itself.
 */
export class Ribbon {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private rim: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private core: number;
  constructor(lines: THREE.Vector3[][], style: RibbonStyle) {
    const pos: number[] = [], prev: number[] = [], next: number[] = [], side: number[] = [], dist: number[] = [], index: number[] = [];
    const lift = 1 + (style.lift ?? 0);
    for (const l of lines) {
      const closed = l.length > 3 && l[0].distanceTo(l[l.length - 1]) < 1e-9;
      let total = 0;
      const cum = l.map((p, i) => (total += i ? p.distanceTo(l[i - 1]) : 0));
      l.forEach((p, i) => {
        const a = l[i - 1] ?? (closed ? l[l.length - 2] : p), b = l[i + 1] ?? (closed ? l[1] : p), base = pos.length / 3;
        for (const s of [-1, 1]) {
          pos.push(p.x * lift, p.y * lift, p.z * lift); prev.push(a.x * lift, a.y * lift, a.z * lift); next.push(b.x * lift, b.y * lift, b.z * lift);
          side.push(s); dist.push(total ? cum[i] / total : 0);
        }
        if (i) index.push(base - 2, base - 1, base, base, base - 1, base + 1);
      });
    }
    const g = new THREE.BufferGeometry();
    for (const [name, data, n] of [['position', pos, 3], ['prev', prev, 3], ['next', next, 3], ['side', side, 1], ['dist', dist, 1]] as const)
      g.setAttribute(name, new THREE.Float32BufferAttribute(data, n));
    g.setIndex(index);
    const raw = (c: THREE.ColorRepresentation) => { const x = new THREE.Color(); return x.setStyle(new THREE.Color(c).getStyle(), THREE.LinearSRGBColorSpace); };
    const line = (color: THREE.ColorRepresentation, shine: number) => {
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
        vertexShader, fragmentShader, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        uniforms: {
          res: { value: new THREE.Vector2(1, 1) }, width: { value: 6 }, color: { value: raw(color) }, shine: { value: shine },
          opacity: { value: 1 }, reveal: { value: 1 }, head: { value: 0 },
        },
      }));
      m.frustumCulled = false;
      return m;
    };
    this.core = style.edge ? style.core ?? 0.66 : 1;
    this.mesh = line(style.color, style.edge ? 0.12 : 0);
    if (style.edge) { this.rim = line(style.edge, 0); this.mesh.add(this.rim); }
  }
  /** Drawing order; the edge goes just below the line. */
  set order(n: number) { this.mesh.renderOrder = n; if (this.rim) this.rim.renderOrder = n - 0.0005; }
  set(res: THREE.Vector2, width: number, opacity: number, reveal: number, head = 0) {
    for (const [m, w] of [[this.mesh, width * this.core], [this.rim, width]] as const) {
      if (!m) continue;
      const u = m.material.uniforms;
      u.res.value.copy(res); u.width.value = w; u.opacity.value = opacity; u.reveal.value = reveal; u.head.value = head;
    }
    this.mesh.visible = opacity > 0.004 && reveal > 0;
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.rim?.material.dispose(); this.mesh.removeFromParent(); }
}
