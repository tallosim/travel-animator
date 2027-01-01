import { ArrowDown, ArrowUp, Check, Crosshair, GripVertical, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { regionNames } from '../data/network';
import { countryName, stopName } from '../data/places';
import type { Leg } from '../engine/routes';
import { moveTo, passes, range, type Side } from '../stops';
import type { CustomPlace, Look, Place, Stop } from '../types';
import { Flag, MODES } from './modes';
import { PlaceSearch } from './PlaceSearch';

interface Props {
  stops: Stop[]; legs: Leg[] | null; look: Look; custom: CustomPlace[];
  onChange(stops: Stop[]): void; onSeek(stop: number): void;
  /** Put this stop somewhere else, keeping its position and mode. */
  onReplace(stopId: string, place: Place): void;
  onCreate(draft: { name?: string; lat?: number; lon?: number }, stopId: string): void;
  /** Add a place right above or below this stop; onInsertNew for one that has to be created first. */
  onInsert(stopId: string, side: Side, place: Place): void;
  onInsertNew(draft: { name?: string; lat?: number; lon?: number }, stopId: string, side: Side): void;
  /** Edit the exact coordinates of this stop. */
  onMove(stop: Stop): void;
  /** Chosen stops while selecting, else null. */
  selected: ReadonlySet<string> | null;
  onSelect(ids: ReadonlySet<string>): void;
}

/** Brings a new field into view when it appears, and only then. Stable, so that redrawing does not repeat it. */
const showOnce = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });

