// Inspectorul: editare manuală, fără AI. Fiecare schimbare e un PATCH pe componentă,
// cu versiunea așteptată; backendul validează și întoarce snapshotul nou.

import { useEffect, useMemo, useState } from 'react';
import { capabilities } from '../../api';
import { useApp } from '../../state/store';
import { patchComponent, select } from '../../state/actions';
import { dims, findPart, outlineSize } from '../../lib/model';
import { cm, rotationForWall, toWorld, walls } from '../../lib/room';
import type { Furniture, FurnitureOptions, Vec3 } from '../../contract/snapshot';
import { templateOf } from '../../lib/templates';
import { lei, ROUNDABLE, useCatalogParts } from '../../lib/catalogParts';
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

      {!c && <Dimensions key={f.id + (snapshot?.version_id ?? '')} furnitureId={f.id} />}

      {!c && f.options && <Finishes key={f.id + (snapshot?.version_id ?? '')} f={f} busy={busy} />}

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
                    onClick={() => {
                      // rotire în jurul centrului corpului, ca să nu „sară” prin cameră
                      const d = dims(f);
                      const next = f.rotation_rad[1] + (deg * Math.PI) / 180;
                      const center = toWorld([d.width / 2, d.depth / 2], f.position_mm, f.rotation_rad[1]);
                      const corner = toWorld([-d.width / 2, -d.depth / 2], [center[0], 0, center[1]], next);
                      void patchComponent(f.id, { position_mm: [Math.round(corner[0]), 0, Math.round(corner[1])], rotation_rad: [0, next, 0] }, `${f.label ?? 'Corpul'} rotit`);
                    }}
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
