import type { Stop } from '../types';
import { clamp, lerp } from './geo';
import type { Timeline } from './timeline';

interface Scene { stops: Stop[]; timeline: Timeline }

/**
 * After the route or its pace has changed: the time in the new video that shows what the old one
 * showed at time t. Standing at a stop stays at that stop, wherever it is in the route now.
 */
export function sameMoment(old: Scene, next: Scene, t: number): number {
  const a = old.timeline, b = next.timeline, at = (id: string | undefined) => next.stops.findIndex((s) => s.id === id);
  // Another trip, or nothing left of this one: start from the beginning.
  if (!old.stops.some((s) => at(s.id) >= 0)) return 0;
  if (t < a.arrive[0]) return (t / a.arrive[0]) * b.arrive[0];
  if (t >= a.outro[0]) return lerp(b.outro[0], b.duration, clamp((t - a.outro[0]) / (a.duration - a.outro[0]), 0, 1));

  /** The same share of the pause at a stop; if the stop is gone, its closest neighbour that is left. */
  const standing = (i: number, share: number) => {
    for (let d = 0; d < old.stops.length; d++) for (const j of [i - d, i + d]) {
      const k = at(old.stops[j]?.id);
      if (k >= 0) return lerp(b.arrive[k], b.leave[k], d ? 0.5 : share);
    }
    return 0;
  };
  const m = a.motion(t);
  if (m) {
    const k = at(old.stops[m.leg + 1].id);
    // Under way on a leg that still exists: same point along it. Otherwise go to the nearer end.
    if (k > 0 && next.stops[k - 1].id === old.stops[m.leg].id) return lerp(b.legs[k - 1].t0, b.legs[k - 1].t1, m.p);
    return m.p < 0.5 ? standing(m.leg, 1) : standing(m.leg + 1, 0);
  }
  let i = 0;
  while (i + 1 < old.stops.length && a.arrive[i + 1] <= t) i++;
  return standing(i, a.leave[i] > a.arrive[i] ? clamp((t - a.arrive[i]) / (a.leave[i] - a.arrive[i]), 0, 1) : 0);
}
