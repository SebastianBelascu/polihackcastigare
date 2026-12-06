// Piesele mici din jurul scenei: bara de sus, prețul, versiunile, cota AI, jurnalul, notificările.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp, type Protocol, type Step } from '../../state/store';
import { estimate, goto, newProject, openOffer, redo, restore, setRole, signOut, undo, undoTarget, versionLabel } from '../../state/actions';
import { auth, usingMock } from '../../api';
import { session } from '../../api/session';
import { lei } from '../../lib/model';

// ---------- bara de sus ----------

const STEPS: { id: Step; label: string }[] = [
  { id: 'camera', label: 'Camera' },
  { id: 'mobilier', label: 'Mobilierul' },
  { id: 'oferta', label: 'Oferta' },
  { id: 'comanda', label: 'Comanda' },
];

export function TopBar() {
  const step = useApp((s) => s.step);
  const role = useApp((s) => s.role);
  const snapshot = useApp((s) => s.snapshot);
  const quote = useApp((s) => s.quote);
  const order = useApp((s) => s.order);
  const activityOpen = useApp((s) => s.activityOpen);
  const user = useApp((s) => s.user);
  const canSwitch = session.allowedRoles.length > 1;

  const reachable = (id: Step) => {
    if (id === 'camera' || id === 'mobilier') return !order;
    if (id === 'oferta') return !!quote && !order;
    return !!order;
  };

  return (
    <header className="topbar">
      <div className="brand glass">
        <span className="brand__mark" aria-hidden>
          <svg width="18" height="18" viewBox="0 0 18 18">
            <path d="M3 15V3h12" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            <path d="M7 15V7h8" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" opacity=".45" />
          </svg>
        </span>
        <b>cotă</b>
        {usingMock && <span className="badge" title="Rulează cu datele demo din browser. Setează VITE_API_URL pentru backendul real.">Demo</span>}
      </div>

      {role === 'client' && (
        <nav className="steps glass" aria-label="Pași">
          {STEPS.map((s, i) => {
            const done = i < STEPS.findIndex((x) => x.id === step);
            return (
              <button
                key={s.id}
                type="button"
                className={`steps__item ${step === s.id ? 'is-on' : ''} ${done ? 'is-done' : ''}`}
                aria-current={step === s.id ? 'step' : undefined}
                disabled={!reachable(s.id)}
                onClick={() => goto(s.id)}
              >
                <i aria-hidden>{done ? '✓' : i + 1}</i>
                {s.label}
              </button>
            );
          })}
        </nav>
      )}

      <div className="topbar__right">
        {role === 'client' && snapshot && <QuotaPill quiet />}
        {canSwitch && (
        <div className="seg glass" role="radiogroup" aria-label="Rol">
          <button type="button" role="radio" aria-checked={role === 'client'} className={role === 'client' ? 'is-on' : ''} onClick={() => setRole('client')}>
            Client
          </button>
          <button type="button" role="radio" aria-checked={role === 'staff'} className={role === 'staff' ? 'is-on' : ''} onClick={() => setRole('staff')}>
            Atelier
          </button>
        </div>
        )}
        {(role === 'staff' || usingMock) && (
          <button type="button" className={`icon-btn glass ${activityOpen ? 'is-on' : ''}`} aria-label="Ce fac agenții" title="Ce fac agenții" onClick={() => useApp.setState({ activityOpen: !activityOpen })}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M1.5 8h3l2-5 3 10 2-5h3" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        {role === 'client' && (
          <button type="button" className="btn btn-quiet btn-sm glass" aria-haspopup="dialog" onClick={() => useApp.setState({ historyOpen: true, activityOpen: false })}>
            Proiectele mele
          </button>
        )}
        {role === 'client' && (
          <button type="button" className="btn btn-quiet btn-sm glass" onClick={() => confirm('Începi un proiect nou? Cel curent rămâne salvat în „Proiectele mele”.') && void newProject()}>
            Proiect nou
          </button>
        )}
        {!usingMock && !auth.staticToken && (
          <button type="button" className="btn btn-quiet btn-sm glass" title={user ?? undefined} onClick={() => confirm(`Ieși din cont${user ? ` (${user})` : ''}?`) && signOut()}>
            Ieșire
          </button>
        )}
      </div>
    </header>
  );
}

/** ID-urile UUID ale backendului real se arată ca v1, v2…; cele scurte (mock) rămân cum sunt. */
export function shortVersion(v: { id: string; number: number }) {
  return v.id.length > 12 ? `v${v.number}` : v.id;
}

// ---------- cota AI ----------

