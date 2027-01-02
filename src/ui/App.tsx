import { ArrowDown, ArrowUp, ClipboardPaste, Copy, Download, FilePlus2, Film, FolderDown, ListChecks, Pencil, Scissors, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { countryAt, loadPlaces, stopName } from '../data/places';
import { CREDIT, TripRenderer, type Scene } from '../engine/renderer';
import { NEW_TRIP, download, fileName, fromFile, merge, newTrip, openingOf, toFile, uid, useLibrary } from '../store';
import { copiedStops, copyStops, insert, nudge, paste, type Side } from '../stops';
import type { Look, Place, Stop } from '../types';
import { ExportDialog } from './ExportDialog';
import { LookPanel } from './LookPanel';
import { Flag } from './modes';
import { PlaceDialog, draftOf, type Draft, type Purpose } from './PlaceDialog';
import { PlaceSearch } from './PlaceSearch';
import { Stage, type StageHandle } from './Stage';
import { StopList } from './StopList';

const REPO = 'https://github.com/tallosim/travel-animator';
const GitHubMark = () => <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" /></svg>;

/** A text that follows typing once it pauses, and at once when `key` changes. */
function useSettled(text: string, key: string): string {
  const [settled, setSettled] = useState({ text, key });
  useEffect(() => { const h = setTimeout(() => setSettled({ text, key }), 250); return () => clearTimeout(h); }, [text, key]);
  return settled.key === key ? settled.text : text;
}

export function App() {
  const lib = useLibrary(), { trip, trips, update, places } = lib;
  const [renderer, setRenderer] = useState<TripRenderer | null>(null), [fatal, setFatal] = useState<string | null>(null);
  const [scene, setScene] = useState<Scene | null>(null), [routing, setRouting] = useState(false);
  const [tab, setTab] = useState<'route' | 'look' | 'places'>('route');
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; undo?: () => void } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null), [target, setTarget] = useState<{ stop: string; purpose: Purpose; side?: Side } | null>(null), // the stop the form is about, if any
    [picking, setPicking] = useState(false);
  const [exportOpen, setExportOpen] = useState(false), [exporting, setExporting] = useState(false);
  const stage = useRef<StageHandle>(null), file = useRef<HTMLInputElement>(null), end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let r: TripRenderer;
    try { r = new TripRenderer(document.createElement('canvas')); } catch { setFatal('This browser cannot draw 3D graphics (WebGL). Try the latest Chrome, Edge, Safari or Firefox.'); return; }
    if (import.meta.env.DEV) Object.assign(window, { renderer: r });
    Promise.all([loadPlaces(), r.init()]).then(() => setRenderer(r), (e) => setFatal(`The map data could not be loaded. ${e instanceof Error ? e.message : e}`));
  }, []);

  const { stops, look } = trip;
  // Typing a title would otherwise rebuild the scene with every letter.
  const shown = openingOf(trip), texts = useSettled(JSON.stringify({ title: shown.title, subtitle: shown.subtitle }), trip.id);
  const lookKey = JSON.stringify({ ...shown, ...(JSON.parse(texts) as Partial<Look>) });
  useEffect(() => {
    if (!renderer || exporting) return;
    setRouting(true);
    renderer.setTrip(stops, JSON.parse(lookKey) as Look).then((s) => { if (s) { setScene(s); setRouting(false); } }, (e) => { setRouting(false); setNotice({ text: `The routes could not be worked out. ${e instanceof Error ? e.message : e}`, bad: true }); });
  }, [renderer, stops, lookKey, exporting]);

  const say = useCallback((text: string, more: { bad?: boolean; undo?: () => void } = {}) => setNotice({ text, ...more }), []);
  useEffect(() => { if (notice) { const h = setTimeout(() => setNotice(null), notice.undo || notice.bad ? 9000 : 4000); return () => clearTimeout(h); } }, [notice]);

  /** The parts of a search result worth storing with the trip. */
  const keep = ({ name, cc, lat, lon, region, kind, code }: Place): Place => ({ name, cc: cc || countryAt(lon, lat), lat, lon, kind, ...(region && { region }), ...(code && { code }) });
  const replaceStop = (id: string, place: Place) => {
    const old = stops.find((s) => s.id === id);
    if (!old) return;
    // A name typed for the old place would be wrong for the new one.
    update((t) => ({ stops: t.stops.map((s) => (s.id === id ? { ...s, place: keep(place), label: undefined } : s)) }));
    say(`Changed ${stopName(old)} to ${stopName({ ...old, place, label: undefined })}.`, { undo: () => update((t) => ({ stops: t.stops.map((s) => (s.id === id ? old : s)) })) });
  };
  const moveStop = (id: string, { lat, lon, cc }: Place) => {
    const old = stops.find((s) => s.id === id);
    if (!old) return;
    update((t) => ({ stops: t.stops.map((s) => (s.id === id ? { ...s, place: { ...s.place, lat, lon, cc } } : s)) }));
    say(`Moved ${stopName(old)} to ${lat.toFixed(4)}, ${lon.toFixed(4)}.`, { undo: () => update((t) => ({ stops: t.stops.map((s) => (s.id === id ? { ...s, place: old.place } : s)) })) });
  };
  const addStop = (place: Place) => {
    update((t) => ({ stops: insert(t.stops, keep(place), t.stops.length) }));
    setTimeout(() => end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 60);
  };
  // The list makes way for the place form and for the other tabs: bring it back just as it was.
  const list = useRef<HTMLDivElement>(null), listTop = useRef(0), listShown = tab === 'route' && !draft;
  useLayoutEffect(() => { listTop.current = 0; }, [trip.id]);
  useLayoutEffect(() => { if (listShown && list.current) list.current.scrollTop = listTop.current; }, [listShown, trip.id]);

  const closeDraft = () => { setDraft(null); setTarget(null); setPicking(false); };

  const removeTrip = () => {
    const at = trips.indexOf(trip), rest = trips.filter((t) => t !== trip);
    lib.setTrips(rest.length ? rest : [newTrip()]);
    if (rest.length) lib.open(rest[Math.max(0, at - 1)].id);
    say(`Deleted “${trip.name}”.`, { undo: () => { lib.setTrips((all) => [trip, ...all.filter((t) => t.stops.length || t.name !== NEW_TRIP)]); lib.open(trip.id); } });
  };
  // ---- working on several stops at once
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null), [copied, setCopied] = useState(copiedStops);
  const chosen = stops.filter((s) => selected?.has(s.id)), many = (n: number) => `${n} ${n === 1 ? 'stop' : 'stops'}`;
  useEffect(() => setSelected(null), [trip.id]);
  useEffect(() => { const f = () => setCopied(copiedStops()); addEventListener('storage', f); return () => removeEventListener('storage', f); }, []);
  /** Changes the route and offers to put it back, in the trip where it happened. */
  const change = (next: Stop[], text: string) => {
    const { id } = trip, before = stops;
    update(() => ({ stops: next }));
    say(text, { undo: () => { lib.setTrips((all) => all.map((t) => (t.id === id ? { ...t, stops: before } : t))); } });
  };
  const insertStop = (id: string, side: Side, place: Place) => {
    const at = stops.findIndex((s) => s.id === id);
    if (at < 0) return;
    const next = insert(stops, keep(place), side === 'above' ? at : at + 1);
    change(next, `Added ${stopName(next[side === 'above' ? at : at + 1])} ${side === 'above' ? 'before' : 'after'} ${stopName(stops[at])}.`);
  };
  const copyChosen = () => { if (!chosen.length) return; copyStops(chosen); setCopied(chosen); say(`Copied ${many(chosen.length)}. Paste them here or in another trip.`); };
  const removeChosen = (cut: boolean) => {
    if (!chosen.length) return;
    if (cut) { copyStops(chosen); setCopied(chosen); }
    change(stops.filter((s) => !selected!.has(s.id)), `${cut ? 'Cut' : 'Deleted'} ${many(chosen.length)}.`);
    setSelected(cut ? new Set() : null);
  };
  const pasteCopied = () => {
    if (!copied.length) return;
    const { stops: next, ids } = paste(stops, copied, selected ?? new Set());
    change(next, `Pasted ${many(copied.length)}.`);
    setSelected(ids);
  };
  const nudgeChosen = (by: -1 | 1) => { if (chosen.length) update((t) => ({ stops: nudge(t.stops, selected!, by) })); };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (tab !== 'route' || draft || exportOpen || (e.target instanceof Element && e.target.closest('input:not([type=checkbox]),select,textarea,dialog'))) return;
    const k = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (getSelection()?.toString() && (k === 'c' || k === 'x')) return; // copying text
      const run = { c: chosen.length && copyChosen, x: chosen.length && (() => removeChosen(true)), v: copied.length && pasteCopied, a: selected && (() => setSelected(new Set(stops.map((s) => s.id)))) }[k];
      if (run) { e.preventDefault(); run(); }
    } else if (!selected) return;
    else if (k === 'escape') setSelected(null);
    else if ((k === 'delete' || k === 'backspace') && chosen.length) { e.preventDefault(); removeChosen(false); }
    else if (e.altKey && (k === 'arrowup' || k === 'arrowdown')) { e.preventDefault(); nudgeChosen(k === 'arrowup' ? -1 : 1); }
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);

  const addTrip = (t = newTrip()) => { lib.setTrips((all) => [t, ...all]); lib.open(t.id); setTab('route'); };
  const save = (all: boolean) => {
    const used = new Set(stops.map((s) => `${s.place.name}|${s.place.lat}`));
    const data = toFile(all ? { trips, places } : { trips: [trip], places: places.filter((p) => used.has(`${p.name}|${p.lat}`)) });
    download(new Blob([data], { type: 'application/json' }), all ? 'traveler-backup.json' : `${fileName(trip.name)}.trip.json`);
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    try {
      const got = fromFile(await f.text()), { bundle, open } = merge({ trips, places }, got);
      lib.setTrips(bundle.trips); lib.setPlaces(bundle.places);
      if (open) lib.open(open);
      say(got.trips.length === 1 ? `Opened “${got.trips[0].name}”.` : `Added ${got.trips.length} trips and ${got.places.length} places.`);
    } catch (e) { say(e instanceof Error ? e.message : 'This file could not be read.', { bad: true }); }
  };

  if (fatal) return <div className="splash" role="alert"><h1>Traveler</h1><p>{fatal}</p></div>;
  if (!renderer) return <div className="splash" role="status"><h1>Traveler</h1><p>Loading the map…</p></div>;
  const pinLat = parseFloat(draft?.lat ?? ''), pinLon = parseFloat(draft?.lon ?? '');

  return (
    <div className="app" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void upload(e.dataTransfer.files[0]); } }}>
      <aside inert={exporting}>
        <div className="trip">
          <div className="row">
            <select aria-label="Open trip" value={trip.id} onChange={(e) => lib.open(e.target.value)}>{trips.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <button className="icon" title="New trip" aria-label="New trip" onClick={() => addTrip()}><FilePlus2 size={17} /></button>
            <button className="icon" title="Duplicate trip" aria-label="Duplicate trip" onClick={() => addTrip({ ...structuredClone(trip), id: uid(), name: `${trip.name} copy`, updated: Date.now() })}><Copy size={16} /></button>
            <button className="icon danger" title="Delete trip" aria-label="Delete trip" onClick={removeTrip}><Trash2 size={16} /></button>
          </div>
          <input className="title" aria-label="Trip name" value={trip.name} maxLength={80} onChange={(e) => update(() => ({ name: e.target.value }))} />
          <div className="row files">
            <button className="soft" onClick={() => save(false)}><Download size={14} />Download</button>
            <button className="soft" onClick={() => file.current?.click()}><Upload size={14} />Upload</button>
            <button className="soft" onClick={() => save(true)} title="All trips and your own places in one file"><FolderDown size={14} />Back up all</button>
            <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
          {lib.saveError && <p className="error" role="alert">{lib.saveError}</p>}
        </div>
        {draft ? (
          <div className="scroll"><PlaceDialog draft={draft} purpose={target?.purpose ?? 'new'} picking={picking} onDraft={setDraft} onPickMap={() => setPicking(!picking)} onClose={closeDraft}
            onSave={(p, add) => { if (target?.purpose === 'move') { moveStop(target.stop, p); closeDraft(); return; } lib.setPlaces((all) => (all.some((x) => x.id === p.id) ? all.map((x) => (x.id === p.id ? p : x)) : [...all, p])); if (add && target?.side) { insertStop(target.stop, target.side, p); closeDraft(); return; } if (add && target) { replaceStop(target.stop, p); setTab('route'); closeDraft(); return; } if (add) { addStop(p); setTab('route'); } closeDraft(); say(add ? `Added ${p.name} to the trip.` : `Saved ${p.name}. Find it by name in the search.`); }} /></div>
        ) : (
          <>
            <nav role="tablist">{([['route', 'Route'], ['look', 'Look'], ['places', 'My places']] as const).map(([id, name]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{name}</button>)}</nav>
            <div className="scroll" ref={list} onScroll={(e) => { if (listShown) listTop.current = e.currentTarget.scrollTop; }}>
              {tab === 'route' && (
                <>
                  {!stops.length && <p className="hint">Where does the trip start? Search for a city, an airport code like CPH, or paste coordinates.</p>}
                  {(stops.length > 0 || copied.length > 0) && (
                    <div className="bar">
                      <span>{selected ? (chosen.length ? `${many(chosen.length)} selected` : 'Tick the stops to work on') : many(stops.length)}</span>
                      {selected && <button className="link" onClick={() => setSelected(new Set(chosen.length === stops.length ? [] : stops.map((s) => s.id)))}>{chosen.length === stops.length ? 'None' : 'All'}</button>}
                      {!selected && copied.length > 0 && <button className="soft" title="Paste the copied stops at the end" onClick={pasteCopied}><ClipboardPaste size={14} />Paste {copied.length}</button>}
                      {stops.length > 0 && <button className={selected ? 'soft on' : 'soft'} aria-pressed={!!selected} onClick={() => setSelected(selected ? null : new Set())}><ListChecks size={14} />{selected ? 'Done' : 'Select'}</button>}
                    </div>
                  )}
                  <StopList stops={stops} selected={selected} onSelect={setSelected} legs={scene?.legs ?? null} look={look} custom={places} onReplace={replaceStop} onCreate={(d, id) => { setTarget({ stop: id, purpose: 'replace' }); setDraft(draftOf(d)); }}
                    onInsert={insertStop} onInsertNew={(d, id, side) => { setTarget({ stop: id, purpose: 'new', side }); setDraft(draftOf(d)); }}
                    onMove={(s) => { setTarget({ stop: s.id, purpose: 'move' }); setDraft({ ...draftOf({ lat: s.place.lat, lon: s.place.lon, cc: s.place.cc }), name: stopName(s), auto: true }); setPicking(true); }} onChange={(s) => update(() => ({ stops: s }))}
                    onSeek={(i) => { const tl = scene?.timeline; if (tl && tl.arrive[i] !== undefined) stage.current?.seek(tl.arrive[i] + 0.3); }} />
                  <div ref={end} className="tail" />
                </>
              )}
              {tab === 'look' && <LookPanel look={look} tripName={trip.name === NEW_TRIP ? '' : trip.name} onShowOpening={() => stage.current?.seek(0)} onChange={(l) => update((t) => ({ look: { ...t.look, ...l } }))} />}
              {tab === 'places' && (
                <div className="mine">
                  {!places.length && <p className="hint">Places you add yourself, like a cabin, a trailhead or a campsite, are kept here and show up in the search.</p>}
                  {places.map((p) => (
                    <div className="stop" key={p.id}><Flag cc={p.cc} /><button className="name" onClick={() => { addStop(p); setTab('route'); }} title="Add to the trip"><b>{p.name}</b><small>{p.lat.toFixed(4)}, {p.lon.toFixed(4)}</small></button>
                      <button className="icon" aria-label={`Edit ${p.name}`} onClick={() => setDraft(draftOf(p))}><Pencil size={15} /></button>
                      <button className="icon danger" aria-label={`Delete ${p.name}`} onClick={() => { lib.setPlaces((all) => all.filter((x) => x.id !== p.id)); say(`Deleted ${p.name}.`, { undo: () => lib.setPlaces((all) => [...all, p]) }); }}><Trash2 size={15} /></button></div>
                  ))}
                  <button className="soft wide" onClick={() => setDraft(draftOf({}))}>Add a place</button>
                </div>
              )}
            </div>
            {tab === 'route' && selected && (
              <div className="actions" role="toolbar" aria-label="Selected stops">
                <button disabled={!chosen.length || selected.has(stops[0].id) && chosen.every((s, i) => s === stops[i])} onClick={() => nudgeChosen(-1)}><ArrowUp size={17} />Up</button>
                <button disabled={!chosen.length || selected.has(stops[stops.length - 1].id) && chosen.every((s, i) => s === stops[stops.length - chosen.length + i])} onClick={() => nudgeChosen(1)}><ArrowDown size={17} />Down</button>
                <button disabled={!chosen.length} onClick={copyChosen}><Copy size={16} />Copy</button>
                <button disabled={!chosen.length} onClick={() => removeChosen(true)}><Scissors size={16} />Cut</button>
                <button disabled={!copied.length} title={chosen.length ? 'Paste after the last selected stop' : 'Paste at the end'} onClick={pasteCopied}><ClipboardPaste size={16} />Paste</button>
                <button disabled={!chosen.length} className="danger" onClick={() => removeChosen(false)}><Trash2 size={16} />Delete</button>
              </div>
            )}
            {tab === 'route' && !selected && <div className="add"><PlaceSearch custom={places} placeholder={stops.length ? 'Add the next stop' : 'Add the first stop'} onPick={addStop} onCreate={(d) => setDraft(draftOf(d))} /></div>}
          </>
        )}
        <footer>
          <span>{CREDIT.replace(/\s+·\s+/g, ' · ')} · OurAirports{import.meta.env.PROD && <> · <a href={`${import.meta.env.BASE_URL}third-party-licenses.txt`} target="_blank" rel="noopener noreferrer">Licences</a></>}</span>
          <a className="icon" href={REPO} target="_blank" rel="noopener noreferrer" title="Source code on GitHub" aria-label="Source code on GitHub"><GitHubMark /></a>
        </footer>
      </aside>
      <Stage ref={stage} renderer={renderer} look={look} scene={scene} routing={routing} exporting={exporting}
        pick={picking && draft ? { at: Number.isFinite(pinLat) && Number.isFinite(pinLon) ? [pinLon, pinLat] : null, onPick: ([lon, lat]) => setDraft((d) => d && { ...draftOf({ lat, lon }), id: d.id, name: d.name, cc: countryAt(lon, lat) || (target?.purpose === 'move' ? d.cc : '') }) } : null} />
      <button className="primary go" disabled={stops.length < 1 || routing || picking} onClick={() => { stage.current?.pause(); setExportOpen(true); }}><Film size={16} />Export</button>
      {exportOpen && <ExportDialog trip={trip} renderer={renderer} onBusy={setExporting} onClose={() => setExportOpen(false)} />}
      {notice && <div className={`toast${notice.bad ? ' bad' : ''}`} role={notice.bad ? 'alert' : 'status'}>{notice.text}{notice.undo && <button className="link" onClick={() => { notice.undo!(); setNotice(null); }}>Undo</button>}</div>}
    </div>
  );
}
