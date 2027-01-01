import { ArrowDown, ArrowUp, Crosshair, GripVertical, MoreHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { regionNames } from '../data/network';
import { countryName, stopName } from '../data/places';
import type { Leg } from '../engine/routes';
import type { CustomPlace, Look, Place, Stop } from '../types';
import { Flag, MODES } from './modes';
import { PlaceSearch } from './PlaceSearch';

interface Props {
  stops: Stop[]; legs: Leg[] | null; look: Look; custom: CustomPlace[];
  onChange(stops: Stop[]): void; onSeek(stop: number): void;
  /** Put this stop somewhere else, keeping its position and mode. */
  onReplace(stopId: string, place: Place): void;
  onCreate(draft: { name?: string; lat?: number; lon?: number }, stopId: string): void;
  /** Edit the exact coordinates of this stop. */
  onMove(stop: Stop): void;
}

export function StopList({ stops, legs, look, custom, onChange, onSeek, onReplace, onCreate, onMove }: Props) {
  const [openId, setOpenId] = useState<string | null>(null), [drag, setDrag] = useState<number | null>(null), [over, setOver] = useState<number | null>(null);
  const edit = (i: number, change: Partial<Stop>) => onChange(stops.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= stops.length || from === to) return;
    const next = [...stops];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  const dist = (km: number) => `${Math.round(look.units === 'mi' ? km / 1.609344 : km).toLocaleString('en').replace(/,/g, ' ')} ${look.units}`;

  return (
    <ol className="stops">
      {stops.map((s, i) => {
        const leg = legs && legs.length === stops.length - 1 ? legs[i - 1] : undefined, open = openId === s.id;
        const direct = leg?.source === 'line' && s.mode !== 'hike' && leg.km > 1;
        return (
          <li key={s.id} className={over === i && drag !== null && drag !== i ? (drag < i ? 'drop-after' : 'drop-before') : undefined}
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
            <div className={`stop${open ? ' open' : ''}${s.via ? ' via' : ''}`} draggable={!open} onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { setDrag(null); setOver(null); }}>
              <GripVertical size={15} className="grip" aria-hidden />
              <Flag cc={s.place.cc} />
              <button className="name" onClick={() => onSeek(i)} title="Show this stop">
                <b>{stopName(s)}</b>
                <small>{s.place.kind === 'airport' ? `${s.place.code} · ` : ''}{s.via ? 'Pass through' : countryName(s.place.cc) || `${s.place.lat.toFixed(3)}, ${s.place.lon.toFixed(3)}`}</small>
              </button>
              <button className="icon" aria-label={`Options for ${s.place.name}`} aria-expanded={open} onClick={() => setOpenId(open ? null : s.id)}><MoreHorizontal size={17} /></button>
              <button className="icon danger" aria-label={`Remove ${s.place.name}`} onClick={() => onChange(stops.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
            </div>
            {open && (
              <div className="options">
                <div className="field">Change the place<PlaceSearch below custom={custom} placeholder="Search for a different place" onPick={(p) => onReplace(s.id, p)} onCreate={(d) => onCreate(d, s.id)} /></div>
                <button className="soft" onClick={() => onMove(s)}><Crosshair size={14} />Change the coordinates<small>{s.place.lat.toFixed(3)}, {s.place.lon.toFixed(3)}</small></button>
                <label className="field">Name in the video<input value={s.label ?? ''} placeholder={stopName({ ...s, label: undefined })} maxLength={80} onChange={(e) => edit(i, { label: e.target.value || undefined })} /></label>
                <label className="check"><input type="checkbox" checked={!!s.via} disabled={i === 0 || i === stops.length - 1} onChange={(e) => edit(i, { via: e.target.checked || undefined })} /><span>Pass through without stopping<small>Bends the route here. Not named or counted.</small></span></label>
                <div className="row">
                  <button className="soft" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={14} />Move up</button>
                  <button className="soft" disabled={i === stops.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} />Move down</button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
