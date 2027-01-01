import { Vector3 } from 'three';
import type { Look, Stop } from '../types';
import { angle, clamp, lerp, slerp, smooth, toLonLat, toVec } from './geo';
import { along, type Leg } from './routes';

/** Vertical field of view across the smaller side of the picture. */
export const FOV = (30 * Math.PI) / 180;
export interface Camera { target: Vector3; dist: number; pitch: number }

export interface LegTime { t0: number; t1: number; m0: number; m1: number }
/** A stretch of the trip spent in one country. */
export interface Stay { cc: string; t0: number; t1: number; fresh: boolean; stop: number }

export interface Timeline {
  duration: number;
  /** How long the title stays before the camera sets off; 0 without one. */
  title: number;
  /** When the camera starts pulling back, and when it arrives. */
  outro: [number, number];
  legs: LegTime[];
  /** Arrival time of every stop. */
  arrive: number[];
  leave: number[];
  stays: Stay[];
  camera(t: number): Camera;
  /** Index of the moving leg and how far along it is, or null while standing still. */
  motion(t: number): { leg: number; u: number; p: number } | null;
  /** Fraction of leg i already drawn. */
  drawn(i: number, t: number): number;
  final: Camera;
}

/** Camera distance at which an angle `span` of the globe fills the smaller side of the picture. */
export function distFor(span: number): number {
  const a = clamp(span, 0.001, 2.2) / 2;
  return Math.sin(a) / Math.tan(FOV / 2) + Math.cos(a) - 1;
}
/** Smooth minimum of positive numbers; zero as soon as one of them is. */
const softMin = (...x: number[]) => (x.some((v) => v <= 0) ? 0 : x.reduce((s, v) => s + v ** -3, 0) ** (-1 / 3));
const pitchFor = (dist: number) => 0.74 * (1 - smooth(0.25, 2.1, dist));

