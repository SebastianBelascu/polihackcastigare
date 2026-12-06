// Ctrl+K: caută orice din atelier (comenzi, clienți, materiale, secțiuni) și sari direct acolo.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Order } from '../../contract/snapshot';
import { useApp } from '../../state/store';
import { lei } from '../../lib/model';
import { STATUS, clientName, fold, laneOf, matches, shortId } from './pipeline';
import type { Section } from './Workshop';

interface Item {
  key: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette({
  onClose,
  orders,
  sections,
  onOpenOrder,
  go,
}: {
  onClose: () => void;
  orders: Order[];
  sections: { id: Section; label: string }[];
  onOpenOrder: (id: string) => void;
  go: (s: Section) => void;
}) {
  const materials = useApp((s) => s.materials);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const items = useMemo(() => {
    const out: Item[] = [];
    const f = fold(q.trim());
    const hit = (s: string) => !f || fold(s).includes(f);
    for (const s of sections) if (hit(s.label)) out.push({ key: `s-${s.id}`, group: 'Secțiuni', label: s.label, run: () => go(s.id) });
    const found = orders.filter((o) => matches(o, q)).slice(0, q ? 8 : 5);
    for (const o of found)
      out.push({
        key: `o-${o.id}`,
        group: q ? 'Comenzi' : 'Comenzi recente',
        label: `${o.title} · ${clientName(o)}`,
        hint: `${shortId(o.id)} · ${laneOf(o) === 'confirm' ? 'de confirmat' : STATUS[o.status].toLowerCase()} · ${lei(o.total_minor)}`,
        run: () => onOpenOrder(o.id),
      });
    if (f)
      for (const m of Object.values(materials).filter((m) => hit(m.name)).slice(0, 5))
        out.push({ key: `m-${m.id}`, group: 'Materiale', label: m.name, hint: 'deschide stocul', run: () => go('stoc') });
    return out;
  }, [q, orders, sections, materials, go, onOpenOrder]);

  useEffect(() => {
    list.current?.querySelector('.is-at')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const pick = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };

  let lastGroup = '';
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette glass" role="dialog" aria-label="Caută în atelier" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="palette__input"
          placeholder="Caută o comandă, un client, un material…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAt((a) => Math.min(items.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAt((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(items[at]);
            } else if (e.key === 'Escape') onClose();
          }}
          aria-activedescendant={items[at] ? `pal-${items[at].key}` : undefined}
        />
        <ul className="palette__list" ref={list} role="listbox">
          {items.map((i, n) => {
            const head = i.group !== lastGroup ? i.group : null;
            lastGroup = i.group;
            return (
              <li key={i.key} role="presentation">
                {head && <p className="palette__group">{head}</p>}
                <button
                  type="button"
                  id={`pal-${i.key}`}
                  role="option"
                  aria-selected={n === at}
                  className={n === at ? 'is-at' : ''}
                  onMouseEnter={() => setAt(n)}
                  onClick={() => pick(i)}
                >
                  <span>{i.label}</span>
                  {i.hint && <span className="muted small">{i.hint}</span>}
                </button>
              </li>
            );
          })}
          {!items.length && <li className="palette__none muted">Nimic găsit pentru „{q}”.</li>}
        </ul>
        <footer className="palette__foot muted small">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> alege
          </span>
          <span>
            <kbd>Enter</kbd> deschide
          </span>
          <span>
            <kbd>Esc</kbd> închide
          </span>
        </footer>
      </div>
    </div>
  );
}
