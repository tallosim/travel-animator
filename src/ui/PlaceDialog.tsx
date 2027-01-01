import { MapPin, X } from 'lucide-react';
import { useState } from 'react';
import { countries, countryAt, parseCoords } from '../data/places';
import type { CustomPlace } from '../types';
import { uid } from '../store';

export interface Draft { id?: string; name: string; cc: string; lat: string; lon: string; auto: boolean }
export const draftOf = (p: Partial<CustomPlace>): Draft => ({
  id: p.id, name: p.name ?? '', lat: p.lat?.toFixed(5) ?? '', lon: p.lon?.toFixed(5) ?? '',
  cc: p.cc ?? (p.lat !== undefined && p.lon !== undefined ? countryAt(p.lon, p.lat) : ''), auto: p.cc === undefined,
});

/** new: a place for the trip; replace: one for an existing stop; move: only that stop's coordinates. */
export type Purpose = 'new' | 'replace' | 'move';
interface Props { draft: Draft; purpose: Purpose; picking: boolean; onDraft(d: Draft): void; onPickMap(): void; onSave(p: CustomPlace, add: boolean): void; onClose(): void }

/** Sits beside the map (not over it), so a point can be picked while it is open. */
export function PlaceDialog({ draft: d, purpose, picking, onDraft, onPickMap, onSave, onClose }: Props) {
  const [tried, setTried] = useState(false), moving = purpose === 'move';
  const lat = parseFloat(d.lat), lon = parseFloat(d.lon);
  const badName = !d.name.trim(), badLat = !(Math.abs(lat) <= 90), badLon = !(Math.abs(lon) <= 180);
  const coords = (c: Partial<Draft>) => {
    // A pair copied from a maps app can be pasted into either field.
    const pair = parseCoords(c.lat ?? c.lon ?? '');
    const n = { ...d, ...c, ...(pair && { lat: String(pair.lat), lon: String(pair.lon) }) }, y = parseFloat(n.lat), x = parseFloat(n.lon);
    onDraft(n.auto && Math.abs(y) <= 90 && Math.abs(x) <= 180 ? { ...n, cc: countryAt(x, y) || (moving ? d.cc : '') } : n);
  };
  const save = (add: boolean) => {
    setTried(true);
    if (!badName && !badLat && !badLon) onSave({ id: d.id ?? uid(), kind: 'custom', name: d.name.trim(), cc: d.cc, lat, lon }, add);
  };
  const names = [...countries].map(([cc, c]) => [cc, c.name] as const).sort((a, b) => a[1].localeCompare(b[1]));
  return (
    <form className="place" onSubmit={(e) => { e.preventDefault(); save(!d.id); }} aria-label={moving ? `Change the coordinates of ${d.name}` : d.id ? 'Edit place' : 'Add your own place'}>
      <header><h2>{moving ? `Coordinates of ${d.name}` : d.id ? 'Edit place' : 'Add your own place'}</h2><button type="button" className="icon" aria-label="Close" onClick={onClose}><X size={17} /></button></header>
      {moving && <p className="hint">Only this stop moves. It keeps its name and the way you get there.</p>}
      {!moving && <label className="field">Name<input autoFocus value={d.name} maxLength={80} placeholder="Grandma's cabin" onChange={(e) => onDraft({ ...d, name: e.target.value })} aria-invalid={tried && badName} />{tried && badName && <em>Give the place a name.</em>}</label>}
      <button type="button" className={`soft wide${picking ? ' on' : ''}`} onClick={onPickMap}><MapPin size={15} />{picking ? 'Click the map to set the spot' : 'Pick on the map'}</button>
      <div className="row">
        <label className="field">Latitude<input inputMode="decimal" value={d.lat} placeholder="47.49790" onChange={(e) => coords({ lat: e.target.value })} aria-invalid={tried && badLat} />{tried && badLat && <em>−90 to 90</em>}</label>
        <label className="field">Longitude<input inputMode="decimal" value={d.lon} placeholder="19.04020" onChange={(e) => coords({ lon: e.target.value })} aria-invalid={tried && badLon} />{tried && badLon && <em>−180 to 180</em>}</label>
      </div>
      <label className="field">Country<select value={d.cc} onChange={(e) => onDraft({ ...d, cc: e.target.value, auto: false })}><option value="">None</option>{names.map(([cc, n]) => <option key={cc} value={cc}>{n}</option>)}</select></label>
      <div className="row">
        {moving ? <button className="primary">Move the stop</button> : d.id ? <button className="primary">Save</button> : <><button className="primary">{purpose === 'replace' ? 'Use for this stop' : 'Add to trip'}</button><button type="button" className="soft" onClick={() => save(false)}>Only save it</button></>}
      </div>
    </form>
  );
}
