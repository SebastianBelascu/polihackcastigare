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
} from '../../contract/a2ui';
import type { RoomGeometry } from '../../contract/snapshot';
import { setSurfaceData, submitSurface } from '../../state/actions';
import { useApp, type SurfaceState } from '../../state/store';
import { lei } from '../../lib/model';
import { Swatch } from './Swatch';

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
        <span className="tag" title={`Interfață generată de agent prin A2UI: ${sf.component}`}>
          A2UI
        </span>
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
      const doors = p.door_choices ?? [1, 2, 3, 4];
      const num = (k: string, f: number) => (Number.isFinite(Number(d[k])) ? Number(d[k]) : f);
      return (
        <div className="surface__body brief">
          {p.note && <p className="muted small">{p.note}</p>}
          <div className="grid3">
            <NumField label="Lățime" value={num('width_mm', p.width_mm) / 10} onChange={(v) => put({ width_mm: v * 10 })} />
            <NumField label="Înălțime" value={num('height_mm', p.height_mm) / 10} onChange={(v) => put({ height_mm: v * 10 })} />
            <NumField label="Adâncime" value={num('depth_mm', p.depth_mm) / 10} onChange={(v) => put({ depth_mm: v * 10 })} />
          </div>
          <div className="brief__row">
            <span className="brief__label" id={`${sf.surfaceId}-doors`}>Uși</span>
            <div className="seg seg--inline" role="radiogroup" aria-labelledby={`${sf.surfaceId}-doors`}>
              {doors.map((n) => (
                <button key={n} type="button" role="radio" aria-checked={num('doors', p.doors) === n} className={num('doors', p.doors) === n ? 'is-on' : ''} onClick={() => put({ doors: n })}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="brief__row">
            <span className="brief__label">Polițe</span>
            <Stepper label="polițe" value={num('shelves', p.shelves)} min={0} max={p.max_shelves ?? 8} onChange={(v) => put({ shelves: v })} />
          </div>
          <div className="brief__group">
            <span className="brief__label">Corp și uși</span>
            <MaterialChoices options={p.body_options} value={String(d.material_id ?? '')} onChange={(id) => put({ material_id: id })} />
          </div>
          {p.back_options && p.back_options.length > 1 && (
            <div className="brief__group">
              <span className="brief__label">Spate</span>
              <MaterialChoices options={p.back_options} value={String(d.back_material_id ?? '')} onChange={(id) => put({ back_material_id: id })} />
            </div>
          )}
          {p.back_options?.length === 1 && <p className="muted small">Spatele: {p.back_options[0].name}.</p>}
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

