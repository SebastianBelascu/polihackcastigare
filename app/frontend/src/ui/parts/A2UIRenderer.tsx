// Randează suprafețele A2UI cu componentele din catalogul aplicației.
// Agentul alege componenta și datele; aspectul, validarea și accesibilitatea sunt ale frontendului.

import type {
  BudgetFormProps,
  ComponentRefProps,
  ConfirmationDialogProps,
  MaterialSelectorProps,
  PriceOptionsProps,
  QuotaNoticeProps,
  QuoteSummaryProps,
  RoomDimensionsFormProps,
  ValidationIssuesProps,
  VersionHistoryProps,
  WardrobeBriefProps,
  KitchenBriefProps,
  KitchenAppliance,
  PlacePickerProps,
} from '../../contract/a2ui';
import { RoomPlan } from './RoomPlan';
import { walls as roomWalls } from '../../lib/room';
import { APPLIANCE_RO, ISLAND_RANGE, LAYOUT_RO, MIN_KITCHEN_MM, MODULE_RO, UPPER_RO, kitchenData, kitchenOrder, kitchenPlan, neighbours, wallMax, type KitchenLayout, type KitchenPiece, type UpperStyle } from '../../lib/kitchen';
import { placeData, type PlaceSpot } from '../../lib/place';
import { ROUNDABLE } from '../../lib/catalogParts';
import type { RoomGeometry } from '../../contract/snapshot';
import { setSurfaceData, submitSurface } from '../../state/actions';
import { useApp, type SurfaceState } from '../../state/store';
import { lei } from '../../lib/model';
import { Swatch } from './Swatch';
import { FurniturePreview } from '../../three/Viewer';
import { KINDS, TEMPLATES, clamp, templateOf, type FurnitureKind } from '../../lib/templates';

export function A2UISurfaceView({ surfaceId }: { surfaceId: string }) {
  const sf = useApp((s) => s.surfaces[surfaceId]);
  const busy = useApp((s) => s.busy);
  if (!sf) return null;
  if (sf.closed)
    return (
      <div className="surface surface--closed">
        <span>{sf.title ?? sf.component}</span>
        <span className="muted">{sf.sent ? 'răspuns trimis' : 'închis'}</span>
      </div>
    );

  const primary = sf.actions.find((a) => a.primary) ?? sf.actions[0];
  return (
    <form
      className="surface"
      onSubmit={(e) => {
        e.preventDefault();
        if (primary) void submitSurface(sf.surfaceId, primary.name);
      }}
    >
      <header className="surface__head">
        <h4>{sf.title ?? sf.component}</h4>
        {useApp.getState().role === 'staff' && (
          <span className="tag" title={`Interfață generată de agent prin A2UI: ${sf.component}`}>
            A2UI
          </span>
        )}
      </header>
      <Body sf={sf} />
      {sf.actions.length > 0 && (
        <div className="surface__actions">
          {sf.actions.map((a) =>
            a === primary ? (
              <button key={a.name} type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {a.label}
              </button>
            ) : (
              <button key={a.name} type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void submitSurface(sf.surfaceId, a.name)}>
                {a.label}
              </button>
            ),
          )}
        </div>
      )}
    </form>
  );
}