/** `quiet`: pentru client apare doar când se apropie de limită; procentul de lângă e zgomot. */
export function QuotaPill({ quiet = false }: { quiet?: boolean }) {
  const usage = useApp((s) => s.snapshot?.ai_usage);
  if (!usage) return null;
  if (quiet && usage.status === 'available' && !usage.access_request) return null;
  const pct = Math.min(100, Math.round((usage.used_tokens / Math.max(1, usage.limit_tokens)) * 100));
  const label = usage.status === 'quota_exhausted' ? 'Limita AI atinsă' : usage.status === 'warning' ? `AI ${pct}% folosit` : `AI ${pct}%`;
  return (
    <span className={`quota glass quota--${usage.status}`} title={`${usage.used_tokens.toLocaleString('ro-RO')} din ${usage.limit_tokens.toLocaleString('ro-RO')} unități`}>
      <i style={{ width: `${pct}%` }} aria-hidden />
      <span>{label}</span>
      {usage.access_request?.status === 'pending' && <em>cerere trimisă</em>}
    </span>
  );
}

// ---------- prețul ----------

const EST_LABEL = {
  preliminary: 'Preț preliminar',
  calculating: 'Recalculez prețul',
  valid: 'Preț estimat',
  stale: 'Prețul nu mai e la zi',
  incomplete: 'Lipsesc date pentru preț',
  not_calculated: 'Prețul nu e calculat încă',
} as const;

