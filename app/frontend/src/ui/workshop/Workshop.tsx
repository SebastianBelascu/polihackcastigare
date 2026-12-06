// Ecranul atelierului (rol staff): bară laterală cu secțiuni, „Azi” cu ce e de făcut, tabloul
// comenzilor și comanda deschisă într-un panou lateral. Ctrl+K caută orice.
// Deciziile cu efect real (aprovizionare, aprobare tehnică, producție) sunt mereu ale unui om.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccessRequest, InventoryItem, Order, OrderDocument } from '../../contract/snapshot';
import { api, capabilities, newKey, usingMock } from '../../api';
import { session } from '../../api/session';
import { useApp, logActivity, notify } from '../../state/store';
import { handleError } from '../../state/actions';
import { lei } from '../../lib/model';
import { FurniturePreview } from '../../three/Viewer';
import { downloadDocument } from '../../lib/download';
import { XLSX_MIME } from '../../lib/files';
import { openViewer, type ViewDoc } from '../../state/viewer';
import { CatalogPanel } from './Catalog';
import { Overview } from './Overview';
import { OffersPanel, ReviewForm } from './Offers';
import { StockPanel } from './Stock';
import { ArchivePanel } from './Archive';
import { roDate } from './office';
import { OrdersPanel } from './Orders';
import { TodayPanel } from './Today';
import { CommandPalette } from './CommandPalette';
import { LANES, STATUS, clientName, due, laneOf, shortId } from './pipeline';

export type Section = 'azi' | 'comenzi' | 'oferte' | 'stoc' | 'arhiva' | 'rapoarte' | 'catalog' | 'cereri' | 'sistem';
/** Back office-ul există doar dacă serverul are rutele /admin/*. */
const office = !!api.adminOverview;
const SECTION_KEY = 'cota.shop.section';

const DOC_LABEL: Record<OrderDocument['type'], string> = {
  bom: 'Lista de materiale',
  cut_list: 'Lista de debitare',
  nesting: 'Plan de debitare',
  dxf: 'DXF pentru CNC',
  report: 'Raport de producție',
  assembly: 'Plan de asamblare',
};

/** Un document al comenzii, pentru vizualizator. */
const asView = (d: OrderDocument, label: string): ViewDoc => ({
  key: d.id,
  name: d.name,
  mime: d.mime,
  meta: [label, d.status === 'preliminary' && 'preliminar'].filter(Boolean).join(' · '),
  load: () => api.download(d),
});

const LANE_RANK = Object.fromEntries([...LANES.map((l, i) => [l.id, i]), ['rejected', 99]]) as Record<string, number>;
const isTyping = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');

