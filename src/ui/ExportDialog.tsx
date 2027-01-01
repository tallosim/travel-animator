import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FILE_TYPES, GIF_FPS, cuts, exportTrip, type ExportOptions, type FileType } from '../engine/export';
import { frameSize, type TripRenderer } from '../engine/renderer';
import { download, fileName } from '../store';
import type { Trip } from '../types';

const SIZES = [{ short: 720, label: '720p' }, { short: 1080, label: '1080p' }, { short: 1440, label: '1440p' }, { short: 2160, label: '4K' }];
/** Longest part in seconds. Instagram takes up to 60 per story. */
const SPLITS = [{ split: 0, label: 'Off' }, { split: 15, label: '15 s' }, { split: 30, label: '30 s' }, { split: 60, label: '60 s' }];
const KEY = 'travel-animator.export';
const saved = (): ExportOptions => {
  const d: ExportOptions = { type: 'mp4', short: 1080, fps: 30, split: 0 };
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { type: x.type in FILE_TYPES ? x.type : d.type, short: SIZES.some((s) => s.short === x.short) ? x.short : d.short, fps: x.fps === 60 ? 60 : 30, split: SPLITS.some((s) => s.split === x.split) ? x.split : d.split };
  } catch { return d; }
};

interface Props { trip: Trip; renderer: TripRenderer; onBusy(b: boolean): void; onClose(): void }

export function ExportDialog({ trip, renderer, onBusy, onClose }: Props) {
  const [o, setO] = useState(saved), [progress, setProgress] = useState<number | null>(null), [error, setError] = useState<string | null>(null), [done, setDone] = useState<{ name: string; blob: Blob }[]>([]);
  const abort = useRef<AbortController | null>(null), box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); return () => abort.current?.abort(); }, []);
  const set = (c: Partial<ExportOptions>) => { const n = { ...o, ...c }; setO(n); setDone([]); setError(null); try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* not essential */ } };
  const gif = o.type === 'gif', [w, h] = frameSize(trip.look.aspect, gif ? 480 : o.short), busy = progress !== null;
  const seconds = renderer.scene?.timeline.duration ?? 0, at = cuts(seconds, o), parts = at.length - 1;
  const mb = (done.reduce((sum, f) => sum + f.blob.size, 0) / 1e6).toFixed(1);

  const start = async () => {
    abort.current = new AbortController();
    setError(null); setDone([]); setProgress(0); onBusy(true);
    try {
      let n = 0;
      await exportTrip(renderer, trip.look, o, setProgress, (blob) => {
        // Zeros in front keep the files in order: 01, 02, … 10.
        const part = parts > 1 ? `-part-${String(++n).padStart(String(parts).length, '0')}` : '', name = `${fileName(trip.name)}-${trip.look.aspect.replace(':', 'x')}${part}.${o.type}`;
        download(blob, name);
        setDone((d) => [...d, { name, blob }]);
      }, abort.current.signal);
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
      <fieldset disabled={busy || gif}><legend>Split into parts of up to</legend><div className="seg" role="radiogroup" aria-label="Split into parts of up to">{SPLITS.map((s) => <button key={s.split} role="radio" aria-checked={o.split === s.split} onClick={() => set({ split: s.split })}>{s.label}</button>)}</div></fieldset>
      <p className="sum">{w} × {h} · {Math.floor(seconds)} seconds · {gif ? GIF_FPS : o.fps} fps{parts > 1 && <><br />{parts} files of about {Math.round(seconds / parts)} seconds. Allow several downloads if your browser asks.</>}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {done.length > 0 && (parts > 1
        ? <p className="ok" role="status">Saved {done.length} of {parts} parts ({mb} MB) to your downloads. Save again: {done.map((f, i) => <span key={f.name}>{i > 0 && ', '}<button className="link" aria-label={`Save part ${i + 1} again`} onClick={() => download(f.blob, f.name)}>{i + 1}</button></span>)}</p>
        : <p className="ok" role="status">Saved {done[0].name} ({mb} MB) to your downloads. <button className="link" onClick={() => download(done[0].blob, done[0].name)}>Save again</button></p>)}
      {busy ? (
        <div className="progress"><progress value={progress} max={1} aria-label="Export progress" /><span>{Math.round(progress * 100)}%</span><button className="soft" onClick={() => abort.current?.abort()}>Stop</button></div>
      ) : <button className="primary wide" onClick={start}><Download size={16} />Export {FILE_TYPES[o.type].label}</button>}
    </dialog>
  );
}
