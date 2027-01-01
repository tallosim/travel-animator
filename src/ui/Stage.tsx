import { Maximize, Minimize, Pause, Play, SkipBack } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { clamp, toLonLat, toVec, type LonLat } from '../engine/geo';
import { sameMoment } from '../engine/moment';
import { frameSize, type Scene, type TripRenderer } from '../engine/renderer';
import type { Look } from '../types';

export interface StageHandle { seek(t: number): void; play(): void; pause(): void; repaint(): void }
interface Props {
  renderer: TripRenderer; look: Look; scene: Scene | null; routing: boolean; exporting: boolean;
  /** While set, the globe turns freely and a click reports the point. */
  pick: { at: LonLat | null; onPick(p: LonLat): void } | null;
}

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export const Stage = forwardRef<StageHandle, Props>(function Stage({ renderer, look, scene, routing, exporting, pick }, ref) {
  const area = useRef<HTMLDivElement>(null), bar = useRef<HTMLInputElement>(null), label = useRef<HTMLSpanElement>(null), root = useRef<HTMLElement>(null);
  const time = useRef(0), dirty = useRef(true), last = useRef(0);
  const [playing, setPlaying] = useState(false), [full, setFull] = useState(false);
  const duration = scene?.timeline.duration ?? 0;

  useImperativeHandle(ref, () => ({
    seek: (t) => { time.current = t; dirty.current = true; setPlaying(false); },
    play: () => { time.current = 0; setPlaying(true); }, pause: () => setPlaying(false), repaint: () => { dirty.current = true; },
  }), []);
  // When the route changes, keep showing the same place rather than the same second.
  const shown = useRef<Scene | null>(null);
  useEffect(() => {
    time.current = scene && shown.current && shown.current !== scene ? sameMoment(shown.current, scene, time.current) : time.current;
    time.current = Math.min(time.current, duration);
    shown.current = scene;
    dirty.current = true;
    if (!duration) setPlaying(false);
  }, [scene, duration]);
  useEffect(() => { renderer.globe.onLoad = () => { dirty.current = true; }; return () => { renderer.globe.onLoad = null; }; }, [renderer]);

  // Put the renderer's canvas on stage and keep its size matched to the space.
  useEffect(() => { const el = area.current!; el.prepend(renderer.canvas); return () => renderer.canvas.remove(); }, [renderer]);
  const fit = useCallback(() => {
    const el = area.current;
    if (!el || exporting) return;
    const [w, h] = look.aspect.split(':').map(Number), k = Math.min(el.clientWidth / w, el.clientHeight / h);
    renderer.canvas.style.width = `${w * k}px`;
    renderer.canvas.style.height = `${h * k}px`;
    renderer.setSize(...frameSize(look.aspect, clamp(Math.min(w, h) * k * devicePixelRatio, 240, 1080)));
    dirty.current = true;
  }, [renderer, look.aspect, exporting]);
  useEffect(() => { fit(); const o = new ResizeObserver(fit); o.observe(area.current!); return () => o.disconnect(); }, [fit]);

  useEffect(() => {
    if (exporting) return;
    let id = 0;
    last.current = 0;
    const tick = (now: number) => {
      id = requestAnimationFrame(tick);
      if (playing && scene && !pick) {
        const dt = last.current ? Math.min(0.1, (now - last.current) / 1000) : 0;
        time.current += dt;
        dirty.current = true;
        if (time.current >= duration) { time.current = duration; setPlaying(false); }
      }
      last.current = now;
      if (!dirty.current) return;
      dirty.current = false;
      renderer.render(Math.min(time.current, Math.max(0, duration - 1e-3)));
      if (bar.current) { bar.current.value = String(time.current); bar.current.style.setProperty('--at', `${duration ? (time.current / duration) * 100 : 0}%`); }
      if (label.current) label.current.textContent = `${clock(time.current)} / ${clock(duration)}`;
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [renderer, scene, playing, duration, exporting, pick]);

  const toggle = useCallback(() => {
    if (!scene || !duration) return;
    if (time.current >= duration - 0.05) time.current = 0;
    setPlaying((p) => !p);
  }, [scene, duration]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || exporting || pick || (e.target as HTMLElement).closest('input,button,select,textarea,dialog')) return;
      e.preventDefault(); toggle();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [toggle, exporting, pick]);
  useEffect(() => { const f = () => setFull(!!document.fullscreenElement); document.addEventListener('fullscreenchange', f); return () => document.removeEventListener('fullscreenchange', f); }, []);

  // ---- free look, for picking a place
  const picking = !!pick, atLon = pick?.at?.[0], atLat = pick?.at?.[1];
  useEffect(() => {
    if (!picking) { renderer.free = null; dirty.current = true; return; }
    setPlaying(false);
    // Start close to a point that is already set, otherwise wide, where the trip is showing.
    const set = pickRef.current?.at, now = renderer.scene?.timeline.camera(time.current);
    const start: LonLat = set ?? (now ? toLonLat(now.target) : [15, 48]);
    renderer.free = { camera: renderer.freeCamera(start, set ? 0.02 : 0.5), pin: set ?? null };
    dirty.current = true;
    const c = renderer.canvas;
    const drag = { on: false, moved: 0, x: 0, y: 0 };
    const perPx = () => (Math.min(1.6, renderer.free!.camera.dist) * 2 * Math.tan(Math.PI / 12)) / Math.min(c.clientWidth, c.clientHeight) * (180 / Math.PI);
    const down = (e: PointerEvent) => { Object.assign(drag, { on: true, moved: 0, x: e.clientX, y: e.clientY }); c.setPointerCapture(e.pointerId); };
    const moveTo = (e: PointerEvent) => {
      if (!drag.on || !renderer.free) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y, cam = renderer.free.camera, [lon, lat] = toLonLat(cam.target);
      drag.moved += Math.abs(dx) + Math.abs(dy); drag.x = e.clientX; drag.y = e.clientY;
      cam.target = toVec(lon - (dx * perPx()) / Math.max(0.2, Math.cos((lat * Math.PI) / 180)), clamp(lat + dy * perPx(), -85, 85));
      dirty.current = true;
    };
    const up = (e: PointerEvent) => {
      if (drag.on && drag.moved < 5) {
        const r = c.getBoundingClientRect(), hit = renderer.pick(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
        if (hit) pickRef.current?.onPick(hit);
      }
      drag.on = false;
    };
    const wheel = (e: WheelEvent) => { e.preventDefault(); if (!renderer.free) return; const cam = renderer.free.camera; cam.dist = clamp(cam.dist * Math.exp(e.deltaY * 0.0015), 0.012, 7); dirty.current = true; };
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', moveTo); c.addEventListener('pointerup', up); c.addEventListener('wheel', wheel, { passive: false });
    return () => { c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', moveTo); c.removeEventListener('pointerup', up); c.removeEventListener('wheel', wheel); };
  }, [picking, renderer]);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => { if (renderer.free) { renderer.free.pin = atLon !== undefined && atLat !== undefined ? [atLon, atLat] : null; dirty.current = true; } }, [picking, atLon, atLat, renderer]);

  return (
    <main ref={root} className={`stage${picking ? ' picking' : ''}`}>
      <div className="area" ref={area} onClick={picking || exporting ? undefined : toggle}>
        {routing && <span className="badge" role="status">Finding routes…</span>}
        {picking && <span className="badge">Drag to turn, scroll to zoom, click to set the spot</span>}
      </div>
      <div className="player" inert={picking || exporting}>
        <button className="icon" aria-label="Back to start" disabled={!duration} onClick={() => { time.current = 0; dirty.current = true; }}><SkipBack size={17} /></button>
        <button className="play" aria-label={playing ? 'Pause' : 'Play'} disabled={!duration} onClick={toggle}>{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
        <input ref={bar} type="range" min={0} max={duration || 1} step={0.01} defaultValue={0} aria-label="Position" disabled={!duration} onChange={(e) => { time.current = +e.target.value; dirty.current = true; }} />
        <span className="clock" ref={label}>0:00 / 0:00</span>
        <button className="icon" aria-label={full ? 'Leave full screen' : 'Full screen'} onClick={() => (full ? document.exitFullscreen() : root.current?.requestFullscreen())}>{full ? <Minimize size={17} /> : <Maximize size={17} />}</button>
      </div>
    </main>
  );
});