export function PriceBar() {
  const snap = useApp((s) => s.snapshot);
  const busy = useApp((s) => s.busy);
  const box = useRef<HTMLDivElement>(null);

  // panoul asistentului stă deasupra barei: îi spunem cât de înaltă e, ca să nu se suprapună
  useLayoutEffect(() => {
    const el = box.current;
    const stage = el?.closest<HTMLElement>('.stage');
    if (!el || !stage) return;
    const ro = new ResizeObserver(() => stage.style.setProperty('--pricebar-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      stage.style.removeProperty('--pricebar-h');
    };
  }, [!!snap?.furniture.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!snap || !snap.furniture.length) return null;
  const e = snap.estimate;
  const invalid = snap.validation.status === 'invalid';
  const canOffer = !invalid && !busy && e.status === 'valid' && e.version_id === snap.version_id;
  const parts = [e.includes?.tax && 'TVA', e.includes?.shipping && 'transport', e.includes?.installation && 'montaj'].filter(Boolean);
  const needsRun = e.status === 'stale' || e.status === 'not_calculated' || e.status === 'incomplete';
  const blockedWhy = invalid ? 'Rezolvă întâi problemele marcate în scenă' : undefined;

  if (needsRun)
    return (
      <div className="pricebar pricebar--todo glass" aria-live="polite" ref={box}>
        <div className="pricebar__row">
          <span className="muted small">
            {EST_LABEL[e.status]}
            {snap.version_id && <> · {versionLabel(snap)}</>}
          </span>
          {e.status === 'stale' && (e.total_minor ?? 0) > 0 && <b className="price price--old">{lei(e.total_minor)}</b>}
        </div>
        {e.status === 'incomplete' && e.missing?.length ? <span className="small warn">Lipsește: {e.missing.join(', ')}</span> : null}
        <button type="button" className="btn btn-primary pricebar__run" onClick={() => void estimate()} disabled={busy || invalid} title={blockedWhy}>
          {e.status === 'not_calculated' ? 'Calculează prețul' : 'Recalculează prețul'}
        </button>
      </div>
    );

  return (
    <div className="pricebar glass" aria-live="polite" ref={box}>
      <div className="pricebar__main">
        <span className="muted small">
          {EST_LABEL[e.status]}
          {snap.version_id && <> · {versionLabel(snap)}</>}
          {e.delivery_days ? <> · ~{e.delivery_days} zile</> : null}
        </span>
        <b className={`price ${e.status === 'calculating' ? 'is-dim' : ''}`}>{e.status === 'calculating' ? <span className="shimmer">{lei(e.total_minor)}</span> : lei(e.total_minor)}</b>
        <span className="pricebar__meta">
          {parts.length > 0 && <span className="small muted">cu {parts.join(', ')}</span>}
          {e.budget_status === 'over' && <span className="pill pill-warn">peste buget cu {lei(e.over_budget_minor)}</span>}
          {e.budget_status === 'within' && <span className="pill pill-ok">în buget</span>}
        </span>
      </div>
      <button type="button" className="btn btn-primary" onClick={() => void openOffer()} disabled={!canOffer} title={blockedWhy}>
        Vezi oferta
      </button>
    </div>
  );
}

// ---------- versiuni ----------

export function VersionControls() {
  const versions = useApp((s) => s.versions);
  const current = useApp((s) => s.snapshot?.version_id);
  const currentLabel = useApp((s) => versionLabel(s.snapshot));
  const redoStack = useApp((s) => s.redo);
  const busy = useApp((s) => s.busy);
  const [open, setOpen] = useState(false);
  const canUndo = useMemo(() => !!undoTarget(), [versions, current]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!current) return null;
  return (
    <div className="versions glass">
      <button type="button" className="icon-btn" aria-label="Anulează" title="Anulează (Ctrl+Z)" disabled={!canUndo || busy} onClick={undo}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <path d="M5 4L2 7l3 3M2.5 7H10a3.5 3.5 0 010 7H7" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" className="icon-btn" aria-label="Refă" title="Refă (Ctrl+Shift+Z)" disabled={!redoStack.length || busy} onClick={redo}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <path d="M11 4l3 3-3 3M13.5 7H6a3.5 3.5 0 000 7h3" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" className="versions__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {currentLabel}
      </button>
      {open && (
        <div className="popover glass" role="dialog" aria-label="Istoricul versiunilor">
          <h4>Istoric</h4>
          <ol className="history">
            {[...versions].reverse().map((v) => (
              <li key={v.id} className={v.id === current ? 'is-current' : ''}>
                <span className="history__id">{shortVersion(v)}</span>
                <span className="history__desc">
                  {v.description}
                  <em className="muted small">{v.author === 'design_agent' ? 'asistentul' : v.author === 'client' ? 'tu' : v.author === 'staff' ? 'atelierul' : 'sistem'}</em>
                </span>
                {v.id !== current && (
                  <button
                    type="button"
                    className="btn btn-quiet btn-xs"
                    disabled={busy}
                    onClick={() => {
                      setOpen(false);
                      void restore(v.id);
                    }}
                  >
                    Revino aici
                  </button>
                )}
              </li>
            ))}
          </ol>
          <p className="muted small">Revenirea creează o versiune nouă; nimic nu se pierde.</p>
        </div>
      )}
    </div>
  );
}

// ---------- vederi ----------

export function ViewControls() {
  const view = useApp((s) => s.view);
  const interior = useApp((s) => s.interior);
  const hasFurniture = useApp((s) => !!s.snapshot?.furniture.length);
  const setView = (mode: '3d' | 'front' | 'top') => useApp.setState({ view: { mode, nonce: view.nonce + 1 } });
  return (
    <div className="viewbar glass" role="toolbar" aria-label="Vedere">
      {(
        [
          ['3d', '3D'],
          ['front', 'Din față'],
          ['top', 'De sus'],
        ] as const
      ).map(([m, l]) => (
        <button key={m} type="button" className={view.mode === m ? 'is-on' : ''} aria-pressed={view.mode === m} onClick={() => setView(m)}>
          {l}
        </button>
      ))}
      {hasFurniture && (
        <button type="button" className={interior ? 'is-on' : ''} aria-pressed={interior} onClick={() => useApp.setState({ interior: !interior })}>
          Interior
        </button>
      )}
    </div>
  );
}

// ---------- jurnalul agenților ----------

const FILTERS: (Protocol | 'toate')[] = ['toate', 'AG-UI', 'A2UI', 'A2A', 'MCP', 'LangGraph', 'REST'];

export function ActivityDrawer() {
  const open = useApp((s) => s.activityOpen);
  const rows = useApp((s) => s.activity);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('toate');
  const shown = useMemo(() => (filter === 'toate' ? rows : rows.filter((r) => r.protocol === filter)).slice().reverse(), [rows, filter]);
  if (!open) return null;
  return (
    <aside className="drawer glass" aria-label="Ce fac agenții">
      <header className="drawer__head">
        <h3>Ce fac agenții</h3>
        <button type="button" className="icon-btn" aria-label="Închide" onClick={() => useApp.setState({ activityOpen: false })}>
          ×
        </button>
      </header>
      <p className="muted small">Frontendul vorbește doar AG-UI, A2UI și REST. Apelurile A2A și MCP apar aici ca urme trimise de backend.</p>
      <div className="filters" role="radiogroup" aria-label="Protocol">
        {FILTERS.map((f) => (
          <button key={f} type="button" role="radio" aria-checked={filter === f} className={`chip ${filter === f ? 'is-on' : ''}`} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      <ol className="log">
        {shown.map((r) => (
          <li key={r.id}>
            <span className={`proto proto--${r.protocol.replace(/[^a-z0-9]/gi, '').toLowerCase()}`}>{r.protocol}</span>
            <span className="log__label">{r.label}</span>
            {r.detail && <span className="log__detail">{r.detail}</span>}
            <time className="log__ts">{new Date(r.ts).toLocaleTimeString('ro-RO')}</time>
          </li>
        ))}
        {!shown.length && <li className="muted small">Nimic încă. Scrie ceva asistentului.</li>}
      </ol>
    </aside>
  );
}

// ---------- notificări ----------

export function Toast() {
  const n = useApp((s) => s.notice);
  if (!n) return null;
  return (
    <div className={`toast toast--${n.kind}`} role={n.kind === 'error' ? 'alert' : 'status'} key={n.id}>
      {n.text}
    </div>
  );
}
