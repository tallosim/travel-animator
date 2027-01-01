import { WATERMARK } from '../engine/renderer';
import type { Aspect, Look } from '../types';

const SHAPES: { id: Aspect; label: string; w: number; h: number }[] = [
  { id: '1:1', label: 'Square', w: 20, h: 20 }, { id: '9:16', label: 'Story', w: 14, h: 25 }, { id: '4:5', label: 'Portrait', w: 18, h: 22 }, { id: '16:9', label: 'Wide', w: 28, h: 16 },
];
const COLORS = ['#2f86ff', '#ff5a5f', '#ffb020', '#2fc98a', '#b06bff', '#ffffff'];

interface Props { look: Look; /** Used as the title when none is typed. */ tripName: string; onChange(l: Partial<Look>): void; onShowOpening(): void }

export function LookPanel({ look, tripName, onChange, onShowOpening }: Props) {
  const range = (label: string, key: 'speed' | 'hold' | 'vehicleSize' | 'openingTime', min: number, max: number, step: number, unit: string) => (
    <label className="slider"><span>{label}<output>{look[key].toFixed(step < 0.1 ? 2 : 1)}{unit}</output></span>
      <input type="range" min={min} max={max} step={step} value={look[key]} onChange={(e) => onChange({ [key]: +e.target.value })} /></label>
  );
  const toggle = (label: string, key: 'highlight' | 'countryNames' | 'counter' | 'summary' | 'watermark') => (
    <label className="check"><input type="checkbox" checked={look[key]} onChange={(e) => onChange({ [key]: e.target.checked })} /><span>{label}</span></label>
  );
  const colors = (label: string, key: 'color' | 'countryColor') => (
    <fieldset><legend>{label}</legend>
      <div className="colors" role="group" aria-label={label}>
        {COLORS.map((c) => <button key={c} style={{ background: c }} aria-label={`${label} ${c}`} aria-pressed={look[key] === c} onClick={() => onChange({ [key]: c })} />)}
        <input type="color" aria-label={`Pick another ${label.toLowerCase()}`} value={look[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
      </div>
    </fieldset>
  );
  return (
    <div className="look">
      <fieldset><legend>Opening</legend>
        <label className="check"><input type="checkbox" checked={look.opening} onChange={(e) => { onChange({ opening: e.target.checked }); onShowOpening(); }} /><span>Start with a title</span></label>
        {look.opening && <>
          <label className="field">Title<input value={look.title} placeholder={tripName || 'Title'} maxLength={80} onFocus={onShowOpening} onChange={(e) => onChange({ title: e.target.value })} /></label>
          <label className="field">Subtitle<input value={look.subtitle} placeholder="Optional, for example Summer 2026" maxLength={120} onFocus={onShowOpening} onChange={(e) => onChange({ subtitle: e.target.value })} /></label>
          {range('Length', 'openingTime', 1, 10, 0.1, ' s')}
        </>}
      </fieldset>
      <fieldset><legend>Shape</legend>
        <div className="shapes" role="radiogroup" aria-label="Video shape">
          {SHAPES.map((s) => <button key={s.id} role="radio" aria-checked={look.aspect === s.id} onClick={() => onChange({ aspect: s.id })}><i style={{ width: s.w, height: s.h }} />{s.label}<small>{s.id}</small></button>)}
        </div>
      </fieldset>
      {colors('Route colour', 'color')}
      {look.highlight && colors('Country colour', 'countryColor')}
      <fieldset><legend>Water</legend>
        <div className="seg" role="radiogroup" aria-label="Water colour">{([['blue', 'Bright blue'], ['satellite', 'Satellite']] as const).map(([id, name]) => <button key={id} role="radio" aria-checked={look.water === id} onClick={() => onChange({ water: id })}>{name}</button>)}</div>
      </fieldset>
      <fieldset><legend>Pace</legend>
        {range('Speed', 'speed', 0.5, 3, 0.25, '×')}
        {range('Time at each stop', 'hold', 0, 4, 0.1, ' s')}
        {range('Vehicle size', 'vehicleSize', 0.5, 2, 0.1, '×')}
      </fieldset>
      <fieldset><legend>Show</legend>
        {toggle('Highlight countries', 'highlight')}
        {toggle('Country names', 'countryNames')}
        {toggle('Distance counter', 'counter')}
        {toggle('Totals at the end', 'summary')}
        {WATERMARK && toggle(`Watermark (${WATERMARK})`, 'watermark')}
        <div className="seg" role="radiogroup" aria-label="Units">{(['km', 'mi'] as const).map((u) => <button key={u} role="radio" aria-checked={look.units === u} onClick={() => onChange({ units: u })}>{u === 'km' ? 'Kilometres' : 'Miles'}</button>)}</div>
      </fieldset>
    </div>
  );
}
