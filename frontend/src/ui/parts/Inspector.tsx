// Inspectorul: editare manuală, fără AI. Fiecare schimbare e un PATCH pe componentă,
// cu versiunea așteptată; backendul validează și întoarce snapshotul nou.

import { useEffect, useMemo, useState } from 'react';
import { capabilities } from '../../api';
import { useApp } from '../../state/store';
import { patchComponent, select } from '../../state/actions';
import { dims, findPart, outlineSize } from '../../lib/model';
import { cm } from '../../lib/room';
import { templateOf } from '../../lib/templates';
import { Swatch } from './Swatch';

// Limitele șablonului piesei (pat, noptieră, dulap...), aceleași ca în validarea din backend.
const limitsOf = (kind: string) => templateOf(kind).limits;

export function Inspector() {
  const selection = useApp((s) => s.selection);
  const snapshot = useApp((s) => s.snapshot);
  const materials = useApp((s) => s.materials);
  const busy = useApp((s) => s.busy);
  const found = useMemo(() => (selection.length ? findPart(snapshot, selection[0]) : null), [selection, snapshot]);
  const issues = useMemo(() => {
    if (!snapshot || !found) return [];
    const ids = new Set([found.furniture.id, ...found.furniture.components.map((c) => c.id)]);
    return snapshot.validation.issues.filter((i) => i.component_ids.some((id) => ids.has(id)));
  }, [snapshot, found]);

  if (!found) return null;
  const f = found.furniture;
  const c = found.component;
  const boards = Object.values(materials).filter((m) => m.kind === 'board');
  const currentMat = c ? c.material_id : f.components.find((x) => x.type === 'side')?.material_id;

  return (
    <aside className="inspector glass" aria-label="Proprietăți">
      <header className="inspector__head">
        <div>
          <h3>{c ? (c.label ?? c.type) : (f.label ?? 'Corp')}</h3>
          <p className="muted small">{c ? `din ${f.label ?? 'corp'} · ${cm(outlineSize(c).w)} × ${cm(outlineSize(c).h)}` : 'tot corpul'}</p>
        </div>
        <button type="button" className="icon-btn" aria-label="Închide" onClick={() => select(null)}>
          ×
        </button>
      </header>

      {!c && <Dimensions key={f.id + (snapshot?.version_id ?? '')} furnitureId={f.id} />}

      <section className="inspector__sec">
        <h4>{c ? 'Material pentru piesă' : 'Material corp și uși'}</h4>
        <div className="materials materials--grid" role="radiogroup" aria-label="Material">
          {boards.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={currentMat === m.id}
              className={`mat ${currentMat === m.id ? 'is-on' : ''}`}
              disabled={busy}
              title={m.note}
              onClick={() => currentMat !== m.id && void patchComponent(c?.id ?? f.id, { material_id: m.id }, `${m.name}`)}
            >
              <Swatch m={m} size="sm" />
              <span>{m.name}</span>
            </button>
          ))}
        </div>
      </section>

      {!c && (capabilities.rotate || capabilities.move) && (
        <section className="inspector__sec row-gap">
          {capabilities.rotate && (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={busy}
              onClick={() => void patchComponent(f.id, { rotation_rad: [0, f.rotation_rad[1] + Math.PI / 2, 0] }, `${f.label ?? 'Corpul'} rotit`)}
            >
              Rotește 90°
            </button>
          )}
          {capabilities.move && <span className="muted small">Trage corpul în scenă ca să-l muți; se lipește de perete.</span>}
        </section>
      )}

      {issues.length > 0 && (
        <section className="inspector__sec">
          <h4>De rezolvat</h4>
          <ul className="issues">
            {issues.map((i) => (
              <li key={i.code + i.message} className={i.severity === 'error' ? 'is-error' : 'is-warn'}>
                {i.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

function Dimensions({ furnitureId }: { furnitureId: string }) {
  const f = useApp((s) => s.snapshot?.furniture.find((x) => x.id === furnitureId));
  const busy = useApp((s) => s.busy);
  const base = f ? dims(f) : { width: 0, height: 0, depth: 0 };
  const [v, setV] = useState(base);
  useEffect(() => () => void useApp.setState({ preview: null }), []);
  if (!f) return null;

  const live = (k: 'width' | 'height' | 'depth', val: number) => {
    const next = { ...v, [k]: val };
    setV(next);
    useApp.setState({ preview: { furnitureId, scale: [next.width / base.width, next.height / base.height, next.depth / base.depth] } });
  };
  const commit = (k: 'width' | 'height' | 'depth') => {
    if (Math.round(v[k]) === Math.round(base[k])) return useApp.setState({ preview: null });
    const key = `${k}_mm` as const;
    void patchComponent(furnitureId, { [key]: Math.round(v[k]) }, `${f.label ?? 'Corpul'}: ${k === 'width' ? 'lățime' : k === 'height' ? 'înălțime' : 'adâncime'} ${cm(v[k])}`);
  };

  const rows: { k: 'width' | 'height' | 'depth'; label: string }[] = [
    { k: 'width', label: f.type === 'bed' ? 'Lățime cadru' : 'Lățime' },
    { k: 'height', label: f.type === 'bed' ? 'Înălțime tăblie' : 'Înălțime' },
    { k: 'depth', label: f.type === 'bed' ? 'Lungime cadru' : 'Adâncime' },
  ];
  return (
    <section className="inspector__sec">
      <h4>Dimensiuni</h4>
      {rows.map(({ k, label }) => (
        <label key={k} className="slider">
          <span className="slider__top">
            <span>{label}</span>
            <b>{cm(v[k])}</b>
          </span>
          <input
            type="range"
            min={limitsOf(f.type)[k][0]}
            max={limitsOf(f.type)[k][1]}
            step={10}
            value={v[k]}
            disabled={busy}
            onChange={(e) => live(k, Number(e.target.value))}
            onPointerUp={() => commit(k)}
            onKeyUp={(e) => (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') && commit(k)}
          />
        </label>
      ))}
    </section>
  );
}