function Body({ sf }: { sf: SurfaceState }) {
  const put = (patch: Record<string, unknown>) => setSurfaceData(sf.surfaceId, patch);
  const d = sf.data;
  switch (sf.component) {
    case 'BudgetForm': {
      const p = sf.props as unknown as BudgetFormProps;
      const amount = d.amount_minor == null ? '' : Math.round(Number(d.amount_minor) / 100);
      return (
        <div className="surface__body">
          {p.note && <p className="muted small">{p.note}</p>}
          <label className="field">
            <span>Buget</span>
            <span className="input-unit">
              <input type="number" inputMode="numeric" min={0} step={100} placeholder="ex. 7000" value={amount} onChange={(e) => put({ amount_minor: e.target.value === '' ? null : Number(e.target.value) * 100 })} />
              <em>lei</em>
            </span>
          </label>
          <div className="checks">
            <Check label="Limită fermă" checked={Boolean(d.strict)} onChange={(v) => put({ strict: v })} />
            <Check label="Include TVA" checked={d.includes_tax !== false} onChange={(v) => put({ includes_tax: v })} />
            <Check label="Include transport" checked={d.includes_shipping !== false} onChange={(v) => put({ includes_shipping: v })} />
            <Check label="Include montaj" checked={d.includes_installation !== false} onChange={(v) => put({ includes_installation: v })} />
          </div>
        </div>
      );
    }
    case 'RoomDimensionsForm': {
      const p = sf.props as unknown as RoomDimensionsFormProps;
      const g = (d.geometry as RoomGeometry) ?? p.geometry;
      const xs = g.outline_mm.map((v) => v[0]);
      const zs = g.outline_mm.map((v) => v[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const l = Math.max(...zs) - Math.min(...zs);
      const setRect = (nw: number, nl: number, h: number) =>
        put({ geometry: { ...g, outline_mm: [[0, 0], [nw, 0], [nw, nl], [0, nl]], height_mm: h } satisfies RoomGeometry });
      return (
        <div className="surface__body">
          {p.estimated && <p className="muted small">Valori estimate. Verifică-le cu ruleta.</p>}
          <div className="grid3">
            <NumField label="Lățime" value={w / 10} onChange={(v) => setRect(v * 10, l, g.height_mm)} />
            <NumField label="Lungime" value={l / 10} onChange={(v) => setRect(w, v * 10, g.height_mm)} />
            <NumField label="Înălțime" value={g.height_mm / 10} onChange={(v) => setRect(w, l, v * 10)} />
          </div>
        </div>
      );
    }
    case 'WardrobeBrief': {
      const p = sf.props as unknown as WardrobeBriefProps;
      const kind = templateOf(String(d.type ?? p.type ?? 'wardrobe')).kind;
      const tpl = TEMPLATES[kind];
      const kinds = (p.kinds?.length ? p.kinds : KINDS).filter((k): k is FurnitureKind => k in TEMPLATES);
      const num = (k: string, f: number) => (Number.isFinite(Number(d[k])) ? Number(d[k]) : f);
      const room = p.room;
      // limitele șablonului, strânse la cotele camerei (cu loc pentru fronturi)
      const lim = {
        width: [tpl.limits.width[0], Math.min(tpl.limits.width[1], room?.width_mm ?? Infinity)] as [number, number],
        height: [tpl.limits.height[0], Math.min(tpl.limits.height[1], room ? room.height_mm - 20 : Infinity)] as [number, number],
        depth: [tpl.limits.depth[0], Math.min(tpl.limits.depth[1], room ? room.depth_mm - 40 : Infinity)] as [number, number],
      };
      const pick = (next: FurnitureKind) => {
        const t = TEMPLATES[next];
        put({
          type: next,
          width_mm: clamp(t.defaults.width_mm, lim.width),
          height_mm: t.defaults.height_mm,
          depth_mm: t.defaults.depth_mm,
          doors: t.defaults.doors,
          drawers: t.defaults.drawers,
          shelves: t.defaults.shelves,
        });
      };
      const dims: { k: 'width_mm' | 'height_mm' | 'depth_mm'; label: string; range: [number, number] }[] = [
        { k: 'width_mm', label: kind === 'bed' ? 'Lățime cadru' : 'Lățime', range: lim.width },
        { k: 'height_mm', label: kind === 'bed' ? 'Înălțime tăblie' : 'Înălțime', range: lim.height },
        { k: 'depth_mm', label: kind === 'bed' ? 'Lungime cadru' : 'Adâncime', range: lim.depth },
      ];
      const counts: { k: 'doors' | 'drawers' | 'shelves'; label: string; range: [number, number] }[] = [
        { k: 'doors', label: 'Uși', range: tpl.doors },
        { k: 'drawers', label: 'Sertare', range: tpl.drawers },
        { k: 'shelves', label: 'Polițe', range: tpl.shelves },
      ];
      return (
        <div className="surface__body brief">
          {p.note && <p className="muted small">{p.note}</p>}
          {kinds.length > 1 && (
            <div className="kinds" role="radiogroup" aria-label="Ce piesă de mobilier">
              {kinds.map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={`kind ${kind === k ? 'is-on' : ''}`} onClick={() => kind !== k && pick(k)}>
                  {TEMPLATES[k].name}
                </button>
              ))}
            </div>
          )}
          {tpl.hint && <p className="muted small">{tpl.hint}</p>}
          {dims.map(({ k, label, range }) => {
            const v = clamp(num(k, k === 'width_mm' ? p.width_mm : k === 'height_mm' ? p.height_mm : p.depth_mm), range);
            return (
              <label key={k} className="slider">
                <span className="slider__top">
                  <span>{label}</span>
                  <b>{(v / 10).toLocaleString('ro-RO', { maximumFractionDigits: 1 })} cm</b>
                </span>
                <input type="range" min={range[0]} max={range[1]} step={kind === 'bed' ? 100 : 10} value={v} onChange={(e) => put({ [k]: Number(e.target.value) })} />
              </label>
            );
          })}
          {counts
            .filter(({ range }) => range[1] > 0)
            .map(({ k, label, range }) => (
              <div key={k} className="brief__row">
                <span className="brief__label">{label}</span>
                <Stepper label={label.toLowerCase()} value={clamp(num(k, tpl.defaults[k]), range)} min={range[0]} max={range[1]} onChange={(v) => put({ [k]: v })} />
              </div>
            ))}
          <div className="brief__group">
            <span className="brief__label">{kind === 'bed' || kind === 'desk' ? 'Material' : 'Corp și fronturi'}</span>
            <MaterialChoices options={p.body_options} value={String(d.material_id ?? '')} onChange={(id) => put({ material_id: id })} />
          </div>
          {p.back_options && p.back_options.length > 1 && (
            <div className="brief__group">
              <span className="brief__label">Spate</span>
              <MaterialChoices options={p.back_options} value={String(d.back_material_id ?? '')} onChange={(id) => put({ back_material_id: id })} />
            </div>
          )}
          {p.back_options?.length === 1 && <p className="muted small">Spatele: {p.back_options[0].name}.</p>}
          {ROUNDABLE.has(kind) && (
            <>
              <label className="check">
                <input type="checkbox" checked={!!d.rounded_end} onChange={(e) => put({ rounded_end: e.target.checked ? { side: 'right', radius_mm: 150 } : null })} />
                <span>Colț rotunjit la blat (capătul deschis)</span>
              </label>
              {!!d.rounded_end && (
                <>
                  <div className="kinds" role="radiogroup" aria-label="Capătul rotunjit">
                    {(['left', 'right'] as const).map((side) => {
                      const r = d.rounded_end as { side: 'left' | 'right'; radius_mm: number };
                      return (
                        <button key={side} type="button" role="radio" aria-checked={r.side === side} className={`kind ${r.side === side ? 'is-on' : ''}`} onClick={() => put({ rounded_end: { ...r, side } })}>
                          {side === 'left' ? 'Stânga' : 'Dreapta'}
                        </button>
                      );
                    })}
                  </div>
                  <label className="slider">
                    <span className="slider__top">
                      <span>Rază</span>
                      <b>{(d.rounded_end as { radius_mm: number }).radius_mm / 10} cm</b>
                    </span>
                    <input
                      type="range"
                      min={50}
                      max={300}
                      step={10}
                      value={(d.rounded_end as { radius_mm: number }).radius_mm}
                      onChange={(e) => put({ rounded_end: { ...(d.rounded_end as object), radius_mm: Number(e.target.value) } })}
                    />
                  </label>
                </>
              )}
            </>
          )}
        </div>
      );
    }
    case 'PlacePicker': {
      const p = sf.props as unknown as PlacePickerProps;
      const ws = roomWalls(p.geometry.outline_mm);
      const spots = placeData(d).spots;
      const active = d.active == null ? (spots.at(-1)?.wall_index ?? null) : Number(d.active);
      const cur = spots.find((s) => s.wall_index === active) ?? null;
      const w = cur ? ws[cur.wall_index] : null;
      const save = (next: PlaceSpot[], act: number | null) => put({ spots: next, active: act });
      const edit = (patch: Partial<PlaceSpot>) => cur && save(spots.map((s) => (s.wall_index === cur.wall_index ? { ...s, ...patch } : s)), cur.wall_index);
      const onPick = (wi: number, o: number) =>
        save(spots.some((s) => s.wall_index === wi) ? spots.map((s) => (s.wall_index === wi ? { ...s, offset_mm: o } : s)) : [...spots, { wall_index: wi, offset_mm: o, width_mm: null }], wi);
      const remove = (wi: number) => {
        const next = spots.filter((s) => s.wall_index !== wi);
        save(next, active === wi ? (next.at(-1)?.wall_index ?? null) : active);
      };
      const onToggle = (wi: number) => (spots.some((s) => s.wall_index === wi) ? remove(wi) : onPick(wi, 0));
      return (
        <div className="surface__body brief place">
          {p.note && <p className="muted small">{p.note}</p>}
          {!p.request && (
            <label className="field field-block">
              <span>Ce pun acolo?</span>
              <input type="text" value={String(d.request ?? '')} placeholder="ex. un blat lângă bucătărie, un raft suspendat" onChange={(e) => put({ request: e.target.value })} />
            </label>
          )}
          <RoomPlan g={p.geometry} furniture={p.furniture} pick={{ spots: spots.map((s) => ({ wall: s.wall_index, offset: s.offset_mm, width: s.width_mm })), active, onPick, onToggle }} />
          {spots.length ? (
            <div className="place__spots" role="radiogroup" aria-label="Pereții aleși">
              {spots.map((s) => (
                <span key={s.wall_index} role="radio" aria-checked={s.wall_index === active} tabIndex={0} className={`place__spot ${s.wall_index === active ? 'is-on' : ''}`} onClick={() => put({ active: s.wall_index })} onKeyDown={(e) => e.key === 'Enter' && put({ active: s.wall_index })}>
                  Peretele {s.wall_index + 1}
                  <span
                    className="x"
                    role="button"
                    aria-label={`Scoate peretele ${s.wall_index + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(s.wall_index);
                    }}
                  >
                    ×
                  </span>
                </span>
              ))}
            </div>
          ) : (
            <p className="small muted">Dă clic pe un perete, în punctul de unde vrei să înceapă piesa. Poți alege mai mulți pereți; clic pe numărul unui perete îl adaugă sau îl scoate.</p>
          )}
          {w && cur && (
            <>
              <p className="small">
                <span className="place__where">
                  Peretele {w.index + 1} ({Math.round(w.length / 10)} cm), de la {Math.round(cur.offset_mm / 10)} cm față de colțul lui
                </span>
              </p>
              <div className="grid3">
                <NumField label="De la colț (cm)" value={Math.round(cur.offset_mm / 10)} onChange={(v) => edit({ offset_mm: Math.max(0, Math.min(w.length, v * 10)) })} />
                <NumField label="Lățime (cm, opțional)" value={cur.width_mm == null ? 0 : Math.round(cur.width_mm / 10)} onChange={(v) => edit({ width_mm: v > 0 ? v * 10 : null })} />
              </div>
            </>
          )}
        </div>
      );
    }
    case 'KitchenBrief': {
      const p = sf.props as unknown as KitchenBriefProps;
      const k = kitchenData({ ...p, ...d });
      const wall = p.walls.find((w) => w.index === k.wall_index) ?? p.walls[0];
      const near = wall ? neighbours(k.walls, wall.index) : [];
      const layouts: KitchenLayout[] = near.length ? ['line', 'L', 'U'] : ['line'];
      const plan = kitchenPlan(k);
      const order = kitchenOrder(k);
      const rounded = k.rounded_end;
      const doorId = k.door_accessory_id;
      const price = (minor: number, unit = 'buc') => `${lei(minor)}/${unit}`;
      const label = (t: string) => p.module_names?.[t] ?? MODULE_RO[t as keyof typeof MODULE_RO] ?? t;
      const wallLabel = (i: number) => p.walls.find((x) => x.index === i)?.label ?? `Peretele ${i + 1}`;
      const sameAs = (name: string) => [{ material_id: '', name }];
      const planned = (w: number) => (typeof plan === 'string' ? undefined : plan.find((pc) => pc.wall_index === w));
      const pieceTitle = (pc: KitchenPiece) => (pc.role === 'island' ? `Insula · ${pc.width_mm / 10} cm` : `Peretele ${(pc.wall_index ?? 0) + 1} · ${pc.width_mm / 10} cm`);
      return (
        <div className="surface__body brief">
          {p.note && <p className="muted small">{p.note}</p>}
          {layouts.length > 1 && (
            <div className="kinds" role="radiogroup" aria-label="Forma bucătăriei">
              {layouts.map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={k.layout === l}
                  className={`kind ${k.layout === l ? 'is-on' : ''}`}
                  onClick={() => put({ layout: l, second_wall_index: l === 'L' && !near.some((w) => w.index === k.second_wall_index) ? near[0].index : k.second_wall_index })}
                >
                  {LAYOUT_RO[l]}
                </button>
              ))}
            </div>
          )}
          {p.walls.length > 1 && (
            <label className="field">
              <span>{k.layout === 'U' ? 'Peretele din mijloc' : k.layout === 'L' ? 'Primul perete' : 'Peretele'}</span>
              <select
                value={wall?.index ?? 0}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  const nb = neighbours(k.walls, idx);
                  put({ wall_index: idx, second_wall_index: nb.some((w) => w.index === k.second_wall_index) ? k.second_wall_index : (nb[0]?.index ?? null), ...(nb.length ? {} : { layout: 'line' }) });
                }}
              >
                {p.walls.map((w) => (
                  <option key={w.index} value={w.index}>
                    {w.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {k.layout === 'L' && (
            <label className="field">
              <span>Al doilea perete (pe colț)</span>
              <select value={k.second_wall_index ?? ''} onChange={(e) => put({ second_wall_index: Number(e.target.value) })}>
                {near.map((w) => (
                  <option key={w.index} value={w.index}>
                    {wallLabel(w.index)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {order.map((w) => {
            const pc = planned(w);
            const value = k.lengths[String(w)] ?? pc?.width_mm ?? wallMax(k, w);
            return (
              <label key={w} className="slider">
                <span className="slider__top">
                  <span>{order.length > 1 ? `Lungimea pe peretele ${w + 1}` : 'Lungimea bucătăriei'}</span>
                  <b>{pc ? `${(pc.width_mm / 10).toLocaleString('ro-RO')} cm` : '—'}</b>
                </span>
                <input type="range" min={MIN_KITCHEN_MM} max={wallMax(k, w)} step={10} value={value} onChange={(e) => put({ lengths: { ...k.lengths, [String(w)]: Number(e.target.value) } })} />
              </label>
            );
          })}
          {order.length > 1 && <p className="muted small">Blatul merge continuu prin colț: corpul de colț umple colțul, iar cealaltă latură se lipește de el.</p>}
          <div className="brief__group">
            <span className="brief__label">Aparate (le aduci tu, rămâne loc pentru ele)</span>
            <div className="kinds">
              {(Object.keys(APPLIANCE_RO) as KitchenAppliance[]).map((a) => (
                <button key={a} type="button" role="checkbox" aria-checked={k.appliances[a]} className={`kind ${k.appliances[a] ? 'is-on' : ''}`} onClick={() => put({ appliances: { ...k.appliances, [a]: !k.appliances[a] } })}>
                  {APPLIANCE_RO[a]}
                </button>
              ))}
            </div>
            {k.appliances.oven && k.height_mm >= 2000 && (
              <label className="check">
                <input type="checkbox" checked={k.tall_oven} onChange={(e) => put({ tall_oven: e.target.checked })} />
                <span>Cuptorul în coloană, la nivelul ochilor, cu microunde deasupra</span>
              </label>
            )}
          </div>
          <div className="brief__group">
            <span className="brief__label">Deasupra corpurilor de jos</span>
            <div className="kinds" role="radiogroup" aria-label="Deasupra corpurilor de jos">
              {(Object.keys(UPPER_RO) as UpperStyle[]).map((u) => (
                <button key={u} type="button" role="radio" aria-checked={k.upper === u} className={`kind ${k.upper === u ? 'is-on' : ''}`} onClick={() => put({ upper: u })}>
                  {UPPER_RO[u]}
                </button>
              ))}
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={k.island} onChange={(e) => put({ island: e.target.checked })} />
            <span>Insulă în mijlocul camerei (sertare și uși, blat cu loc de scaune)</span>
          </label>
          {k.island && (
            <label className="slider">
              <span className="slider__top">
                <span>Lungimea insulei</span>
                <b>{(k.island_length_mm / 10).toLocaleString('ro-RO')} cm</b>
              </span>
              <input type="range" min={ISLAND_RANGE[0]} max={ISLAND_RANGE[1]} step={10} value={k.island_length_mm} onChange={(e) => put({ island_length_mm: Number(e.target.value) })} />
            </label>
          )}
          {typeof plan !== 'string' ? (
            plan.map((pc, i) => (
              <div key={i} className="brief__group">
                {plan.length > 1 && <span className="muted small">{pieceTitle(pc)}</span>}
                <div className="kmods" aria-label={`${pieceTitle(pc)}: modulele, de la stânga la dreapta`}>
                  {pc.modules.map((m, j) => (
                    <span key={j} className={`kmod kmod--${m.type}`} style={{ flexGrow: m.width_mm }} title={`${label(m.type)} · ${m.width_mm / 10} cm`}>
                      {m.width_mm >= 450 ? label(m.type).toLowerCase() : ''}
                    </span>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p className="callout callout--warn small">{plan}</p>
          )}
          <div className="brief__group">
            <span className="brief__label">Corp</span>
            <MaterialChoices options={p.body_options} value={k.material_id ?? ''} onChange={(id) => put({ material_id: id })} />
          </div>
          <div className="brief__group">
            <span className="brief__label">Fronturi (uși și sertare)</span>
            <MaterialChoices options={[...sameAs('Ca la corp'), ...p.body_options]} value={k.front_material_id ?? ''} onChange={(id) => put({ front_material_id: id || null })} />
          </div>
          <div className="brief__group">
            <span className="brief__label">Fronturile de sus (bicolor)</span>
            <MaterialChoices options={[...sameAs('Ca cele de jos'), ...p.body_options]} value={k.upper_front_material_id ?? ''} onChange={(id) => put({ upper_front_material_id: id || null })} />
          </div>
          {k.upper !== 'cabinet' && (
            <div className="brief__group">
              <span className="brief__label">{k.upper === 'niche' ? 'Nișa deschisă' : 'Polițele deschise'}</span>
              <MaterialChoices options={[...sameAs('Ca la corp'), ...p.body_options]} value={k.accent_material_id ?? ''} onChange={(id) => put({ accent_material_id: id || null })} />
            </div>
          )}
          {p.worktop_options.length > 1 && (
            <div className="brief__group">
              <span className="brief__label">Blat</span>
              <MaterialChoices options={p.worktop_options} value={k.worktop_material_id ?? ''} onChange={(id) => put({ worktop_material_id: id })} />
            </div>
          )}
          {p.handle_options.length > 0 && (
            <label className="field">
              <span>Mâner</span>
              <select value={k.handle_id ?? ''} onChange={(e) => put({ handle_id: e.target.value || null })}>
                <option value="">Fără mâner (push-to-open)</option>
                {p.handle_options.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} · {price(h.price_minor)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {p.door_options.length > 0 && (
            <label className="field">
              <span>Uși</span>
              <select
                value={doorId ?? ''}
                onChange={(e) => {
                  const o = p.door_options.find((x) => x.id === e.target.value);
                  put({ door_accessory_id: o?.id ?? null, door_style: o?.style ?? 'panel' });
                }}
              >
                <option value="">Din materialul fronturilor</option>
                {p.door_options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} · {price(o.price_minor, 'mp')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={!!rounded} onChange={(e) => put({ rounded_end: e.target.checked ? { side: 'right', radius_mm: 150 } : null })} />
            <span>Capăt rotunjit la blat</span>
          </label>
          {rounded && (
            <>
              <div className="kinds" role="radiogroup" aria-label="Capătul rotunjit">
                {(['left', 'right'] as const).map((side) => (
                  <button key={side} type="button" role="radio" aria-checked={rounded.side === side} className={`kind ${rounded.side === side ? 'is-on' : ''}`} onClick={() => put({ rounded_end: { ...rounded, side } })}>
                    {side === 'left' ? 'Stânga' : 'Dreapta'}
                  </button>
                ))}
              </div>
              <label className="slider">
                <span className="slider__top">
                  <span>Rază</span>
                  <b>{rounded.radius_mm / 10} cm</b>
                </span>
                <input type="range" min={50} max={300} step={10} value={rounded.radius_mm} onChange={(e) => put({ rounded_end: { ...rounded, radius_mm: Number(e.target.value) } })} />
              </label>
            </>
          )}
        </div>
      );
    }
    case 'MaterialSelector': {
      const p = sf.props as unknown as MaterialSelectorProps;
      return <MaterialChoices options={p.options} value={String(d.material_id ?? '')} onChange={(id) => put({ material_id: id })} />;
    }
    case 'PriceOptions': {
      const p = sf.props as unknown as PriceOptionsProps;
      return (
        <div className="surface__body options" role="radiogroup" aria-label="Variante">
          {p.options.map((o) => (
            <label key={o.id} className={`option ${d.option_id === o.id ? 'is-on' : ''}`}>
              <input type="radio" name={sf.surfaceId} checked={d.option_id === o.id} onChange={() => put({ option_id: o.id })} />
              <span className="option__main">
                <b>{o.title}</b>
                <span className="muted small">{o.description}</span>
              </span>
              <span className="option__price">
                <b>{lei(o.total_minor)}</b>
                <span className={`small ${o.delta_minor < 0 ? 'good' : 'muted'}`}>{o.delta_minor < 0 ? `−${lei(-o.delta_minor)}` : `+${lei(o.delta_minor)}`}</span>
                {o.within_budget !== null && <span className={`pill ${o.within_budget ? 'pill-ok' : 'pill-warn'}`}>{o.within_budget ? 'în buget' : 'peste buget'}</span>}
              </span>
            </label>
          ))}
        </div>
      );
    }
    case 'ValidationIssues': {
      const p = sf.props as unknown as ValidationIssuesProps;
      return (
        <div className="surface__body">
          <ul className="issues">
            {p.issues.slice(0, 5).map((i, k) => (
              <li key={k}>
                <button type="button" className="linklike" onClick={() => useApp.setState({ selection: i.component_ids.filter((id) => !id.startsWith('_')).slice(0, 4) })}>
                  {i.message}
                </button>
              </li>
            ))}
          </ul>
          {p.alternatives.length > 0 && (
            <div className="options" role="radiogroup" aria-label="Alternative">
              {p.alternatives.map((a) => (
                <label key={a.id} className={`option ${d.alternative_id === a.id ? 'is-on' : ''}`}>
                  <input type="radio" name={sf.surfaceId} checked={d.alternative_id === a.id} onChange={() => put({ alternative_id: a.id })} />
                  <span className="option__main">
                    <b>{a.label}</b>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      );
    }
    case 'ConfirmationDialog': {
      const p = sf.props as unknown as ConfirmationDialogProps;
      return (
        <div className="surface__body">
          <p>{p.message}</p>
          {!!p.preview?.length && (
            <figure className="mini3d">
              <FurniturePreview furniture={p.preview} className="mini3d__canvas" orbit />
              <figcaption className="small muted">Propunerea, înainte s-o aplici. Trage ca s-o rotești.</figcaption>
            </figure>
          )}
          <ul className="changes">
            {p.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      );
    }
    case 'QuotaNotice': {
      const p = sf.props as unknown as QuotaNoticeProps;
      const pct = Math.min(100, Math.round((p.used_tokens / Math.max(1, p.limit_tokens)) * 100));
      return (
        <div className="surface__body">
          <div className="meter" aria-label={`Folosit ${pct}%`}>
            <i style={{ width: `${pct}%` }} />
          </div>
          <p className="small muted">
            {p.used_tokens.toLocaleString('ro-RO')} din {p.limit_tokens.toLocaleString('ro-RO')} unități folosite. Proiectul rămâne salvat și poți lucra manual în continuare.
          </p>
          {p.request_status === 'pending' ? (
            <p className="small">Cererea ta așteaptă aprobarea atelierului.</p>
          ) : (
            <label className="field field-block">
              <span>Motiv (opțional)</span>
              <textarea rows={2} value={String(d.reason ?? '')} onChange={(e) => put({ reason: e.target.value })} placeholder="ex. Mai am de ales materialele" />
            </label>
          )}
        </div>
      );
    }
    case 'VersionHistory': {
      const p = sf.props as unknown as VersionHistoryProps;
      return (
        <div className="surface__body options">
          {p.versions.map((v) => (
            <label key={v.id} className={`option ${d.version_id === v.id ? 'is-on' : ''}`}>
              <input type="radio" name={sf.surfaceId} checked={d.version_id === v.id} onChange={() => put({ version_id: v.id })} />
              <span className="option__main">
                <b>{v.id}</b>
                <span className="muted small">{v.description}</span>
              </span>
            </label>
          ))}
        </div>
      );
    }
    case 'QuoteSummary': {
      const p = sf.props as unknown as QuoteSummaryProps;
      return (
        <div className="surface__body">
          {p.quote.lines.map((l) => (
            <div key={l.label} className="row-between small">
              <span>{l.label}</span>
              <span>{lei(l.amount_minor)}</span>
            </div>
          ))}
          <div className="row-between">
            <b>Total</b>
            <b>{lei(p.quote.total_minor)}</b>
          </div>
        </div>
      );
    }
    case 'FurnitureViewer':
    case 'ComponentInspector': {
      const p = sf.props as unknown as ComponentRefProps;
      return (
        <div className="surface__body">
          {p.note && <p>{p.note}</p>}
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => useApp.setState({ selection: p.component_ids ?? [] })}>
            Arată în scenă
          </button>
        </div>
      );
    }
  }
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <span className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Mai puține ${label}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        −
      </button>
      <b aria-live="polite">{value}</b>
      <button type="button" aria-label={`Mai multe ${label}`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        +
      </button>
    </span>
  );
}

function NumField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input-unit">
        <input type="number" inputMode="numeric" value={Math.round(value)} onChange={(e) => onChange(Number(e.target.value) || 0)} />
        <em>cm</em>
      </span>
    </label>
  );
}

export function MaterialChoices({ options, value, onChange }: { options: { material_id: string; name: string; note?: string }[]; value: string; onChange: (id: string) => void }) {
  const materials = useApp((s) => s.materials);
  return (
    <div className="materials" role="radiogroup" aria-label="Material">
      {options.map((o) => {
        const m = materials[o.material_id];
        return (
          <button key={o.material_id} type="button" role="radio" aria-checked={value === o.material_id} className={`mat ${value === o.material_id ? 'is-on' : ''}`} onClick={() => onChange(o.material_id)} title={o.note}>
            {m ? <Swatch m={m} /> : <i className="swatch" />}
            <span>{o.name}</span>
          </button>
        );
      })}
    </div>
  );
}

