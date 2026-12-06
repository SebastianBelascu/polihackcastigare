// Catalogul atelierului (doar admin): componentele din care se construiește mobilierul (picioare,
// plintă, blat, locuri rezervate pentru electrocasnice) și accesoriile gata făcute, cu prețuri.

import { useCallback, useEffect, useState } from 'react';
import type { AccessoryCategory, AccessoryRow, ComponentTypeRow, PartRole } from '../../contract/snapshot';
import { api } from '../../api';
import { handleError } from '../../state/actions';
import { notify, useApp } from '../../state/store';
import { lei } from '../../lib/model';

type Resource = 'component_types' | 'accessories';

export const ROLE_RO: Record<PartRole, string> = {
  leg: 'Picior',
  door: 'Ușă',
  shelf: 'Raft',
  side: 'Lateral',
  top: 'Capac',
  back: 'Spate',
  drawer_front: 'Front sertar',
  plinth: 'Plintă',
  countertop: 'Blat de bucătărie',
  appliance: 'Electrocasnic (loc rezervat)',
  kitchen_module: 'Modul de bucătărie',
  modular_family: 'Sistem modular',
  modular_segment: 'Segment modular',
  other: 'Altele',
};

export const CATEGORY_RO: Record<AccessoryCategory, string> = {
  handle: 'Mâner',
  glass_door: 'Ușă de sticlă',
  glass_panel: 'Raft sau panou de sticlă',
  mirror: 'Oglindă',
  other: 'Altele',
};

const APPLIANCE_BLUE = '#A9C8E8';

interface Form {
  id: string | null;
  name: string;
  key: string;
  role: PartRole;
  category: AccessoryCategory;
  unit: 'piece' | 'm2';
  w: number;
  h: number;
  d: number;
  color: string;
  opacity: number;
  price: string; // lei, text ca să poată fi gol
  material_id: string;
  manufacturer: string;
  active: boolean;
}

const blank = (resource: Resource): Form => ({
  id: null,
  name: '',
  key: '',
  role: 'appliance',
  category: 'handle',
  unit: 'piece',
  w: 600,
  h: 600,
  d: 560,
  color: resource === 'component_types' ? APPLIANCE_BLUE : '#2E2E2C',
  opacity: 1,
  price: '',
  material_id: '',
  manufacturer: '',
  active: true,
});

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);

