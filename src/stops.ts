import { readStops, uid } from './store';
import type { Stop } from './types';

/** Working on several stops of a route at once. None of these change the list they are given. */

/** Puts the chosen stops, in their order, into the gap before position `gap` (0 = start, length = end). */
export function moveTo(stops: Stop[], ids: ReadonlySet<string>, gap: number): Stop[] {
  const block = stops.filter((s) => ids.has(s.id)), rest = stops.filter((s) => !ids.has(s.id));
  const at = stops.slice(0, gap).filter((s) => !ids.has(s.id)).length;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}
/** One place up or down. Stops that were apart come together first. */
export function nudge(stops: Stop[], ids: ReadonlySet<string>, by: -1 | 1): Stop[] {
  const at = stops.flatMap((s, i) => (ids.has(s.id) ? [i] : []));
  if (!at.length) return stops;
  return moveTo(stops, ids, by < 0 ? Math.max(0, at[0] - 1) : Math.min(stops.length, at[at.length - 1] + 2));
}
/** Inserts copies after the last chosen stop, or at the end. Returns the new list and the copies' ids. */
export function paste(stops: Stop[], copied: Stop[], after: ReadonlySet<string>): { stops: Stop[]; ids: Set<string> } {
  const fresh = copied.map((s) => ({ ...s, id: uid(), place: { ...s.place } }));
  const last = stops.findLastIndex((s) => after.has(s.id)), at = last < 0 ? stops.length : last + 1;
  return { stops: [...stops.slice(0, at), ...fresh, ...stops.slice(at)], ids: new Set(fresh.map((s) => s.id)) };
}
/** Everything between two stops, both included. */
export function range(stops: Stop[], a: string, b: string): string[] {
  const i = stops.findIndex((s) => s.id === a), j = stops.findIndex((s) => s.id === b);
  return i < 0 || j < 0 ? [b] : stops.slice(Math.min(i, j), Math.max(i, j) + 1).map((s) => s.id);
}
/** A pass-through mark only means something between two stops; at either end the stop is a real one. */
export const passes = (stops: Stop[], i: number) => !!stops[i].via && i > 0 && i < stops.length - 1;

// Copied stops are kept in the browser, so they can be pasted into another trip or another tab.
const CLIPBOARD = 'travel-animator.clipboard';
export function copyStops(stops: Stop[]): void {
  try { localStorage.setItem(CLIPBOARD, JSON.stringify(stops)); } catch { /* storage full: the caller still has them */ }
}
export function copiedStops(): Stop[] {
  try { return readStops(JSON.parse(localStorage.getItem(CLIPBOARD) ?? '[]')); } catch { return []; }
}
