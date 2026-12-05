// Ecranul atelierului (rol staff). Text mare, ținte mari: e gândit pentru tableta din hală.
// Deciziile cu efect real (aprovizionare, aprobare tehnică, producție) sunt mereu ale unui om.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AccessRequest, InventoryItem, Order, OrderStatus } from '../../contract/snapshot';
import { api, capabilities, newKey, usingMock } from '../../api';
import { session } from '../../api/session';
import { useApp, logActivity, notify } from '../../state/store';
import { handleError } from '../../state/actions';
import { lei } from '../../lib/model';
import { FurniturePreview } from '../../three/Viewer';
import { downloadDocument } from '../../lib/download';
import { CatalogPanel } from './Catalog';

const STATUS: Record<OrderStatus, string> = {
  awaiting_payment: 'Așteaptă avansul',
  paid: 'Plătită',
  documentation: 'Documentație în lucru',
  technical_review: 'De verificat',
  approved: 'Aprobată',
  in_production: 'În producție',
  delivered: 'Livrată',
};

const DOC_LABEL: Record<OrderDocument['type'], string> = {
  bom: 'Lista de materiale',
  cut_list: 'Lista de debitare',
  nesting: 'Plan de debitare',
  dxf: 'DXF pentru CNC',
  report: 'Raport de producție',
  assembly: 'Plan de asamblare',
};

/** UUID-urile backendului real sunt lungi: primele 8 caractere ajung pentru identificare. */
const shortId = (id: string) => (id.length > 12 ? id.slice(0, 8) : id);