export function StopList({ stops, legs, look, custom, onChange, onSeek, onReplace, onCreate, onInsert, onInsertNew, onMove, selected, onSelect }: Props) {
  const [openId, setOpenId] = useState<string | null>(null), [drag, setDrag] = useState<number | null>(null), [over, setOver] = useState<number | null>(null);
  const edit = (i: number, change: Partial<Stop>) => onChange(stops.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const [adding, setAdding] = useState<{ id: string; side: Side } | null>(null);
  const anchor = useRef<string | null>(null); // where a Shift-click range starts
  /** The stops that move when stop i is dragged: the whole selection if it is part of it. */
  const group = (i: number): ReadonlySet<string> => (selected?.has(stops[i].id) ? selected : new Set([stops[i].id]));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= stops.length || from === to) return;
    const ids = group(from);
    if (!ids.has(stops[to].id)) onChange(moveTo(stops, ids, to > from ? to + 1 : to));
  };
  const toggle = (id: string, e: { shiftKey: boolean }) => {
    const next = new Set(selected);
    if (e.shiftKey && anchor.current) range(stops, anchor.current, id).forEach((x) => next.add(x));
    else { if (!next.delete(id)) next.add(id); anchor.current = id; }
    onSelect(next);
  };
  const dist = (km: number) => `${Math.round(look.units === 'mi' ? km / 1.609344 : km).toLocaleString('en').replace(/,/g, ' ')} ${look.units}`;

  /** Search field at the spot where the new stop will go. */
  const addField = (s: Stop, side: Side) => adding?.id === s.id && adding.side === side && !selected && (
    <div className={`insert ${side}`} ref={showOnce}>
      <PlaceSearch below autoFocus custom={custom} placeholder={`Add a stop ${side === 'above' ? 'before' : 'after'} ${stopName(s)}`}
        onPick={(p) => { setAdding(null); onInsert(s.id, side, p); }} onCreate={(d) => { setAdding(null); onInsertNew(d, s.id, side); }}
        // Switching to another app, say to copy coordinates, also takes the focus away: stay open then.
        onCancel={() => { if (document.hasFocus()) setAdding(null); }} />
    </div>
  );

  return (
    <ol className="stops">
      {stops.map((s, i) => {
        const leg = legs && legs.length === stops.length - 1 ? legs[i - 1] : undefined, via = passes(stops, i), chosen = !!selected?.has(s.id), open = !selected && openId === s.id, moving = drag !== null && group(drag).has(s.id);
        const direct = leg?.source === 'line' && s.mode !== 'hike' && leg.km > 1;
        return (
          <li key={s.id} className={over === i && drag !== null && !moving ? (drag < i ? 'drop-after' : 'drop-before') : undefined}
            onDragOver={(e) => { if (drag !== null) { e.preventDefault(); setOver(i); } }} onDrop={(e) => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null); }}>
            {i > 0 && (
              <div className="leg">
                <div className="modes" role="radiogroup" aria-label={`How you got to ${s.place.name}`}>
                  {MODES.map(({ id, label, Icon }) => (
                    <button key={id} role="radio" aria-checked={s.mode === id} aria-label={label} title={label} onClick={() => edit(i, { mode: id })}><Icon size={16} /></button>
                  ))}
                </div>
                <span className={direct ? 'km warn' : 'km'} title={direct ? `No mapped route here, so this leg is drawn as a direct line.${regionNames() ? ` Roads and rails cover: ${regionNames()}.` : ''}` : undefined}>
                  {leg ? dist(leg.km) : '…'}{direct && ' direct'}
                </span>
              </div>
            )}
            {addField(s, 'above')}
            <div className={`stop${open ? ' open' : ''}${via ? ' via' : ''}${chosen ? ' chosen' : ''}${moving ? ' moving' : ''}`} draggable={!open} onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { setDrag(null); setOver(null); }}>
              {selected
                ? <button className="tick" role="checkbox" aria-checked={chosen} aria-label={`Select ${stopName(s)}`} onClick={(e) => toggle(s.id, e)}>{chosen && <Check size={13} strokeWidth={3.5} />}</button>
                : <GripVertical size={15} className="grip" aria-hidden />}
              <Flag cc={s.place.cc} />
              <button className="name" onClick={(e) => (selected || e.metaKey || e.ctrlKey || e.shiftKey ? toggle(s.id, e) : onSeek(i))} title={selected ? undefined : 'Show this stop'} tabIndex={selected ? -1 : undefined}>
                <b>{stopName(s)}</b>
                <small>{s.place.kind === 'airport' ? `${s.place.code} · ` : ''}{via ? 'Pass through' : countryName(s.place.cc) || `${s.place.lat.toFixed(3)}, ${s.place.lon.toFixed(3)}`}</small>
              </button>
              {!selected && <><button className="icon" aria-label={`Options for ${s.place.name}`} aria-expanded={open} onClick={() => setOpenId(open ? null : s.id)}><MoreHorizontal size={17} /></button>
              <button className="icon danger" aria-label={`Remove ${s.place.name}`} onClick={() => onChange(stops.filter((_, j) => j !== i))}><Trash2 size={15} /></button></>}
            </div>
            {open && (
              <div className="options">
                <div className="row">
                  <button className="soft" onClick={() => { setOpenId(null); setAdding({ id: s.id, side: 'above' }); }}><Plus size={14} />Add above</button>
                  <button className="soft" onClick={() => { setOpenId(null); setAdding({ id: s.id, side: 'below' }); }}><Plus size={14} />Add below</button>
                </div>
                <div className="field">Change the place<PlaceSearch below custom={custom} placeholder="Search for a different place" onPick={(p) => onReplace(s.id, p)} onCreate={(d) => onCreate(d, s.id)} /></div>
                <button className="soft" onClick={() => onMove(s)}><Crosshair size={14} />Change the coordinates<small>{s.place.lat.toFixed(3)}, {s.place.lon.toFixed(3)}</small></button>
                <label className="field">Name in the video<input value={s.label ?? ''} placeholder={stopName({ ...s, label: undefined })} maxLength={80} onChange={(e) => edit(i, { label: e.target.value || undefined })} /></label>
                <label className="check"><input type="checkbox" checked={via} disabled={i === 0 || i === stops.length - 1} onChange={(e) => edit(i, { via: e.target.checked || undefined })} /><span>Pass through without stopping<small>Bends the route here. Not named or counted.</small></span></label>
                <div className="row">
                  <button className="soft" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={14} />Move up</button>
                  <button className="soft" disabled={i === stops.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} />Move down</button>
                </div>
              </div>
            )}
            {addField(s, 'below')}
          </li>
        );
      })}
    </ol>
  );
}