export function buildTimeline(stops: Stop[], legs: Leg[], look: Look): Timeline {
  const points = stops.map((s) => toVec(s.place.lon, s.place.lat));
  const arc = legs.map((l) => Math.max(...l.ground.filter((_, i) => i % 8 === 0).map((p) => angle(p, l.ground[0])), angle(l.ground[0], l.ground[l.ground.length - 1])));
  const k = 1 / look.speed;

  // ---- when
  const title = stops.length && look.opening && (look.title || look.subtitle) ? look.openingTime : 0; // the same at any speed
  const INTRO = title + (stops.length ? 1.9 * k : 0);
  const arrive = [INTRO], leave: number[] = [];
  const times: LegTime[] = [];
  let t = INTRO;
  stops.forEach((s, i) => {
    const pass = s.via && i > 0 && i < stops.length - 1;
    if (i > 0) arrive[i] = t;
    t += pass ? 0 : look.hold * k + (i === 0 ? 0.35 * k : 0);
    leave[i] = t;
    if (i < legs.length) {
      const d = clamp(1.25 + 0.55 * Math.log(1 + legs[i].km / 60), 1.4, 5) * k;
      const next = stops[i + 1].via && i + 1 < stops.length - 1;
      times.push({ t0: t, t1: t + d, m0: pass ? 1 : 0, m1: next ? 1 : 0 });
      t += d;
    }
  });
  const final = overview(points, legs);
  // Ending far from the middle of the trip means more globe to turn, so take longer over it.
  const outro: [number, number] = [t, t + (2.2 + 0.6 * (points.length ? angle(points[points.length - 1], final.target) : 0)) * k];
  const duration = stops.length ? outro[1] + (look.summary ? 2.8 : 0.8) : 0;

  // ---- where the camera looks from
  const stopDist = stops.map((_, i) => {
    const near = Math.min(arc[i - 1] ?? Infinity, arc[i] ?? Infinity);
    // A long flight next to a short hop must not land in a close-up.
    const far = Math.max(arc[i - 1] ?? 0, arc[i] ?? 0);
    return distFor(clamp(Math.max(0.95 * (near === Infinity ? 0.1 : near), 0.05 * far), 0.011, 0.17));
  });
  const legDist = legs.map((_, i) => distFor(clamp(arc[i] * 0.98, 0.011, 1.5)));

  const ease = (l: LegTime, p: number) => {
    // Cubic Hermite from 0 to 1 with end slopes m0 and m1, so pass-through stops keep speed.
    const q = p * p * p, r = p * p;
    return clamp((q - 2 * r + p) * l.m0 + (3 * r - 2 * q) + (q - r) * l.m1, 0, 1);
  };
  const motion = (at: number) => {
    for (let i = 0; i < times.length; i++) if (at >= times[i].t0 && at < times[i].t1) {
      const p = (at - times[i].t0) / (times[i].t1 - times[i].t0);
      return { leg: i, p, u: ease(times[i], p) };
    }
    return null;
  };
  const camera = (at: number): Camera => {
    const make = (target: Vector3, dist: number): Camera => ({ target, dist, pitch: pitchFor(dist) });
    if (!stops.length) return { target: toVec(15, 30), dist: final.dist, pitch: 0 };
    if (at < arrive[0]) {
      if (title) {
        // The whole globe turns slowly behind the title, easing out to face the first stop.
        const q = clamp(at / title, 0, 1), p = smooth(title, arrive[0], at), [lon, lat] = toLonLat(points[0]);
        return make(toVec(lon - Math.min(100, 9.3 * title) * (1 - q) ** 2, lat * (0.55 + 0.45 * smooth(0, 1, q))), Math.exp(lerp(Math.log(final.dist * 0.86), Math.log(stopDist[0]), p)));
      }
      const p = smooth(0, 1, at / arrive[0]), far = distFor(1.9);
      return make(points[0].clone(), Math.exp(lerp(Math.log(far), Math.log(stopDist[0]), p)));
    }
    if (at >= outro[0]) {
      const p = smooth(outro[0], outro[1], at), last = points[points.length - 1];
      const d = Math.exp(lerp(Math.log(stopDist[stops.length - 1]), Math.log(final.dist), p));
      // Turn in step with the widening view, so the ground does not rush past sideways.
      const turn = clamp((d - stopDist[stops.length - 1]) / (final.dist - stopDist[stops.length - 1]), 0, 1) ** 0.8;
      return { target: slerp(last, final.target, turn), dist: d, pitch: lerp(pitchFor(stopDist[stops.length - 1]), 0, p) };
    }
    const m = motion(at);
    if (!m) {
      let i = 0;
      while (i + 1 < stops.length && arrive[i + 1] <= at) i++;
      return make(points[i].clone(), stopDist[i]);
    }
    // Rise with the distance covered and sink with the distance left, never above what shows the
    // whole leg. Tying height to distance keeps the ground moving at a comfortable rate.
    const base = Math.exp(lerp(Math.log(stopDist[m.leg]), Math.log(stopDist[m.leg + 1]), smooth(0, 1, m.p)));
    const way = (legs[m.leg].km / 6371) * 1.5;
    const rise = softMin(way * m.u, way * (1 - m.u), legDist[m.leg] - base);
    return make(along(legs[m.leg].calm, m.u).normalize(), base + rise);
  };

  // ---- countries: consecutive announced stops with the same flag form one stay
  const stays: Stay[] = [];
  const been = new Set<string>();
  stops.forEach((s, i) => {
    if (s.via || !s.place.cc) return;
    const last = stays[stays.length - 1], until = i < legs.length ? times[i].t0 + 0.45 * (times[i].t1 - times[i].t0) : duration;
    if (last && last.cc === s.place.cc) { last.t1 = until; return; }
    const from = i === 0 ? arrive[0] - 0.7 * k : times[i - 1].t0 + 0.72 * (times[i - 1].t1 - times[i - 1].t0);
    stays.push({ cc: s.place.cc, t0: from, t1: until, fresh: !been.has(s.place.cc), stop: i });
    been.add(s.place.cc);
  });
  const lastStay = stays[stays.length - 1];
  if (lastStay?.t1 === duration) lastStay.t1 = lerp(outro[0], outro[1], 0.5);

  return {
    duration, title, outro, legs: times, arrive, leave, stays, camera, motion, final,
    drawn(i, at) { const l = times[i]; return at >= l.t1 ? 1 : at <= l.t0 ? 0 : ease(l, (at - l.t0) / (l.t1 - l.t0)); },
  };
}

/** The closing view: the whole globe, turned so that as much of the trip as possible shows. */
function overview(points: Vector3[], legs: Leg[]): Camera {
  const sum = new Vector3();
  points.forEach((p) => sum.add(p));
  legs.forEach((l) => { for (let i = 0; i < l.ground.length; i += 40) sum.addScaledVector(l.ground[i], 0.25 * Math.min(1, l.km / 500) * (40 / l.ground.length) * 8); });
  if (sum.lengthSq() < 1e-4) sum.copy(points[0] ?? toVec(15, 30));
  const [lon, lat] = toLonLat(sum.normalize());
  return { target: toVec(lon, clamp(lat * 0.9, -55, 55)), dist: 1 / Math.sin(Math.atan(0.64 * Math.tan(FOV / 2))) - 1, pitch: 0 };
}