export function Workshop() {
  const materials = useApp((s) => s.materials);
  const [orders, setOrders] = useState<Order[]>([]);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<'comenzi' | 'stoc' | 'cereri' | 'catalog' | 'sistem'>('comenzi');
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [o, r, i] = await Promise.all([api.listOrders(), api.listAccessRequests(), api.getInventory()]);
      setOrders(o);
      setRequests(r);
      setInventory(i);
      setLoaded(true);
    } catch (e) {
      handleError(e, 'Nu pot încărca datele atelierului.');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);

  const open = orders.find((o) => o.id === openId) ?? null;
  const pending = requests.filter((r) => r.status === 'pending');
  const replace = (o: Order) => setOrders((list) => list.map((x) => (x.id === o.id ? o : x)));
  const name = (id: string) => materials[id]?.name ?? id;
  const exportOrders = async () => {
    try {
      const blob = await api.exportOrdersCsv!();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `comenzi-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      handleError(e, 'Exportul nu s-a descărcat.');
    }
  };

  return (
    <main className="shop">
      <nav className="shop__tabs" role="tablist" aria-label="Secțiuni">
        {(
          [
            ['comenzi', `Comenzi${orders.length ? ` (${orders.length})` : ''}`],
            ['cereri', `Cereri AI${pending.length ? ` (${pending.length})` : ''}`],
            ['stoc', 'Stoc plăci'],
            ['catalog', 'Catalog'],
            ['sistem', 'Cum lucrează sistemul'],
          ] as const
        ).filter(([id]) => (id !== 'stoc' || capabilities.inventory) && (id !== 'catalog' || (session.admin && !!api.adminCatalog))).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-on' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {tab === 'comenzi' &&
        (open ? (
          <OrderDetail order={open} onBack={() => setOpenId(null)} onChange={replace} name={name} />
        ) : (
          <section className="shop__list">
            {api.exportOrdersCsv && orders.length > 0 && (
              <div className="shop__actions">
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => void exportOrders()}>
                  Export comenzi pentru contabilitate (CSV)
                </button>
              </div>
            )}
            {!loaded && <p className="muted">Se încarcă…</p>}
            {loaded && !orders.length && <p className="muted">Nicio comandă încă. Acceptă o ofertă ca client și apare aici.</p>}
            {orders.map((o) => {
              const blocking = o.documentation.blockers.filter((b) => b.severity === 'blocking' && !b.resolved).length;
              return (
                <button key={o.id} type="button" className="order-row" onClick={() => setOpenId(o.id)}>
                  <span className="order-row__id">{shortId(o.id)}</span>
                  <span className="order-row__main">
                    <b>{o.title}</b>
                    <span className="muted">
                      {o.client.company_name ? `${o.client.company_name} (CUI ${o.client.cui})` : o.client.name}, {o.client.city}
                    </span>
                  </span>
                  <span className={`status status--${o.status}`}>{STATUS[o.status]}</span>
                  {blocking > 0 && o.status !== 'in_production' && <span className="pill pill-warn">{blocking} blocaj</span>}
                  <span className="order-row__sum">{lei(o.total_minor)}</span>
                </button>
              );
            })}
          </section>
        ))}

      {tab === 'cereri' && (
        <section className="shop__panel">
          <h2>Cereri de acces AI</h2>
          <p className="muted">Clienții care au atins limita de folosire a asistentului pot cere mai mult. Proiectul lor rămâne editabil manual oricum.</p>
          {!requests.length && <p className="muted">Nicio cerere.</p>}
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

      {tab === 'stoc' && (
        <section className="shop__panel">
          <h2>Stoc plăci</h2>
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

      {tab === 'catalog' && <CatalogPanel />}
      {tab === 'sistem' && <SystemInfo />}
    </main>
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

function OrderDetail({ order: o, onBack, onChange, name }: { order: Order; onBack: () => void; onChange: (o: Order) => void; name: (id: string) => string }) {
  const [working, setWorking] = useState(false);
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
  const canRelease = o.status === 'approved' && !shortage && !o.production_authorized && o.payment.status === 'confirmed';
  const unpaid = o.payment.status !== 'confirmed';
  const approveWhy = o.status === 'technical_review' && blockersGate ? `Rezolvă întâi ${openBlockers.length === 1 ? 'blocajul' : `cele ${openBlockers.length} blocaje`} din dreapta.` : '';
  const releaseWhy = o.status !== 'approved' ? 'Întâi aprobarea tehnică.' : shortage ? 'Lipsesc plăci din stoc.' : unpaid ? 'Întâi avansul.' : '';
  const assessment = o.internal?.assessment;

  const checklist = useMemo(
    () => [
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

  return (
    <section className="detail">
      <header className="detail__head">
        <button type="button" className="btn btn-quiet" onClick={onBack}>
          Înapoi la comenzi
        </button>
        <div>
          <h2>
            {shortId(o.id)} · {o.title}
          </h2>
          <p className="muted">
            {o.client.name}, {o.client.city} · {o.client.phone} · versiunea {shortId(o.version_id)} · {lei(o.total_minor)}
          </p>
          {o.client.company_name && (
            <p className="muted small">
              {o.client.company_name} · CUI {o.client.cui}
              {o.client.reg_com ? ` · ${o.client.reg_com}` : ''}
            </p>
          )}
          {o.confirmation && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => void downloadDocument(o.confirmation!)}>
              Confirmarea comenzii (PDF)
            </button>
          )}
        </div>
        <span className={`status status--${o.status}`}>{STATUS[o.status]}</span>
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

          {api.recordPayment && o.payment.status === 'pending' && <RecordPayment order={o} working={working} act={act} />}

          {o.documentation.documents.length > 0 && (
            <div className="card">
              <h3>Documente</h3>
              <ul className="docs-list">
                {o.documentation.documents.map((d) => (
                  <li key={d.id}>
                    <span>
                      {DOC_LABEL[d.type] ?? d.name}
                      {d.status === 'preliminary' && <em className="pill pill-warn">preliminar</em>}
                    </span>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => void downloadDocument(d)}>
                      Descarcă
                    </button>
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
      <h2>Cum lucrează sistemul</h2>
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