export function Workshop() {
  const materials = useApp((s) => s.materials);
  const [orders, setOrders] = useState<Order[]>([]);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [section, setSection] = useState<Section>(() => (localStorage.getItem(SECTION_KEY) as Section) || 'azi');
  const [loaded, setLoaded] = useState(false);
  const [palette, setPalette] = useState(false);

  // o singură reîncărcare odată: dacă backendul răspunde greu, nu se adună cereri peste cereri
  const loading = useRef(false);
  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const [o, r, i] = await Promise.all([api.listOrders(), api.listAccessRequests(), api.getInventory()]);
      setOrders(o);
      setRequests(r);
      setInventory(i);
      setLoaded(true);
    } catch (e) {
      handleError(e, 'Nu pot încărca datele atelierului.');
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    // la 10 s și doar cât fila e la vedere; când revii pe filă, se reîncarcă imediat
    const tick = () => {
      if (!document.hidden) void load();
    };
    const t = window.setInterval(tick, 10000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  const pending = requests.filter((r) => r.status === 'pending');
  const replace = (o: Order) => setOrders((list) => list.map((x) => (x.id === o.id ? o : x)));
  const name = (id: string) => materials[id]?.name ?? id;
  const toConfirm = orders.filter((o) => laneOf(o) === 'confirm').length;
  const late = orders.filter((o) => due(o).tone === 'late').length;

  const sections = useMemo(() => {
    const all: { id: Section; label: string; badge?: number; hot?: boolean; group: 'main' | 'more'; show: boolean }[] = [
      { id: 'azi', label: 'Azi', group: 'main', show: true },
      { id: 'comenzi', label: 'Comenzi', badge: late || undefined, hot: late > 0, group: 'main', show: true },
      { id: 'oferte', label: 'Oferte', badge: (api.reviewOrder && toConfirm) || undefined, hot: toConfirm > 0, group: 'main', show: !!api.adminOffers },
      { id: 'stoc', label: api.adminStock ? 'Stoc și aprovizionare' : 'Stoc plăci', group: 'main', show: !!api.adminStock || capabilities.inventory },
      { id: 'arhiva', label: 'Arhivă', group: 'main', show: !!api.archive },
      { id: 'rapoarte', label: 'Rapoarte', group: 'main', show: office },
      { id: 'catalog', label: 'Catalog', group: 'more', show: session.admin && !!api.adminCatalog },
      { id: 'cereri', label: 'Cereri AI', badge: pending.length || undefined, group: 'more', show: true },
      { id: 'sistem', label: 'Despre sistem', group: 'more', show: true },
    ];
    return all.filter((s) => s.show);
  }, [late, toConfirm, pending.length]);

  const current: Section = sections.some((s) => s.id === section) ? section : 'azi';
  const go = useCallback((s: Section) => {
    setSection(s);
    localStorage.setItem(SECTION_KEY, s);
  }, []);
  const openOrder = useCallback((id: string) => setOpenId(id), []);

  // ordinea din tablou, pentru ↑ ↓ în panoul comenzii
  const sequence = useMemo(() => [...orders].sort((a, b) => LANE_RANK[laneOf(a)] - LANE_RANK[laneOf(b)]).map((o) => o.id), [orders]);
  const open = orders.find((o) => o.id === openId) ?? null;
  const step = (d: 1 | -1) => {
    const i = sequence.indexOf(openId ?? '');
    const next = sequence[i + d];
    if (next) setOpenId(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (palette || isTyping(e.target) || useApp.getState().notice?.kind === 'error') return;
      if (e.key === 'Escape' && openId) setOpenId(null);
      else if (openId && (e.key === 'ArrowDown' || e.key === 'j')) {
        e.preventDefault();
        step(1);
      } else if (openId && (e.key === 'ArrowUp' || e.key === 'k')) {
        e.preventDefault();
        step(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const exportName = () => `comenzi-${new Date().toISOString().slice(0, 10)}.xlsx`;
  const exportOrders = async () => {
    try {
      const blob = await api.exportOrders!();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportName();
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      handleError(e, 'Exportul nu s-a descărcat.');
    }
  };
  const viewExport = () =>
    openViewer({ key: 'export-comenzi', name: exportName(), mime: XLSX_MIME, meta: 'Export pentru contabilitate', load: () => api.exportOrders!() });

  const seqAt = sequence.indexOf(openId ?? '');

  return (
    <div className={`shopframe ${open ? 'has-panel' : ''}`}>
      <aside className="sidenav" aria-label="Secțiuni">
        <button type="button" className="sidenav__search" onClick={() => setPalette(true)}>
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.6" fill="none" />
            <path d="M10.6 10.6 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span>Caută</span>
          <kbd>Ctrl K</kbd>
        </button>
        <nav>
          {sections
            .filter((s) => s.group === 'main')
            .map((s) => (
              <NavItem key={s.id} s={s} on={current === s.id} onClick={() => go(s.id)} />
            ))}
          <p className="sidenav__group">Administrare</p>
          {sections
            .filter((s) => s.group === 'more')
            .map((s) => (
              <NavItem key={s.id} s={s} on={current === s.id} onClick={() => go(s.id)} />
            ))}
        </nav>
      </aside>

      <main className="shop">
        {current === 'azi' && <TodayPanel orders={orders} requests={requests} loaded={loaded} onOpen={openOrder} go={go} />}

        {current === 'comenzi' && (
          <>
            <header className="shop__head">
              <h1>Comenzi</h1>
              <p className="muted">De la confirmare până la livrare. Clic pe o comandă ca s-o deschizi alături; ↑ ↓ trec la următoarea.</p>
            </header>
            <OrdersPanel
              orders={orders}
              loaded={loaded}
              openId={openId}
              onOpen={openOrder}
              actions={
                api.exportOrders && orders.length > 0 ? (
                  <span className="row-gap">
                    <button type="button" className="btn btn-quiet btn-sm" onClick={viewExport}>
                      Export contabilitate
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm" title="Descarcă Excel" aria-label="Descarcă exportul Excel" onClick={() => void exportOrders()}>
                      ↓ Excel
                    </button>
                  </span>
                ) : null
              }
            />
          </>
        )}

        {current === 'cereri' && (
          <section className="shop__panel">
            <header className="shop__head">
              <h1>Cereri de acces AI</h1>
              <p className="muted">Clienții care au atins limita de folosire a asistentului pot cere mai mult. Proiectul lor rămâne editabil manual oricum.</p>
            </header>
            {!requests.length && <p className="empty">Nicio cerere.</p>}
            <ul className="requests">
              {requests.map((r) => (
                <li key={r.id}>
                  <div>
                    <b>Proiect {r.project_id.slice(-6)}</b>
                    <span className="muted">
                      {r.used_tokens.toLocaleString('ro-RO')} / {r.limit_tokens.toLocaleString('ro-RO')} · {new Date(r.created_at).toLocaleString('ro-RO')}
                    </span>
                    {r.reason && <q>{r.reason}</q>}
                  </div>
                  {r.status === 'pending' ? (
                    <div className="row-gap">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={async () => {
                          try {
                            logActivity('REST', 'POST /ai-access-requests/decision', 'approve');
                            await api.decideAccessRequest(r.id, { decision: 'approve', extra_tokens: 40000 });
                            notify('Acces aprobat.', 'success');
                            void load();
                          } catch (e) {
                            handleError(e);
                          }
                        }}
                      >
                        Aprobă
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet"
                        onClick={async () => {
                          try {
                            await api.decideAccessRequest(r.id, { decision: 'reject' });
                            void load();
                          } catch (e) {
                            handleError(e);
                          }
                        }}
                      >
                        Respinge
                      </button>
                    </div>
                  ) : (
                    <span className={`pill ${r.status === 'approved' ? 'pill-ok' : 'pill-warn'}`}>{r.status === 'approved' ? 'aprobată' : 'respinsă'}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {current === 'rapoarte' && (
          <>
            <header className="shop__head">
              <h1>Rapoarte</h1>
              <p className="muted">Oferte, comenzi și conversie pe perioade.</p>
            </header>
            <Overview go={(t) => go(t)} />
          </>
        )}
        {current === 'oferte' && (
          <>
            <header className="shop__head">
              <h1>Oferte</h1>
            </header>
            <OffersPanel orders={orders} onOpenOrder={openOrder} onChanged={() => void load()} />
          </>
        )}
        {current === 'arhiva' && (
          <>
            <header className="shop__head">
              <h1>Arhivă proiecte</h1>
            </header>
            <ArchivePanel onOpenOrder={openOrder} />
          </>
        )}
        {current === 'stoc' && (
          <header className="shop__head">
            <h1>{api.adminStock ? 'Stoc și aprovizionare' : 'Stoc plăci'}</h1>
          </header>
        )}
        {current === 'stoc' && api.adminStock && <StockPanel onOpenOrder={openOrder} />}

        {current === 'stoc' && !api.adminStock && (
          <section className="shop__panel">
            <table className="table">
              <thead>
                <tr>
                  <th>Material</th>
                  <th>În stoc</th>
                  <th>Rezervate</th>
                  <th>Libere</th>
                </tr>
              </thead>
              <tbody>
                {inventory.map((i) => (
                  <tr key={i.material_id}>
                    <td>{name(i.material_id)}</td>
                    <td>{i.sheets}</td>
                    <td>{i.reserved}</td>
                    <td className={i.sheets - i.reserved <= 0 ? 'warn' : ''}>{i.sheets - i.reserved}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {current === 'catalog' && (
          <>
            <header className="shop__head">
              <h1>Catalog</h1>
            </header>
            <CatalogPanel />
          </>
        )}
        {current === 'sistem' && <SystemInfo />}
      </main>

      {open && (
        <OrderDetail
          key={open.id}
          order={open}
          onClose={() => setOpenId(null)}
          onChange={replace}
          onReload={() => void load()}
          name={name}
          position={seqAt >= 0 ? `${seqAt + 1} din ${sequence.length}` : ''}
          onPrev={seqAt > 0 ? () => step(-1) : undefined}
          onNext={seqAt >= 0 && seqAt < sequence.length - 1 ? () => step(1) : undefined}
        />
      )}

      {palette && (
      <CommandPalette
        onClose={() => setPalette(false)}
        orders={orders}
        sections={sections}
        onOpenOrder={openOrder}
        go={go}
      />
      )}
    </div>
  );
}

function NavItem({ s, on, onClick }: { s: { id: Section; label: string; badge?: number; hot?: boolean }; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`sidenav__item ${on ? 'is-on' : ''}`} aria-current={on ? 'page' : undefined} onClick={onClick}>
      <NavIcon id={s.id} />
      <span>{s.label}</span>
      {s.badge ? <em className={s.hot ? 'is-hot' : ''}>{s.badge}</em> : null}
    </button>
  );
}

const ICONS: Record<Section, string> = {
  azi: 'M3 6.5 8 2.5l5 4V13a.5.5 0 0 1-.5.5H10V10H6v3.5H3.5A.5.5 0 0 1 3 13Z',
  comenzi: 'M2.5 3h3v10h-3zM6.5 3h3v6h-3zM10.5 3h3v8h-3z',
  oferte: 'M4 1.8h5.5L12.5 5v9.2H4ZM9.5 1.8V5h3M6 8h4.5M6 10.5h4.5',
  stoc: 'M2 5.5 8 2.5l6 3v7l-6 3-6-3ZM2 5.5l6 3 6-3M8 8.5v7',
  arhiva: 'M2 3h12v3H2ZM3 6v7.5h10V6M6.5 8.5h3',
  rapoarte: 'M2.5 13.5h11M4 11V8M7 11V4.5M10 11V6.5M13 11V3',
  catalog: 'M3 2.5h4.5v4.5H3ZM9 2.5h4.5v4.5H9ZM3 9h4.5v4.5H3ZM9 9h4.5v4.5H9Z',
  cereri: 'M2.5 3.5h11v7.5H7l-3 2.5V11H2.5Z',
  sistem: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 7.2v4M8 4.8v.1',
};

function NavIcon({ id }: { id: Section }) {
  return (
    <svg width="17" height="17" viewBox="0 0 16 16" aria-hidden>
      <path d={ICONS[id]} stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// ---------- avansul, înregistrat de atelier (doar backendul real) ----------

function RecordPayment({ order: o, working, act }: { order: Order; working: boolean; act: (label: string, fn: () => Promise<Order>, ok?: string) => Promise<void> }) {
  const [ref, setRef] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const ready = ref.trim().length >= 4 && !!file;
  return (
    <div className="card">
      <h3>Avansul</h3>
      <p className="small muted">
        {o.payment.deposit_minor ? `De primit: ${lei(o.payment.deposit_minor)}. ` : ''}Înregistrează plata după ce apare în extras. Aplicația nu încasează bani; doar notează dovada.
      </p>
      <label className="field">
        <span>Referința din extras</span>
        <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="ex. OP 1234" />
      </label>
      <label className="field">
        <span>Dovada (PDF sau poză)</span>
        <input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <button
        type="button"
        className="btn btn-primary"
        disabled={!ready || working}
        onClick={() => file && void act('POST /accounting/payments', () => api.recordPayment!(o.id, { bank_reference: ref.trim(), evidence: file }), 'Avansul a fost înregistrat.')}
      >
        Înregistrează avansul
      </button>
    </div>
  );
}

// ---------- blocajele de fabricație, verificate de tehnician (doar backendul real) ----------

const NOTE_MIN = 10;

function Blockers({ order: o, working, act }: { order: Order; working: boolean; act: (label: string, fn: () => Promise<Order>, ok?: string) => Promise<void> }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const editable = o.status === 'technical_review';
  const blocking = o.documentation.blockers.filter((b) => b.severity === 'blocking');
  const left = blocking.filter((b) => !b.resolved).length;

  const save = async (source: string) => {
    await act('POST /blockers/resolve', () => api.resolveBlocker!(o.id, { blocker: source, note: note.trim() }), 'Blocajul e marcat ca verificat.');
    setEditing(null);
    setNote('');
  };

  return (
    <>
      {blocking.length > 0 && (
        <p className="small muted">
          {left ? `Agentul nu poate garanta ${left === 1 ? 'un lucru' : `${left} lucruri`}. Verifică-le în atelier și notează ce ai stabilit; aprobarea se deblochează după ultimul.` : 'Toate blocajele au fost verificate. Poți aproba tehnic.'}
        </p>
      )}
      <ul className="blockers">
        {o.documentation.blockers.map((b) => {
          const key = b.source ?? b.message;
          const open = editing === key;
          return (
            <li key={key} className={b.resolved ? 'is-resolved' : b.severity === 'blocking' ? 'is-error' : 'is-warn'}>
              <p className="blockers__msg">{b.message}</p>
              {b.resolved ? (
                <p className="blockers__note">
                  <span className="pill pill-ok">verificat</span> {b.resolved.note}
                  <span className="muted small"> · {new Date(b.resolved.at).toLocaleString('ro-RO', { dateStyle: 'short', timeStyle: 'short' })}</span>
                </p>
              ) : b.severity === 'blocking' && editable && b.source ? (
                open ? (
                  <div className="blockers__form">
                    <label className="field">
                      <span>Ce ai verificat sau stabilit?</span>
                      <textarea
                        rows={3}
                        value={note}
                        autoFocus
                        maxLength={2000}
                        placeholder="ex. Balamale cu cupă de 35 mm la 22 mm de margine; toleranță îmbinări ±0,5 mm."
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </label>
                    <div className="row-gap">
                      <button type="button" className="btn btn-primary" disabled={working || note.trim().length < NOTE_MIN} onClick={() => void save(b.source!)}>
                        Marchează verificat
                      </button>
                      <button type="button" className="btn btn-quiet" disabled={working} onClick={() => setEditing(null)}>
                        Renunță
                      </button>
                    </div>
                    {note.trim().length < NOTE_MIN && <p className="small muted">Scrie cel puțin {NOTE_MIN} caractere; nota rămâne la dosarul comenzii.</p>}
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={working}
                    onClick={() => {
                      setEditing(key);
                      setNote('');
                    }}
                  >
                    Am verificat
                  </button>
                )
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---------- detaliul comenzii ----------

function OrderDetail({
  order: o,
  onClose,
  onChange,
  onReload,
  name,
  position,
  onPrev,
  onNext,
}: {
  order: Order;
  onClose: () => void;
  onChange: (o: Order) => void;
  onReload: () => void;
  name: (id: string) => string;
  position: string;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [working, setWorking] = useState(false);
  const docs = useMemo(() => o.documentation.documents.map((d) => asView(d, DOC_LABEL[d.type] ?? d.name)), [o.documentation.documents]);
  const act = async (label: string, fn: () => Promise<Order>, ok?: string) => {
    setWorking(true);
    try {
      logActivity('REST', label);
      onChange(await fn());
      if (ok) notify(ok, 'success');
    } catch (e) {
      handleError(e);
    } finally {
      setWorking(false);
    }
  };

  const shortage = o.materials.some((m) => m.missing > 0);
  const docsReady = o.documentation.status === 'preliminary' || o.documentation.status === 'approved';
  const openBlockers = o.documentation.blockers.filter((b) => b.severity === 'blocking' && !b.resolved);
  // pe backendul real blocajele se rezolvă unul câte unul; mock-ul le închide singur la aprobare
  const blockersGate = !!api.resolveBlocker && openBlockers.length > 0;
  const canApprove = o.status === 'technical_review' && docsReady && !blockersGate;
  // cu back office, producția pornește doar după confirmarea firmei
  const reviewGate = !!api.reviewOrder && o.company_review?.decision !== 'accepted';
  const canRelease = o.status === 'approved' && !shortage && !o.production_authorized && o.payment.status === 'confirmed' && !reviewGate;
  const unpaid = o.payment.status !== 'confirmed';
  const approveWhy = o.status === 'technical_review' && blockersGate ? `Rezolvă întâi ${openBlockers.length === 1 ? 'blocajul' : `cele ${openBlockers.length} blocaje`} de mai jos.` : '';
  const releaseWhy = o.status === 'rejected' ? 'Comanda a fost refuzată de firmă.' : reviewGate ? 'Întâi confirmarea comenzii de către firmă.' : o.status !== 'approved' ? 'Întâi aprobarea tehnică.' : shortage ? 'Lipsesc plăci din stoc.' : unpaid ? 'Întâi avansul.' : '';
  const assessment = o.internal?.assessment;

  const checklist = useMemo(
    () => [
      ...(api.reviewOrder ? [{ done: o.company_review?.decision === 'accepted', label: 'Confirmată de firmă' }] : []),
      { done: o.payment.status === 'confirmed', label: 'Avans primit' },
      { done: docsReady, label: 'Documentație generată' },
      ...(api.resolveBlocker && o.documentation.blockers.some((b) => b.severity === 'blocking')
        ? [{ done: !openBlockers.length, label: 'Blocaje verificate de tehnician' }]
        : []),
      ...(capabilities.inventory ? [{ done: !shortage, label: 'Materiale în stoc' }] : []),
      { done: ['approved', 'in_production', 'delivered'].includes(o.status), label: 'Aprobare tehnică' },
      { done: o.production_authorized, label: 'Pornită în producție' },
    ],
    [o, docsReady, shortage, openBlockers.length],
  );

  const lane = laneOf(o);
  const d = due(o);
  const laneAt = LANES.findIndex((l) => l.id === lane);

  return (
    <aside className="opanel" role="dialog" aria-label={`Comanda ${o.title}`}>
      <header className="opanel__bar">
        <div className="opanel__nav">
          <button type="button" className="icon-btn" aria-label="Comanda anterioară" title="Anterioara (↑)" disabled={!onPrev} onClick={onPrev}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" className="icon-btn" aria-label="Comanda următoare" title="Următoarea (↓)" disabled={!onNext} onClick={onNext}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <span className="muted small">{position}</span>
        </div>
        <button type="button" className="icon-btn" aria-label="Închide" title="Închide (Esc)" onClick={onClose}>
          ×
        </button>
      </header>

      <section className="detail">
        <header className="opanel__head">
          <span className="muted small">
            Comanda {shortId(o.id)} · primită {roDate(o.created_at)}
          </span>
          <h2>{o.title}</h2>
          <p className="opanel__client">
            <b>{clientName(o)}</b>
            {o.client.company_name ? ` · CUI ${o.client.cui}${o.client.reg_com ? ` · ${o.client.reg_com}` : ''}` : ''}
            <br />
            <span className="muted">
              {[o.client.company_name ? o.client.name : null, o.client.city, o.client.phone, o.client.email].filter(Boolean).join(' · ')}
            </span>
          </p>
          <div className="opanel__tags">
            <span className={`status status--${o.status}`}>{lane === 'confirm' ? 'De confirmat' : STATUS[o.status]}</span>
            {d.tone !== 'none' && <span className={`due due--${d.tone}`}>{d.label}</span>}
            <b className="opanel__sum">{lei(o.total_minor)}</b>
          </div>
          {lane !== 'rejected' && (
            <ol className="lanebar" aria-label="Etapa comenzii">
              {LANES.map((l, i) => (
                <li key={l.id} className={i < laneAt ? 'is-done' : i === laneAt ? 'is-now' : ''} title={l.hint}>
                  <i aria-hidden />
                  <span>{l.label}</span>
                </li>
              ))}
            </ol>
          )}
          {o.confirmation && (
            <button type="button" className="btn btn-quiet btn-sm opanel__conf" onClick={() => openViewer(asView(o.confirmation!, 'Confirmarea comenzii'))}>
              Confirmarea comenzii (PDF)
            </button>
          )}
        </header>

      <div className="detail__grid">
        <div className="detail__col">
          <div className="card">
            <FurniturePreview furniture={o.furniture ?? []} className="detail__canvas" />
          </div>

          <div className="card">
            <h3>Pași</h3>
            <ul className="checklist">
              {checklist.map((c) => (
                <li key={c.label} className={c.done ? 'is-done' : ''}>
                  <i aria-hidden />
                  {c.label}
                </li>
              ))}
            </ul>
            <div className="detail__actions">
              <button type="button" className="btn btn-primary btn-lg" disabled={!canApprove || working} title={approveWhy} onClick={() => void act('POST /technical-review', () => api.technicalReview(o.id, { decision: 'approve' }), 'Proiect aprobat tehnic.')}>
                Aprob tehnic
              </button>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                disabled={!canRelease || working}
                title={releaseWhy}
                onClick={() => void act('POST /release', () => api.releaseProduction(o.id, { idempotency_key: newKey() }), 'Comanda a intrat în producție.')}
              >
                Pornește producția
              </button>
            </div>
            {approveWhy ? (
              <p className="small muted">{approveWhy}</p>
            ) : (
              !canRelease && !o.production_authorized && o.status !== 'awaiting_payment' && releaseWhy && <p className="small muted">{releaseWhy}</p>
            )}
          </div>

          {api.reviewOrder && (
            <div className="card">
              <h3>Decizia firmei</h3>
              {!o.company_review && o.status !== 'rejected' ? (
                <>
                  <p className="small muted">Clientul a acceptat oferta online. Confirmă comanda și termenul promis, sau refuz-o cu un motiv pe care îl vede clientul.</p>
                  <ReviewForm orderId={o.id} onDone={onReload} />
                </>
              ) : o.company_review?.decision === 'accepted' ? (
                <p className="small">
                  <span className="pill pill-ok">confirmată</span> {o.company_review.by_email ? `de ${o.company_review.by_email} ` : ''}
                  {roDate(o.company_review.at, true)}
                  {o.company_review.delivery_date ? ` · termen promis ${roDate(o.company_review.delivery_date)}` : ''}
                  {o.company_review.note ? ` · ${o.company_review.note}` : ''}
                </p>
              ) : (
                <p className="small">
                  <span className="pill pill-error">refuzată</span> {o.company_review?.note}
                  <span className="muted"> · {roDate(o.company_review?.at, true)}</span>
                </p>
              )}
            </div>
          )}

          {api.recordPayment && o.payment.status === 'pending' && <RecordPayment order={o} working={working} act={act} />}

          {o.documentation.documents.length > 0 && (
            <div className="card">
              <h3>Documente</h3>
              <ul className="docs-list">
                {o.documentation.documents.map((d, i) => (
                  <li key={d.id}>
                    <span>
                      {DOC_LABEL[d.type] ?? d.name}
                      {d.status === 'preliminary' && <em className="pill pill-warn">preliminar</em>}
                    </span>
                    <span className="row-gap">
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => openViewer(docs, i)}>
                        Deschide
                      </button>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => void downloadDocument(d)}>
                        Descarcă
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="detail__col">
          {(o.documentation.explanation || o.documentation.blockers.length > 0) && (
            <div className="card">
              <h3>Ce spune agentul tehnic</h3>
              {o.documentation.explanation && <p>{o.documentation.explanation}</p>}
              {o.documentation.blockers.length > 0 &&
                (api.resolveBlocker ? (
                  <Blockers order={o} working={working} act={act} />
                ) : (
                  <ul className="issues">
                    {o.documentation.blockers.map((b) => (
                      <li key={b.code + b.message} className={b.severity === 'blocking' ? 'is-error' : 'is-warn'}>
                        {b.message}
                      </li>
                    ))}
                  </ul>
                ))}
            </div>
          )}

          {o.materials.length > 0 && (
            <div className="card">
              <h3>Materiale</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Placă</th>
                    <th>Necesar</th>
                    <th>În stoc</th>
                    <th>Lipsă</th>
                  </tr>
                </thead>
                <tbody>
                  {o.materials.map((m) => (
                    <tr key={m.material_id}>
                      <td>{name(m.material_id)}</td>
                      <td>{m.sheets_needed}</td>
                      <td>{m.sheets_in_stock}</td>
                      <td className={m.missing ? 'warn' : ''}>{m.missing || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {o.procurement && (
            <div className="card">
              <h3>Aprovizionare · {o.procurement.supplier}</h3>
              <p className="small muted">
                {o.procurement.lines.map((l) => `${l.sheets} × ${name(l.material_id)}`).join(', ')}
                {o.procurement.eta ? ` · sosire ${new Date(o.procurement.eta).toLocaleDateString('ro-RO')}` : ''}
              </p>
              <pre className="email">{o.procurement.email_draft}</pre>
              {o.procurement.status === 'proposed' ? (
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    disabled={working}
                    onClick={() => void act('POST /procurement/decision', () => api.decideProcurement(o.id, o.procurement!.id, { decision: 'approve' }), 'Comanda la furnizor a fost aprobată.')}
                  >
                    Aprob și trimit
                  </button>
                  <button type="button" className="btn btn-quiet btn-lg" disabled={working} onClick={() => void act('POST /procurement/decision', () => api.decideProcurement(o.id, o.procurement!.id, { decision: 'reject' }))}>
                    Respinge
                  </button>
                </div>
              ) : (
                <span className="pill">
                  {{ approved: 'aprobată', ordered: 'comandată', received: 'recepționată', rejected: 'respinsă', proposed: 'propusă' }[o.procurement.status]}
                </span>
              )}
              <p className="small muted">Agentul doar propune. Nimic nu pleacă la furnizor fără aprobarea ta.</p>
            </div>
          )}

          {o.internal && (
            <div className="card">
              <h3>Costuri interne</h3>
              <dl className="lines">
                {o.internal.cost_lines.map((l) => (
                  <div key={l.label} className="lines__row">
                    <dt>
                      {l.label}
                      {l.detail && <span className="muted small">{l.detail}</span>}
                    </dt>
                    <dd>{lei(l.amount_minor)}</dd>
                  </div>
                ))}
                <div className="lines__row lines__sub">
                  <dt>Cost total</dt>
                  <dd>{lei(o.internal.cost_total_minor)}</dd>
                </div>
                <div className="lines__row lines__sub">
                  <dt>Preț fără TVA · marjă {o.internal.margin_pct}%</dt>
                  <dd>{lei(o.internal.price_without_tax_minor)}</dd>
                </div>
              </dl>
              {o.internal.sheets.length > 0 && (
                <p className="small muted">Plăci: {o.internal.sheets.map((s) => `${s.sheets} × ${name(s.material_id)} (${Math.round(s.utilization * 100)}% folosit)`).join(', ')}</p>
              )}
              {assessment && (
                <details className="assessment">
                  <summary>
                    Evaluarea agentului de ofertare · complexitate {assessment.complexity}, risc {assessment.risk_level}, încredere {assessment.confidence}
                  </summary>
                  <ul>
                    {assessment.labor_estimates.map((l) => (
                      <li key={l.operation}>
                        {l.operation}: {l.person_hours} ore-om <span className="muted">({l.basis})</span>
                      </li>
                    ))}
                  </ul>
                  {assessment.assumptions.length > 0 && <p className="small">Presupuneri: {assessment.assumptions.join('; ')}</p>}
                  {assessment.recommendations.length > 0 && <p className="small">Recomandări: {assessment.recommendations.join('; ')}</p>}
                  {assessment.requires_review && <p className="small warn">Agentul cere o verificare umană a estimării.</p>}
                </details>
              )}
            </div>
          )}
        </div>
      </div>
      </section>
    </aside>
  );
}

// ---------- ce face fiecare parte ----------

function SystemInfo() {
  const projectId = useApp((s) => s.projectId);
  const demo = async (fn: 'reset' | 'quota') => {
    const { mockDemo } = await import('../../mock/server');
    if (fn === 'reset') {
      if (confirm('Ștergi toate datele demo din browser?')) mockDemo.reset();
    } else if (projectId) {
      mockDemo.quotaNearLimit(projectId);
      notify('Proiectul curent e acum aproape de limita AI.', 'success');
    }
  };
  return (
    <section className="shop__panel system">
      <header className="shop__head">
        <h1>Despre sistem</h1>
      </header>
      <p>
        Clientul își descrie mobilierul în cuvintele lui și îl vede în camera lui. Agenții AI propun și explică; calculele de preț, validarea și debitarea sunt deterministe; deciziile cu bani și
        producție rămân la oameni.
      </p>
      <table className="table">
        <thead>
          <tr>
            <th>Cine</th>
            <th>Ce face</th>
            <th>Ce nu face</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Agentul de design</td>
            <td>Înțelege cererile, propune modificări parametrice, explică de ce ceva nu se poate</td>
            <td>Nu salvează nimic fără validare; nu stabilește prețul</td>
          </tr>
          <tr>
            <td>Agentul de ofertare</td>
            <td>Estimează manopera, complexitatea și riscurile (prin A2A)</td>
            <td>Nu calculează prețul final; acela iese din formula atelierului</td>
          </tr>
          <tr>
            <td>Agentul de documentație și execuție</td>
            <td>Lista de piese, debitare, DXF preliminar, blocaje, propunere de aprovizionare</td>
            <td>Nu trimite comenzi la furnizor și nu pornește producția</td>
          </tr>
          <tr>
            <td>Motoarele deterministe</td>
            <td>Validare geometrică, nesting pe plăci, calcul de preț</td>
            <td>—</td>
          </tr>
          <tr>
            <td>Oamenii din atelier</td>
            <td>Aprobare tehnică, aprovizionare, pornirea producției, acces AI suplimentar</td>
            <td>—</td>
          </tr>
        </tbody>
      </table>
      {!usingMock && (
        <p className="small muted">
          Conectat la backendul real. Ce nu are încă rută acolo e ascuns: {[!capabilities.inventory && 'stocul și aprovizionarea', !capabilities.move && 'mutarea corpului', !capabilities.rotate && 'rotirea', !capabilities.demoPayment && 'plata demo', !capabilities.roomShapes && 'camera în L'].filter(Boolean).join(', ') || 'nimic'}.
        </p>
      )}
      <p className="small muted">LangGraph orchestrează în backend. Frontendul vorbește doar AG-UI (POST /agent), A2UI și REST; apelurile A2A și MCP le vezi în jurnalul „Ce fac agenții”.</p>

      {usingMock && (
        <div className="card">
          <h3>Unelte demo</h3>
          <p className="small muted">Apar doar cu backendul simulat.</p>
          <div className="row-gap">
            <button type="button" className="btn btn-quiet" onClick={() => void demo('quota')}>
              Adu proiectul curent aproape de limita AI
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => void demo('reset')}>
              Resetează datele demo
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
