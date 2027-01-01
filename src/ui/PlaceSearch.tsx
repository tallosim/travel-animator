import { MapPinPlus, Plane, Search, Star, Trees } from 'lucide-react';
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { countryName, loadSmall, parseCoords, search } from '../data/places';
import type { CustomPlace, Place } from '../types';
import { Flag } from './modes';

interface Props {
  custom: CustomPlace[];
  placeholder: string;
  autoFocus?: boolean;
  /** Open the list below the field where there is room, instead of always above. */
  below?: boolean;
  onPick(p: Place): void;
  /** Opens the custom place form, prefilled with what was typed. */
  onCreate(draft: { name?: string; lat?: number; lon?: number }): void;
  onCancel?(): void;
}

/** Is there space for a few results under the field, or at least more than over it? */
function roomBelow(field: HTMLElement): boolean {
  const f = field.getBoundingClientRect(), box = field.closest('.scroll')?.getBoundingClientRect();
  const under = (box?.bottom ?? innerHeight) - f.bottom, over = f.top - (box?.top ?? 0);
  return under > 190 || under > over;
}

export function PlaceSearch({ custom, placeholder, autoFocus, below, onPick, onCreate, onCancel }: Props) {
  const [text, setText] = useState(''), [active, setActive] = useState(0), [open, setOpen] = useState(false), [down, setDown] = useState(!!below);
  const query = useDeferredValue(text), list = useId(), input = useRef<HTMLInputElement>(null);
  const coords = parseCoords(query);
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    let current = true;
    if (!parseCoords(query)) void loadSmall(query).then((more) => { if (more && current) setLoaded((n) => n + 1); });
    return () => { current = false; };
  }, [query]);
  const hits = useMemo(() => (parseCoords(query) ? [] : search(query, custom, 12)), [query, custom, loaded]);
  useEffect(() => setActive(0), [query]);
  const create = () => { onCreate(coords ?? { name: text.trim() }); setText(''); setOpen(false); };
  const choose = (i: number) => { if (i < hits.length) { onPick(hits[i]); setText(''); input.current?.focus({ preventScroll: true }); } else create(); };

  return (
    <div className={down ? 'search below' : 'search'}>
      <Search size={16} aria-hidden />
      <input
        ref={input} value={text} placeholder={placeholder} autoFocus={autoFocus} spellCheck={false} role="combobox" aria-label={placeholder}
        aria-expanded={open && !!text} aria-controls={list} aria-activedescendant={text ? `${list}-${active}` : undefined}
        onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={(e) => { setOpen(true); if (below) setDown(roomBelow(e.currentTarget)); }} onBlur={() => { setOpen(false); onCancel?.(); }}
        onKeyDown={(e) => {
          const n = hits.length + 1;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % n); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active + n - 1) % n); }
          else if (e.key === 'Enter' && text.trim()) { e.preventDefault(); choose(active); }
          else if (e.key === 'Escape') { setText(''); input.current?.blur(); }
        }}
      />
      {open && text.trim() && (
        <ul id={list} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {hits.map((p, i) => (
            <li key={`${p.kind}|${p.code ?? ''}|${p.name}|${p.lat},${p.lon}`} id={`${list}-${i}`} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
              <Flag cc={p.cc} />
              <span className="grow"><b>{p.name}</b><small>{[p.near && `near ${p.near}`, p.region, countryName(p.cc)].filter(Boolean).join(', ')}</small></span>
              {p.kind === 'airport' && <span className="tag"><Plane size={11} />{p.code}</span>}
              {p.kind === 'park' && <span className="tag"><Trees size={11} />Park</span>}
              {p.kind === 'custom' && <span className="tag"><Star size={11} />Yours</span>}
            </li>
          ))}
          <li id={`${list}-${hits.length}`} role="option" aria-selected={active === hits.length} className="create" onMouseEnter={() => setActive(hits.length)} onClick={create}>
            <MapPinPlus size={17} />
            <span className="grow">{coords ? `Add a place at ${coords.lat}, ${coords.lon}` : hits.length ? 'Not listed? Add your own place' : `Add “${text.trim()}” as your own place`}</span>
          </li>
        </ul>
      )}
    </div>
  );
}
