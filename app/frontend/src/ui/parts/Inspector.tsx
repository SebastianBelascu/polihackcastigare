// Inspectorul: editare manuală, fără AI. Fiecare schimbare e un PATCH pe componentă,
// cu versiunea așteptată; backendul validează și întoarce snapshotul nou.

import { useEffect, useMemo, useState } from 'react';
import { api, capabilities } from '../../api';
import { useApp } from '../../state/store';
import { patchComponent, rotateFurniture, select } from '../../state/actions';
import { dims, findPart, outlineSize } from '../../lib/model';
import { cm, rotationForWall, walls } from '../../lib/room';
import type { Furniture, FurnitureOptions, Vec3 } from '../../contract/snapshot';
import { templateOf } from '../../lib/templates';
import { lei, ROUNDABLE, useCatalogParts } from '../../lib/catalogParts';
import { Swatch } from './Swatch';
import { RemoveButton } from './PieceTools';

// Limitele șablonului piesei (pat, noptieră, dulap...), aceleași ca în validarea din backend.
const limitsOf = (kind: string) => templateOf(kind).limits;
/** Piese a căror mărime vine din module sau piese, nu din trei cote. */
const FROM_PARTS = new Set(['custom', 'kitchen', 'modular']);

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

  const outline = snapshot?.room.geometry?.outline_mm;
  const roomWalls = outline ? walls(outline) : [];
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

      {!c && !FROM_PARTS.has(f.type) && <Dimensions key={f.id + (snapshot?.version_id ?? '')} furnitureId={f.id} />}

      {!c && (f.type === 'kitchen' || f.type === 'modular') && (
        <section className="inspector__sec">
          <p className="muted small">
            {f.type === 'kitchen'
              ? 'Bucătăria e făcută din module (corpuri jos, coloane, suspendate, nișă). Cere din chat module în plus sau mai late (de exemplu „pune sertare în loc de corpul cu uși”); aici schimbi materialele și finisajele.'
              : 'Sistemul e făcut din segmente care se continuă: capăt stânga, mijloace, capăt dreapta sau colț. Cere din chat un segment în plus, altă lățime sau continuarea pe colț; aici schimbi materialele și finisajele.'}
          </p>
        </section>
      )}

      {!c && f.type === 'custom' && (
        <section className="inspector__sec">
          <p className="muted small">
            Corp compus din {f.components.length} piese. Cere din chat modificări de formă sau dimensiuni (de exemplu „mută polița mai sus”); aici schimbi materialul, locul și rotirea.
          </p>
        </section>
      )}

      {!c && f.options?.columns != null && COLUMN_TYPES.has(f.type) && <Compartments key={f.id} f={f} busy={busy} />}

      {!c && f.options && f.type !== 'custom' && <Finishes key={f.id + (snapshot?.version_id ?? '')} f={f} busy={busy} />}

      {c && (c.kind ?? 'board') !== 'board' ? (
        <section className="inspector__sec">
          <p className="muted small">
            {c.kind === 'appliance'
              ? 'Loc rezervat pentru aparatul tău. Nu intră în preț.'
              : 'Piesă gata făcută din catalog. Prețul ei apare la accesorii în ofertă.'}
          </p>
        </section>
      ) : (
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
      )}

      {!c && (capabilities.rotate || capabilities.move) && (
        <section className="inspector__sec row-gap">
          {capabilities.rotate && (
            <>
              {roomWalls.length > 0 && (
                <label className="field">
                  <span>Lipește de peretele</span>
                  <select
                    value=""
                    disabled={busy}
                    onChange={(e) => {
                      const w = roomWalls[Number(e.target.value)];
                      if (!w) return;
                      // spatele pe perete, la mijlocul lui; validarea din backend decide dacă încape
                      const d = dims(f);
                      const rot = rotationForWall(w);
                      const along = Math.max(d.width / 2, Math.min(w.length / 2, w.length - d.width / 2));
                      const back = [w.a[0] + w.dir[0] * along, w.a[1] + w.dir[1] * along];
                      const origin: Vec3 = [Math.round(back[0] - Math.cos(rot) * d.width / 2), 0, Math.round(back[1] + Math.sin(rot) * d.width / 2)];
                      void patchComponent(f.id, { position_mm: origin, rotation_rad: [0, rot, 0] }, `${f.label ?? 'Corpul'} mutat pe peretele ${w.index + 1}`);
                    }}
                  >
                    <option value="" disabled>
                      Alege peretele…
                    </option>
                    {roomWalls.map((w) => (
                      <option key={w.index} value={w.index}>
                        Peretele {w.index + 1} · {Math.round(w.length / 10)} cm
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="row-gap">
                {[-15, 15, 90].map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={busy}
                    onClick={() => void rotateFurniture(f, deg)}
                  >
                    {deg > 0 ? `Rotește +${deg}°` : `Rotește ${deg}°`}
                  </button>
                ))}
              </div>
            </>
          )}
          {capabilities.move && <span className="muted small">Trage corpul în scenă ca să-l muți; se lipește de perete.</span>}
        </section>
      )}

      {!c && api.removeFurniture && (
        <section className="inspector__sec">
          <RemoveButton f={f} busy={busy} />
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

// Piesele care se pot împărți în coloane cu separatoare verticale (ca în backend, templates.COLUMN_TYPES).
const COLUMN_TYPES = new Set(['bookcase', 'tv_unit', 'wardrobe']);
const BOARD_MM = 18;
const MIN_COLUMN_MM = 150;
const MAX_COLUMNS = 6;

/** Compartimente: câte coloane, câte polițe în fiecare, care e mai lată. Desenul e frontul
 *  piesei; clic pe o coloană ca s-o alegi. Fiecare schimbare regenerează corpul în backend. */
function Compartments({ f, busy }: { f: Furniture; busy: boolean }) {
  const o = f.options!;
  const n = o.columns ?? 1;
  const shelves = o.column_shelves?.length === n ? o.column_shelves : Array<number>(n).fill(0);
  const weights = o.column_widths_mm?.length === n ? o.column_widths_mm : Array<number>(n).fill(1);
  const [sel, setSel] = useState(0);
  const col = Math.min(sel, n - 1);
  const d = dims(f);
  const maxShelves = templateOf(f.type).shelves[1];
  const inner = (k: number) => d.width - 2 * BOARD_MM - (k - 1) * BOARD_MM;
  const fits = (k: number) => inner(k) / k >= MIN_COLUMN_MM;
  const name = f.label ?? 'Corpul';
  const total = weights.reduce((a, b) => a + b, 0);
  const widthOf = (k: number, w = weights) => (inner(n) * w[k]) / w.reduce((a, b) => a + b, 0);
  const send = (options: Partial<FurnitureOptions>, label: string) => void patchComponent(f.id, { options }, `${name}: ${label}`);

  const setCount = (k: number) => {
    if (k < 1 || k > MAX_COLUMNS || !fits(k)) return;
    const next = Array.from({ length: k }, (_, i) => shelves[Math.min(i, n - 1)]);
    setSel(Math.min(col, k - 1));
    send({ columns: k, column_shelves: next, column_widths_mm: [] }, `${k} ${k === 1 ? 'coloană' : 'coloane'}`);
  };
  const setShelves = (v: number) => {
    if (v < 0 || v > maxShelves) return;
    send({ columns: n, column_shelves: shelves.map((s, i) => (i === col ? v : s)), column_widths_mm: weights }, `coloana ${col + 1} cu ${v} ${v === 1 ? 'poliță' : 'polițe'}`);
  };
  const grow = (step: number) => {
    const next = weights.map((w, i) => (i === col ? Math.round((w + step) * 100) / 100 : w));
    if (next[col] < 0.5 || next[col] > 3 || widthOf(col, next) < MIN_COLUMN_MM) return;
    if (next.some((_, i) => widthOf(i, next) < MIN_COLUMN_MM)) return;
    send({ columns: n, column_shelves: shelves, column_widths_mm: next }, `coloana ${col + 1} ${step > 0 ? 'mai lată' : 'mai îngustă'}`);
  };
  const equal = weights.every((w) => w === weights[0]);

  return (
    <section className="inspector__sec">
      <h4>Compartimente</h4>
      <div className="cols" role="radiogroup" aria-label="Coloanele, de la stânga la dreapta">
        {shelves.map((s, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={i === col}
            aria-label={`Coloana ${i + 1}: ${s} ${s === 1 ? 'poliță' : 'polițe'}, ${cm(widthOf(i))}`}
            className={`cols__col ${i === col ? 'is-on' : ''}`}
            style={{ flexGrow: weights[i] / total }}
            onClick={() => setSel(i)}
          >
            {Array.from({ length: s }, (_, k) => (
              <i key={k} style={{ bottom: `${((k + 1) / (s + 1)) * 100}%` }} />
            ))}
          </button>
        ))}
      </div>
      <div className="cols__row">
        <span>Coloane</span>
        <span className="stepper">
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || n <= 1} onClick={() => setCount(n - 1)} aria-label="Mai puține coloane">
            −
          </button>
          <b>{n}</b>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || n >= MAX_COLUMNS || !fits(n + 1)} onClick={() => setCount(n + 1)} aria-label="Mai multe coloane">
            +
          </button>
        </span>
      </div>
      <div className="cols__row">
        <span>
          Polițe în coloana {col + 1} <span className="muted small">· {cm(widthOf(col))}</span>
        </span>
        <span className="stepper">
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || shelves[col] <= 0} onClick={() => setShelves(shelves[col] - 1)} aria-label="Mai puține polițe">
            −
          </button>
          <b>{shelves[col]}</b>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || shelves[col] >= maxShelves} onClick={() => setShelves(shelves[col] + 1)} aria-label="Mai multe polițe">
            +
          </button>
        </span>
      </div>
      {n > 1 && (
        <div className="row-gap">
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => grow(-0.5)}>
            Mai îngustă
          </button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => grow(0.5)}>
            Mai lată
          </button>
          {!equal && (
            <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => send({ columns: n, column_shelves: shelves, column_widths_mm: [] }, 'coloane egale')}>
              Egale
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Mâner, uși de sticlă sau cu oglindă, capăt rotunjit: accesorii cu preț din catalog. */
function Finishes({ f, busy }: { f: Furniture; busy: boolean }) {
  const parts = useCatalogParts();
  const o = f.options!;
  const [radius, setRadius] = useState(o.rounded_end?.radius_mm ?? 150);
  if (!parts) return null;
  const of = (cat: string) => parts.accessories.filter((a) => a.category === cat && a.active);
  const handles = of('handle');
  const doorParts = [...of('glass_door').map((a) => ({ a, style: 'glass' as const })), ...of('mirror').map((a) => ({ a, style: 'mirror' as const }))];
  const hasDoors = f.components.some((x) => x.type === 'door');
  const hasFronts = hasDoors || f.components.some((x) => x.type === 'drawer_front');
  const roundable = ROUNDABLE.has(f.type);
  if (!hasFronts && !roundable) return null;
  const name = f.label ?? 'Corpul';
  const set = (options: Partial<FurnitureOptions>, label: string) => void patchComponent(f.id, { options }, `${name}: ${label}`);
  const price = (minor: number, unit: 'piece' | 'm2') => `${lei(minor)}/${unit === 'm2' ? 'mp' : 'buc'}`;

  return (
    <section className="inspector__sec">
      <h4>Finisaje și accesorii</h4>
      {hasFronts && handles.length > 0 && (
        <label className="field">
          <span>Mâner</span>
          <select value={o.handle_id ?? ''} disabled={busy} onChange={(e) => set({ handle_id: e.target.value || null }, e.target.value ? 'mâner schimbat' : 'fără mânere')}>
            <option value="">Fără mâner (push-to-open)</option>
            {handles.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name} · {price(h.price_minor, h.unit)}
              </option>
            ))}
          </select>
        </label>
      )}
      {hasDoors && doorParts.length > 0 && (
        <label className="field">
          <span>Uși</span>
          <select
            value={o.door_style === 'panel' ? '' : (o.door_accessory_id ?? '')}
            disabled={busy}
            onChange={(e) => {
              const pick = doorParts.find((d) => d.a.id === e.target.value);
              set(pick ? { door_style: pick.style, door_accessory_id: pick.a.id } : { door_style: 'panel', door_accessory_id: null }, pick ? pick.a.name.toLowerCase() : 'uși din material');
            }}
          >
            <option value="">Din materialul corpului</option>
            {doorParts.map(({ a }) => (
              <option key={a.id} value={a.id}>
                {a.name} · {price(a.price_minor, a.unit)}
              </option>
            ))}
          </select>
        </label>
      )}
      {roundable && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={!!o.rounded_end}
              disabled={busy}
              onChange={(e) => set({ rounded_end: e.target.checked ? { side: 'right', radius_mm: radius } : null }, e.target.checked ? 'capăt rotunjit' : 'colțuri drepte')}
            />
            <span>Capăt rotunjit (colțul din față al blatului)</span>
          </label>
          {o.rounded_end && (
            <>
              <div className="row-gap" role="radiogroup" aria-label="Capătul rotunjit">
                {(['left', 'right'] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    role="radio"
                    aria-checked={o.rounded_end!.side === side}
                    className={`btn btn-sm ${o.rounded_end!.side === side ? 'btn-primary' : 'btn-quiet'}`}
                    disabled={busy}
                    onClick={() => o.rounded_end!.side !== side && set({ rounded_end: { side, radius_mm: o.rounded_end!.radius_mm } }, `capăt rotunjit în ${side === 'left' ? 'stânga' : 'dreapta'}`)}
                  >
                    {side === 'left' ? 'Stânga' : 'Dreapta'}
                  </button>
                ))}
              </div>
              <label className="slider">
                <span className="slider__top">
                  <span>Rază</span>
                  <b>{cm(radius)}</b>
                </span>
                <input
                  type="range"
                  min={50}
                  max={300}
                  step={10}
                  value={radius}
                  disabled={busy}
                  onChange={(e) => setRadius(Number(e.target.value))}
                  onPointerUp={() => radius !== o.rounded_end!.radius_mm && set({ rounded_end: { side: o.rounded_end!.side, radius_mm: radius } }, `rază ${cm(radius)}`)}
                  onKeyUp={(e) => e.key.startsWith('Arrow') && radius !== o.rounded_end!.radius_mm && set({ rounded_end: { side: o.rounded_end!.side, radius_mm: radius } }, `rază ${cm(radius)}`)}
                />
              </label>
            </>
          )}
        </>
      )}
    </section>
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
