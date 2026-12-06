// Ofertele firmei. Clientul acceptă online; firma confirmă (sau refuză, cu motiv) comanda
// înainte să intre în lucru. Producția nu pornește fără confirmare.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OfferRow, Order, StockOverview } from '../../contract/snapshot';
import { api } from '../../api';
import { handleError } from '../../state/actions';
import { logActivity, notify } from '../../state/store';
import { lei } from '../../lib/model';
import { roDate, sheets, STAGE } from './office';

type View = 'confirm' | 'waiting' | 'all';

const OFFER_STAGE: Record<OfferRow['stage'], [string, string]> = {
  awaiting_client: ['Așteaptă clientul', ''],
  accepted: ['Acceptată de client', 'pill-ok'],
  superseded: ['Neleasă', ''],
  expired: ['Expirată', ''],
  rejected: ['Refuzată', 'pill-error'],
};

const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

export function OffersPanel({ orders, onOpenOrder, onChanged }: { orders: Order[]; onOpenOrder: (id: string) => void; onChanged: () => void }) {
  const [view, setView] = useState<View>('confirm');
  const [offers, setOffers] = useState<OfferRow[] | null>(null);
  const [stock, setStock] = useState<StockOverview | null>(null);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const [o, s] = await Promise.all([api.adminOffers!(), api.adminStock ? api.adminStock() : Promise.resolve(null)]);
      setOffers(o);
      setStock(s);
    } catch (e) {
      handleError(e, 'Nu pot încărca ofertele.');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [load]);

  const toConfirm = orders.filter((o) => !o.company_review && o.status !== 'rejected' && !o.production_authorized);
  const waiting = (offers ?? []).filter((o) => o.stage === 'awaiting_client');
  const all = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (offers ?? []).filter((o) => !q || `${o.number} ${o.client} ${o.project_name} ${o.furniture.join(' ')}`.toLowerCase().includes(q));
  }, [offers, query]);

  const offerOf = (o: Order) => offers?.find((x) => x.order?.id === o.id);
  /** Plăcile comenzii față de ce e liber în depozit (fără ea). */
  const materialsOf = (o: Order) =>
    (stock?.materials ?? []).flatMap((m) => {
      const need = m.orders.find((x) => x.order_id === o.id);
      if (!need) return [];
      const freeForIt = m.on_hand - (m.reserved - need.sheets);
      return [{ name: m.name, need: need.sheets, free: Math.max(0, freeForIt), incoming: m.on_order }];
    });

  const decided = () => {
    void load();
    onChanged();
  };

  return (
    <section className="office">
      <div className="row-between">
        <div className="seg seg--inline" role="tablist" aria-label="Oferte">
          {(
            [
              ['confirm', `De confirmat (${toConfirm.length})`],
              ['waiting', `Așteaptă clientul (${waiting.length})`],
              ['all', 'Toate ofertele'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'is-on' : ''} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === 'confirm' && (
        <>
          <p className="muted">Clienții au acceptat online ofertele de mai jos. Verifică materialele și termenul, apoi confirmă comanda; abia după confirmare poate porni producția.</p>
          {!toConfirm.length && <p className="empty">Nicio comandă nu așteaptă confirmarea firmei.</p>}
          {toConfirm.map((o) => {
            const offer = offerOf(o);
            const mats = materialsOf(o);
            const short = mats.filter((m) => m.free < m.need);
            return (
              <article key={o.id} className="card confirm">
                <header className="confirm__head">
                  <div>
                    <h3>{o.title}</h3>
                    <p className="muted small">
                      {o.client.company_name ? `${o.client.company_name} (CUI ${o.client.cui}) · ` : ''}
                      {o.client.name}, {o.client.city} · {o.client.phone} · acceptată {roDate(o.created_at, true)}
                    </p>
                  </div>
                  <div className="confirm__sum">
                    <b>{lei(o.total_minor)}</b>
                    {offer?.order?.chosen && <span className="small muted">varianta {offer.order.chosen}</span>}
                  </div>
                </header>
                <div className="confirm__facts">
                  <div>
                    <span className="label">Oferta</span>
                    <span>{offer ? `${offer.number} din ${roDate(offer.created_at)}` : '—'}</span>
                  </div>
                  <div>
                    <span className="label">Documentația</span>
                    <span>{{ not_started: 'nepornită', running: 'în lucru', preliminary: 'preliminară, gata de verificat', approved: 'aprobată', failed: 'eșuată' }[o.documentation.status]}</span>
                  </div>
                  <div>
                    <span className="label">Avans</span>
                    <span>{o.payment.status === 'confirmed' ? 'încasat' : o.payment.deposit_minor ? `de primit ${lei(o.payment.deposit_minor)}` : 'nu se cere'}</span>
                  </div>
                </div>
                {mats.length > 0 && (
                  <div>
                    <span className="label">Plăci din depozit</span>
                    <ul className="mats">
                      {mats.map((m) => (
                        <li key={m.name} className={m.free < m.need ? 'warn' : ''}>
                          {m.name}: {sheets(m.need)} · libere {m.free}
                          {m.free < m.need ? ` · lipsesc ${m.need - m.free}${m.incoming ? ` (pe drum ${m.incoming})` : ''}` : ''}
                        </li>
                      ))}
                    </ul>
                    {short.length > 0 && <p className="small warn">Comanda se poate confirma; plăcile lipsă se comandă din „Stoc și aprovizionare”.</p>}
                  </div>
                )}
                <ReviewForm orderId={o.id} onDone={decided} extra={<button type="button" className="btn btn-quiet" onClick={() => onOpenOrder(o.id)}>Vezi comanda</button>} />
              </article>
            );
          })}
        </>
      )}

      {view === 'waiting' && (
        <>
          <p className="muted">Oferte trimise, încă valabile. Doar clientul le poate accepta; aici vezi ce urmează să intre.</p>
          {!waiting.length && <p className="empty">Nicio ofertă în așteptare.</p>}
          <OfferList list={waiting} />
        </>
      )}

      {view === 'all' && (
        <>
          <label className="field search">
            <span>Caută după client, număr sau mobilier</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ex. Pop, OF-2026, dulap" />
          </label>
          {offers && !all.length && <p className="empty">Nicio ofertă găsită.</p>}
          <OfferList list={all} />
        </>
      )}
    </section>
  );
}

function OfferList({ list }: { list: OfferRow[] }) {
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>Oferta</th>
            <th>Client și proiect</th>
            <th>Emisă</th>
            <th>Valabilă până</th>
            <th className="num">Valoare</th>
            <th>Stare</th>
          </tr>
        </thead>
        <tbody>
          {list.map((o) => (
            <tr key={o.id}>
              <td>
                <b>{o.number}</b>
                {o.variants.length > 1 && <span className="small muted block">{o.variants.length} variante</span>}
              </td>
              <td>
                {o.client}
                <span className="small muted block">{o.furniture.join(', ') || o.project_name}</span>
              </td>
              <td>{roDate(o.created_at)}</td>
              <td>{roDate(o.valid_until)}</td>
              <td className="num">{o.order || o.min_minor === o.max_minor ? lei(o.total_minor) : `${lei(o.min_minor)} – ${lei(o.max_minor)}`}</td>
              <td>
                <span className={`pill ${OFFER_STAGE[o.stage][1]}`}>{OFFER_STAGE[o.stage][0]}</span>
                {o.order && <span className={`pill ${STAGE[o.order.stage].pill} block-pill`}>{STAGE[o.order.stage].label}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Confirmă (cu termen promis) sau refuză (cu motiv pentru client). Folosit și în detaliul comenzii. */
export function ReviewForm({ orderId, onDone, extra }: { orderId: string; onDone: () => void; extra?: React.ReactNode }) {
  const [mode, setMode] = useState<'idle' | 'reject'>('idle');
  const [date, setDate] = useState(inDays(30));
  const [note, setNote] = useState('');
  const [working, setWorking] = useState(false);

  const decide = async (decision: 'accepted' | 'rejected') => {
    setWorking(true);
    try {
      logActivity('REST', 'POST /orders/{id}/company-review', decision);
      await api.reviewOrder!(orderId, { decision, note: note.trim(), delivery_date: decision === 'accepted' ? date : null });
      notify(decision === 'accepted' ? 'Comanda e confirmată. Poate intra în lucru.' : 'Comanda e refuzată; clientul vede motivul.', 'success');
      onDone();
    } catch (e) {
      handleError(e);
    } finally {
      setWorking(false);
    }
  };

  if (mode === 'reject')
    return (
      <div className="review">
        <label className="field">
          <span>Motivul, pentru client</span>
          <textarea rows={3} autoFocus maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. Nu putem livra MDF vopsit până în martie; vă propunem PAL stejar." />
        </label>
        <div className="row-gap">
          <button type="button" className="btn btn-danger" disabled={working || note.trim().length < 5} onClick={() => void decide('rejected')}>
            Refuză comanda
          </button>
          <button type="button" className="btn btn-quiet" disabled={working} onClick={() => setMode('idle')}>
            Renunță
          </button>
        </div>
      </div>
    );

  return (
    <div className="review">
      <div className="review__row">
        <label className="field">
          <span>Termen promis clientului</span>
          <input type="date" value={date} min={inDays(1)} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="field review__note">
          <span>Notă internă (opțional)</span>
          <input value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="ex. montaj sâmbătă, acces doar pe scară" />
        </label>
      </div>
      <div className="row-gap">
        <button type="button" className="btn btn-primary" disabled={working || !date} onClick={() => void decide('accepted')}>
          Confirmă comanda
        </button>
        <button type="button" className="btn btn-quiet" disabled={working} onClick={() => setMode('reject')}>
          Refuză…
        </button>
        {extra}
      </div>
    </div>
  );
}

