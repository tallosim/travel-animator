import { Vector3 } from 'three';

export const EARTH_KM = 6371;
export const RAD = Math.PI / 180;
export type LonLat = [lon: number, lat: number];

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Unit sphere, y towards the north pole, x through (0°, 0°). */
export function toVec(lon: number, lat: number, out = new Vector3()): Vector3 {
  const c = Math.cos(lat * RAD);
  return out.set(c * Math.cos(lon * RAD), Math.sin(lat * RAD), -c * Math.sin(lon * RAD));
}
export function toLonLat(v: Vector3): LonLat {
  const r = v.length();
  return [Math.atan2(-v.z, v.x) / RAD, Math.asin(clamp(v.y / r, -1, 1)) / RAD];
}
export function km(a: LonLat, b: LonLat): number {
  const dLat = (b[1] - a[1]) * RAD, dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const angle = (a: Vector3, b: Vector3) => 2 * Math.asin(clamp(a.distanceTo(b) / 2, 0, 1));

export function slerp(a: Vector3, b: Vector3, t: number, out = new Vector3()): Vector3 {
  const d = angle(a, b);
  if (d < 1e-7) return out.copy(a);
  const s = Math.sin(d);
  if (d < 1e-3) return out.copy(a).lerp(b, t).normalize(); // a few km: straight is exact enough
  if (s < 1e-4) {
    // Opposite points have no unique great circle; take the one over the nearer pole.
    const side = new Vector3(0, a.y >= 0 ? 1 : -1, 0).addScaledVector(a, -Math.abs(a.y));
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    return out.copy(a).multiplyScalar(Math.cos(t * d)).addScaledVector(side, Math.sin(t * d));
  }
  const ka = Math.sin((1 - t) * d) / s, kb = Math.sin(t * d) / s;
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb);
}

/** Small binary heap keyed by number, for the two path finders. */
export class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() { return this.keys.length; }
  push(key: number, val: number) {
    const { keys, vals } = this;
    let i = keys.length;
    keys.push(key); vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p]; vals[i] = vals[p];
      i = p;
    }
    keys[i] = key; vals[i] = val;
  }
  pop(): [key: number, val: number] {
    const { keys, vals } = this;
    const top: [number, number] = [keys[0], vals[0]];
    const key = keys.pop()!, val = vals.pop()!;
    const n = keys.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        keys[i] = keys[c]; vals[i] = vals[c];
        i = c;
      }
      keys[i] = key; vals[i] = val;
    }
    return top;
  }
}
