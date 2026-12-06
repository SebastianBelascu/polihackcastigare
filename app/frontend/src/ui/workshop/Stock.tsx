// Stocul din depozit față de ce cer comenzile deschise, și comenzile la furnizor.
// Propunerea de comandă e calculată; trimiterea și recepția sunt decizii ale unui om.

import { Fragment, useCallback, useEffect, useState } from 'react';
import type { PurchaseOrder, StockOverview, StockRow } from '../../contract/snapshot';
import { api } from '../../api';
import { handleError } from '../../state/actions';
import { logActivity, notify } from '../../state/store';
import { lei } from '../../lib/model';
import { roDate, save, sheets, STAGE } from './office';
import { openViewer } from '../../state/viewer';

const ROW_STATUS: Record<StockRow['status'], [string, string]> = {
  ok: ['Acoperit', 'pill-ok'],
  low: ['Sub minim', 'pill-warn'],
  short: ['Lipsă pentru comenzi', 'pill-error'],
};
const PO_STATUS: Record<PurchaseOrder['status'], [string, string]> = {
  draft: ['Ciornă', 'pill-warn'],
  sent: ['Trimisă, pe drum', ''],
  received: ['Recepționată', 'pill-ok'],
  cancelled: ['Anulată', ''],
};

export function StockPanel({ onOpenOrder }: { onOpenOrder: (id: string) => void }) {
  const [data, setData] = useState<StockOverview | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.adminStock!());
    } catch (e) {
      handleError(e, 'Nu pot încărca stocul.');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setWorking(true);
    try {
      logActivity('REST', label);
      await fn();
      if (ok) notify(ok, 'success');
      await load();
    } catch (e) {
      handleError(e);
    } finally {
      setWorking(false);
    }
  };

  if (!data) return <p className="muted">Se încarcă…</p>;
  const missing = data.materials.filter((m) => m.to_order > 0);
  const drafts = data.purchase_orders.filter((p) => p.status === 'draft');

  return (
    <section className="office">
      <div className={`banner ${missing.length ? 'banner--warn' : ''}`}>
        <div>
          <b>{missing.length ? `${missing.length} ${missing.length === 1 ? 'material nu acoperă' : 'materiale nu acoperă'} comenzile deschise și stocul minim` : 'Stocul acoperă toate comenzile deschise'}</b>
          <span className="small muted">
            {missing.length
              ? `De comandat: ${missing.map((m) => `${sheets(m.to_order)} ${m.name}`).join(', ')}.`
              : 'Comenzile deschise (de confirmat și în lucru) își rezervă plăcile; pornirea producției le scoate din depozit.'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!missing.length || working}
          onClick={() => void run('POST /admin/purchase-orders', () => api.proposePurchaseOrders!(), drafts.length ? 'Ciorna la furnizor a fost actualizată.' : 'Am pregătit comanda la furnizor. Verific-o mai jos și trimite-o.')}
        >
          {drafts.length ? 'Actualizează ciorna la furnizor' : 'Pregătește comanda la furnizor'}
        </button>
      </div>

      <div className="card">
        <h3>Plăci în depozit</h3>
        <div className="table-scroll">
          <table className="table table--num stock">
            <thead>
              <tr>
                <th>Material</th>
                <th>În depozit</th>
                <th>Rezervat</th>
                <th>Liber</th>
                <th>Pe drum</th>
                <th>Minim</th>
                <th>De comandat</th>
                <th>Stare</th>
              </tr>
            </thead>
            <tbody>
              {data.materials.map((m) => (
                <Fragment key={m.material_id}>
                  <tr className={`stock__row ${open === m.material_id ? 'is-open' : ''}`} onClick={() => setOpen(open === m.material_id ? null : m.material_id)}>
                    <td>
                      <button type="button" className="linklike" aria-expanded={open === m.material_id}>
                        {m.name}
                      </button>
                      <span className="small muted block">
                        {m.thickness_mm} mm · {m.sheet_mm.join(' × ')} mm
                      </span>
                    </td>
                    <td>{m.on_hand}</td>
                    <td>{m.reserved || '—'}</td>
                    <td className={m.free < 0 ? 'warn' : ''}>{m.free}</td>
                    <td>{m.on_order || '—'}</td>
                    <td>{m.min_stock || '—'}</td>
                    <td>{m.to_order ? <b>{m.to_order}</b> : '—'}</td>
                    <td>
                      <span className={`pill ${ROW_STATUS[m.status][1]}`}>{ROW_STATUS[m.status][0]}</span>
                    </td>
                  </tr>
                  {open === m.material_id && (
                    <tr className="stock__detail">
                      <td colSpan={8}>
                        <MaterialDetail row={m} working={working} onOpenOrder={onOpenOrder} onSave={(b) => void run('PATCH /admin/stock', () => api.setStock!(m.material_id, b), 'Inventarul a fost salvat.')} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">Apasă pe un material ca să vezi comenzile care îl cer și să corectezi inventarul după numărătoare.</p>
      </div>

      <div className="card">
        <h3>Comenzi la furnizor</h3>
        {!data.purchase_orders.length && <p className="muted small">Nicio comandă la furnizor încă.</p>}
        <ul className="po-list">
          {data.purchase_orders.map((po) => (
            <li key={po.id}>
              <div className="po-list__main">
                <div className="row-gap">
                  <b>{po.number}</b>
                  <span className={`pill ${PO_STATUS[po.status][1]}`}>{PO_STATUS[po.status][0]}</span>
                  <span className="muted small">
                    {po.supplier} · {roDate(po.created_at)}
                    {po.sent_at ? ` · trimisă ${roDate(po.sent_at)}` : ''}
                    {po.received_at ? ` · recepționată ${roDate(po.received_at)}` : ''}
                  </span>
                </div>
                <span className="small">
                  {po.lines.map((l) => `${l.sheets} × ${l.name}`).join(', ')} · <b>{lei(po.total_minor)}</b> fără TVA
                </span>
              </div>
              <div className="row-gap">
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  onClick={() => openViewer({ key: po.id, name: `${po.number}.pdf`, mime: 'application/pdf', meta: `Comandă de aprovizionare · ${po.supplier}`, load: async () => (await api.purchaseOrderPdf!(po.id)).blob })}
                >
                  Vezi PDF
                </button>
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => void save(() => api.purchaseOrderPdf!(po.id))}>
                  Descarcă
                </button>
                {po.status === 'draft' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={working}
                    onClick={() =>
                      confirm(`Marchezi ${po.number} ca trimisă la ${po.supplier}? Aplicația nu trimite emailul: descarcă PDF-ul și trimite-l tu.`) &&
                      void run('POST /admin/purchase-orders/send', () => api.purchaseOrderAction!(po.id, 'send'), 'Comanda e marcată trimisă; plăcile apar „pe drum”.')
                    }
                  >
                    Am trimis-o
                  </button>
                )}
                {po.status === 'sent' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={working}
                    onClick={() => confirm('Plăcile au ajuns în depozit? Le adaug la stoc.') && void run('POST /admin/purchase-orders/receive', () => api.purchaseOrderAction!(po.id, 'receive'), 'Plăcile au intrat în stoc.')}
                  >
                    Recepționează
                  </button>
                )}
                {(po.status === 'draft' || po.status === 'sent') && (
                  <button type="button" className="btn btn-quiet btn-sm" disabled={working} onClick={() => confirm(`Anulezi ${po.number}?`) && void run('POST /admin/purchase-orders/cancel', () => api.purchaseOrderAction!(po.id, 'cancel'))}>
                    Anulează
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <p className="small muted">Furnizorul și prețul vin din cea mai ieftină ofertă curentă din catalog. Nimic nu pleacă la furnizor fără un om.</p>
      </div>
    </section>
  );
}

function MaterialDetail({ row: m, working, onSave, onOpenOrder }: { row: StockRow; working: boolean; onSave: (b: { quantity?: number; min_stock?: number }) => void; onOpenOrder: (id: string) => void }) {
  const [qty, setQty] = useState(String(m.on_hand));
  const [min, setMin] = useState(String(m.min_stock));
  const changed = Number(qty) !== m.on_hand || Number(min) !== m.min_stock;
  const valid = qty.trim() !== '' && min.trim() !== '' && Number(qty) >= 0 && Number(min) >= 0;
  return (
    <div className="stock__more">
      <div>
        <h4>Comenzi deschise care îl cer</h4>
        {!m.orders.length && <p className="small muted">Niciuna.</p>}
        <ul className="mats">
          {m.orders.map((o) => (
            <li key={o.order_id}>
              <button type="button" className="linklike" onClick={() => onOpenOrder(o.order_id)}>
                {o.number}
              </button>{' '}
              · {o.client} · {sheets(o.sheets)} <span className={`pill ${STAGE[o.stage].pill}`}>{STAGE[o.stage].label}</span>
            </li>
          ))}
        </ul>
        {m.supplier && (
          <p className="small muted">
            Furnizor: {m.supplier.name} · cod {m.supplier.article_code} · {lei(m.supplier.price_minor)}/placă
            {m.supplier.stock != null ? ` · declară ${m.supplier.stock} pe stoc` : ''}
          </p>
        )}
      </div>
      <div className="stock__edit">
        <h4>Inventar</h4>
        <div className="row-gap">
          <label className="field">
            <span>Plăci numărate</span>
            <input type="number" min={0} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
          <label className="field">
            <span>Stoc minim</span>
            <input type="number" min={0} step={1} value={min} onChange={(e) => setMin(e.target.value)} />
          </label>
        </div>
        <button type="button" className="btn btn-quiet btn-sm" disabled={!changed || !valid || working} onClick={() => onSave({ quantity: Number(qty), min_stock: Number(min) })}>
          Salvează inventarul
        </button>
        {m.updated_at && <span className="small muted">Ultima numărătoare: {roDate(m.updated_at, true)}</span>}
      </div>
    </div>
  );
}