export function CatalogPanel() {
  const materials = useApp((s) => s.materials);
  const [resource, setResource] = useState<Resource>('component_types');
  const [rows, setRows] = useState<(ComponentTypeRow | AccessoryRow)[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows((await api.adminCatalog?.(resource)) ?? []);
    } catch (e) {
      handleError(e, 'Catalogul nu s-a încărcat.');
    }
  }, [resource]);
  useEffect(() => void load(), [load]);

  const edit = (r: ComponentTypeRow | AccessoryRow) => {
    if ('role' in r)
      setForm({ ...blank(resource), id: r.id, name: r.name, key: r.key, role: r.role, w: r.width_mm, h: r.height_mm, d: r.depth_mm, color: r.color_hex ?? '#cccccc', price: r.price_minor == null ? '' : String(r.price_minor / 100), material_id: r.material_id ?? '', active: r.active });
    else
      setForm({ ...blank(resource), id: r.id, name: r.name, key: r.article_code, category: r.category, unit: r.unit, color: r.visual.color ?? '#cccccc', opacity: r.visual.opacity ?? 1, w: r.visual.width_mm ?? 0, h: r.visual.height_mm ?? 0, d: r.visual.depth_mm ?? r.visual.thickness_mm ?? 0, price: String(r.price_minor / 100), manufacturer: r.manufacturer ?? '', active: r.active });
  };

  const price = form && form.price.trim() !== '' ? Math.round(Number(form.price.replace(',', '.')) * 100) : null;
  const priceBad = !!form && form.price.trim() !== '' && (!Number.isFinite(price) || (price ?? 0) < 0);
  const ready = !!form && form.name.trim().length > 1 && !priceBad && (resource === 'component_types' ? form.w > 0 && form.h > 0 && form.d > 0 : price != null);

  const save = async () => {
    if (!form || !ready || !api.saveCatalogRow) return;
    const f = form;
    const body: Record<string, unknown> =
      resource === 'component_types'
        ? { name: f.name.trim(), role: f.role, width_mm: f.w, height_mm: f.h, depth_mm: f.d, color_hex: f.color, price_minor: price, material_id: f.material_id || null, active: f.active, ...(f.id ? {} : { key: f.key.trim() || slug(f.name) }) }
        : {
            name: f.name.trim(),
            category: f.category,
            price_minor: price,
            specifications: { unit: f.unit },
            visual: f.category === 'handle' ? { color: f.color, width_mm: f.w, height_mm: f.h, depth_mm: f.d, metal: true } : { color: f.color, opacity: f.opacity, thickness_mm: f.d || 4 },
            active: f.active,
            ...(f.id ? {} : { article_code: f.key.trim() || slug(f.name), manufacturer: f.manufacturer.trim() || '—' }),
          };
    setSaving(true);
    try {
      await api.saveCatalogRow(resource, f.id, body);
      notify(f.id ? 'Modificarea e salvată.' : 'Adăugat în catalog.');
      setForm(null);
      await load();
    } catch (e) {
      handleError(e, 'Nu s-a salvat în catalog.');
    } finally {
      setSaving(false);
    }
  };

  const boards = Object.values(materials);
  const put = (p: Partial<Form>) => setForm((f) => (f ? { ...f, ...p } : f));

  return (
    <section className="shop__panel catalog">
      <header className="catalog__head">
        <div>
          <h2>Catalog</h2>
          <p className="muted">Componentele din care agentul construiește mobilierul și accesoriile cu preț. Ce dezactivezi nu mai apare în proiecte noi.</p>
        </div>
        <div className="seg seg--inline" role="tablist" aria-label="Lista">
          {(
            [
              ['component_types', 'Componente'],
              ['accessories', 'Accesorii'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={resource === id} className={resource === id ? 'is-on' : ''} onClick={() => (setResource(id), setForm(null))}>
              {label}
            </button>
          ))}
        </div>
      </header>

      {form ? (
        <form
          className="card catalog__form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h4>{form.id ? `Modifici: ${form.name}` : resource === 'component_types' ? 'Componentă nouă' : 'Accesoriu nou'}</h4>
          <div className="grid3">
            <label className="field">
              <span>Nume</span>
              <input value={form.name} onChange={(e) => put({ name: e.target.value })} required />
            </label>
            {resource === 'component_types' ? (
              <label className="field">
                <span>Rol</span>
                <select value={form.role} onChange={(e) => put({ role: e.target.value as PartRole, color: e.target.value === 'appliance' ? APPLIANCE_BLUE : form.color })}>
                  {Object.entries(ROLE_RO).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="field">
                <span>Categorie</span>
                <select value={form.category} onChange={(e) => put({ category: e.target.value as AccessoryCategory, unit: e.target.value === 'handle' ? 'piece' : 'm2' })}>
                  {Object.entries(CATEGORY_RO).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!form.id && (
              <label className="field">
                <span>{resource === 'component_types' ? 'Cod (opțional)' : 'Cod articol (opțional)'}</span>
                <input value={form.key} placeholder={slug(form.name) || 'se generează din nume'} onChange={(e) => put({ key: e.target.value })} />
              </label>
            )}
          </div>
          <div className="grid3">
            {(resource === 'component_types' || form.category === 'handle') && (
              <>
                <MmField label="Lățime" value={form.w} onChange={(w) => put({ w })} />
                <MmField label="Înălțime" value={form.h} onChange={(h) => put({ h })} />
              </>
            )}
            <MmField label={resource === 'component_types' || form.category === 'handle' ? 'Adâncime' : 'Grosime'} value={form.d} onChange={(d) => put({ d })} />
          </div>
          <div className="grid3">
            <label className="field">
              <span>{resource === 'accessories' && form.unit === 'm2' ? 'Preț (lei/m²)' : 'Preț (lei/buc)'}</span>
              <input inputMode="decimal" value={form.price} placeholder={resource === 'component_types' ? 'gol = din placă' : ''} onChange={(e) => put({ price: e.target.value })} aria-invalid={priceBad} />
            </label>
            {resource === 'accessories' && (
              <label className="field">
                <span>Se vinde la</span>
                <select value={form.unit} onChange={(e) => put({ unit: e.target.value as 'piece' | 'm2' })}>
                  <option value="piece">bucată</option>
                  <option value="m2">m²</option>
                </select>
              </label>
            )}
            {resource === 'component_types' && form.role !== 'appliance' && (
              <label className="field">
                <span>Material (dacă e din placă)</span>
                <select value={form.material_id} onChange={(e) => put({ material_id: e.target.value })}>
                  <option value="">—</option>
                  {boards.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>Culoare în 3D</span>
              <input type="color" value={form.color} onChange={(e) => put({ color: e.target.value })} />
            </label>
            {resource === 'accessories' && form.category !== 'handle' && (
              <label className="field">
                <span>Transparență</span>
                <input type="range" min={0.15} max={1} step={0.05} value={form.opacity} onChange={(e) => put({ opacity: Number(e.target.value) })} />
              </label>
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={form.active} onChange={(e) => put({ active: e.target.checked })} />
            <span>Activ (apare în proiecte și în formularul din chat)</span>
          </label>
          <div className="row-gap">
            <button type="submit" className="btn btn-primary" disabled={!ready || saving}>
              {form.id ? 'Salvează' : 'Adaugă în catalog'}
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setForm(null)}>
              Renunță
            </button>
          </div>
        </form>
      ) : (
        <div className="row-gap">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setForm(blank(resource))}>
            {resource === 'component_types' ? 'Adaugă componentă' : 'Adaugă accesoriu'}
          </button>
        </div>
      )}

      <table className="catalog__table">
        <thead>
          <tr>
            <th aria-label="Culoare" />
            <th>Nume</th>
            <th>{resource === 'component_types' ? 'Rol' : 'Categorie'}</th>
            <th>{resource === 'component_types' ? 'Cote (mm)' : 'Unitate'}</th>
            <th className="num">Preț</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const part = 'role' in r ? r : null;
            const acc = 'category' in r ? (r as AccessoryRow) : null;
            const color = part ? part.color_hex : acc?.visual.color;
            return (
              <tr key={r.id} className={r.active ? '' : 'is-off'} onClick={() => edit(r)}>
                <td>
                  <i className="catalog__swatch" style={{ background: color ?? 'transparent', opacity: acc?.visual.opacity ?? 1 }} />
                </td>
                <td>{r.name}</td>
                <td>{part ? ROLE_RO[part.role] ?? part.role : CATEGORY_RO[acc!.category] ?? acc!.category}</td>
                <td>{part ? `${part.width_mm} × ${part.height_mm} × ${part.depth_mm}` : acc!.unit === 'm2' ? 'm²' : 'bucată'}</td>
                <td className="num">{r.price_minor == null ? <span className="muted">din placă</span> : `${lei(r.price_minor)}${acc?.unit === 'm2' ? '/m²' : ''}`}</td>
                <td className="muted small">{r.active ? '' : 'inactiv'}</td>
              </tr>
            );
          })}
          {!rows.length && (
            <tr>
              <td colSpan={6} className="muted">
                Nimic în catalog încă.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

function MmField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input-unit">
        <input type="number" inputMode="numeric" min={0} value={value || ''} onChange={(e) => onChange(Number(e.target.value) || 0)} />
        <em>mm</em>
      </span>
    </label>
  );
}
