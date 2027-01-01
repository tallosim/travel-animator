import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FILE_TYPES, exportTrip, type ExportOptions, type FileType } from '../engine/export';
import { frameSize, type TripRenderer } from '../engine/renderer';
import { download, fileName } from '../store';
import type { Trip } from '../types';

const SIZES = [{ short: 720, label: '720p' }, { short: 1080, label: '1080p' }, { short: 1440, label: '1440p' }, { short: 2160, label: '4K' }];
const KEY = 'travel-animator.export';
const saved = (): ExportOptions => {
  const d: ExportOptions = { type: 'mp4', short: 1080, fps: 30 };
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { type: x.type in FILE_TYPES ? x.type : d.type, short: SIZES.some((s) => s.short === x.short) ? x.short : d.short, fps: x.fps === 60 ? 60 : 30 };
  } catch { return d; }
};

interface Props { trip: Trip; renderer: TripRenderer; onBusy(b: boolean): void; onClose(): void }

export function ExportDialog({ trip, renderer, onBusy, onClose }: Props) {
  const [o, setO] = useState(saved), [progress, setProgress] = useState<number | null>(null), [error, setError] = useState<string | null>(null), [done, setDone] = useState<{ name: string; mb: number; blob: Blob } | null>(null);
  const abort = useRef<AbortController | null>(null), box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); return () => abort.current?.abort(); }, []);
  const set = (c: Partial<ExportOptions>) => { const n = { ...o, ...c }; setO(n); setDone(null); setError(null); try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* not essential */ } };
  const gif = o.type === 'gif', [w, h] = frameSize(trip.look.aspect, gif ? 480 : o.short), busy = progress !== null;
  const seconds = renderer.scene?.timeline.duration ?? 0;

  const start = async () => {
    abort.current = new AbortController();
    setError(null); setDone(null); setProgress(0); onBusy(true);
    try {
      const blob = await exportTrip(renderer, trip.look, o, setProgress, abort.current.signal), name = `${fileName(trip.name)}-${trip.look.aspect.replace(':', 'x')}.${o.type}`;
      download(blob, name);
      setDone({ name, mb: blob.size / 1e6, blob });
    } catch (err) {
      if (!abort.current.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally { setProgress(null); onBusy(false); }
  };
  return (
    <dialog ref={box} className="export" aria-label="Export video" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <header><h2>Export video</h2><button className="icon" aria-label="Close" disabled={busy} onClick={onClose}><X size={17} /></button></header>
      <fieldset disabled={busy}><legend>File type</legend>
        <div className="types" role="radiogroup" aria-label="File type">{(Object.keys(FILE_TYPES) as FileType[]).map((t) => <button key={t} role="radio" aria-checked={o.type === t} onClick={() => set({ type: t })}><b>{FILE_TYPES[t].label}</b><small>{FILE_TYPES[t].note}</small></button>)}</div>
      </fieldset>
      <fieldset disabled={busy || gif}><legend>Size</legend><div className="seg" role="radiogroup" aria-label="Size">{SIZES.map((s) => <button key={s.short} role="radio" aria-checked={o.short === s.short} onClick={() => set({ short: s.short })}>{s.label}</button>)}</div></fieldset>
      <fieldset disabled={busy || gif}><legend>Smoothness</legend><div className="seg" role="radiogroup" aria-label="Frames per second">{[30, 60].map((f) => <button key={f} role="radio" aria-checked={o.fps === f} onClick={() => set({ fps: f })}>{f} fps</button>)}</div></fieldset>
      <p className="sum">{w} × {h} · {Math.floor(seconds)} seconds · {gif ? 15 : o.fps} fps</p>
      {error && <p className="error" role="alert">{error}</p>}
      {done && <p className="ok" role="status">Saved {done.name} ({done.mb.toFixed(1)} MB) to your downloads. <button className="link" onClick={() => download(done.blob, done.name)}>Save again</button></p>}
      {busy ? (
        <div className="progress"><progress value={progress} max={1} aria-label="Export progress" /><span>{Math.round(progress * 100)}%</span><button className="soft" onClick={() => abort.current?.abort()}>Stop</button></div>
      ) : <button className="primary wide" onClick={start}><Download size={16} />Export {FILE_TYPES[o.type].label}</button>}
    </dialog>
  );
}
