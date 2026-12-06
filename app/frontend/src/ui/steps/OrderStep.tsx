// Pasul 4: comanda, văzută de client. Statusul vine de la backend; clientul nu vede costuri interne.

import { useEffect } from 'react';
import type { OrderStatus } from '../../contract/snapshot';
import { useApp } from '../../state/store';
import { payDemo, reloadOrder, retryDocumentation } from '../../state/actions';
import { lei } from '../../lib/model';
import { api, usingMock } from '../../api';
import { FurniturePreview } from '../../three/Viewer';
import { downloadDocument } from '../../lib/download';

const TIMELINE: { id: OrderStatus; label: string; hint: string }[] = [
  { id: 'awaiting_payment', label: 'Comandă trimisă', hint: 'Așteptăm avansul.' },
  { id: 'paid', label: 'Avans primit', hint: 'Pregătim documentația de execuție.' },
  { id: 'documentation', label: 'Documentație', hint: 'Lista de piese, debitarea și desenele.' },
  { id: 'technical_review', label: 'Verificare tehnică', hint: 'Un om din atelier verifică proiectul.' },
  { id: 'approved', label: 'Aprobat', hint: 'Intră în producție când avem materialele.' },
  { id: 'in_production', label: 'În producție', hint: 'Îți scriem când e gata de montaj.' },
  { id: 'delivered', label: 'Livrat', hint: '' },
];

// pe backendul real avansul îl confirmă atelierul înainte de producție, nu e un pas înaintea documentației
const STEPS = usingMock ? TIMELINE : TIMELINE.filter((t) => t.id !== 'paid');

export function OrderStep() {
  const order = useApp((s) => s.order);
  const busy = useApp((s) => s.busy);
  const messages = useApp((s) => s.messages);
  // des cât lucrează agentul tehnic, rar în rest (atelierul schimbă statusul din altă sesiune)
  const fast = busy || order?.documentation.status === 'running';

  useEffect(() => {
    const t = window.setInterval(() => void reloadOrder(), fast ? 4000 : 15000);
    return () => clearInterval(t);
  }, [fast]);

  if (!order) return <main className="page">Se încarcă comanda…</main>;
  const idx = STEPS.findIndex((t) => t.id === order.status);
  const docs = order.documentation.status;
  const canRetryDocs = !usingMock && !busy && order.status === 'documentation' && (docs === 'failed' || docs === 'not_started');
  const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.text && !m.surfaceId);

  return (
    <main className="page order">
      <section className="card order__main">
        <header>
          <h1>Comanda #{order.id.slice(0, 8)}</h1>
          <p className="muted small">
            {order.title} · {lei(order.total_minor)} · {order.client.company_name || order.client.name}, {order.client.city}
          </p>
          {order.confirmation && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => void downloadDocument(order.confirmation!)}>
              Descarcă confirmarea comenzii (PDF)
            </button>
          )}
        </header>

        {order.status === 'rejected' ? (
          <div className="callout callout--warn">
            <p>
              <b>Atelierul nu a putut prelua comanda</b>
            </p>
            {order.company_review?.note && <p className="small">{order.company_review.note}</p>}
            <p className="small muted">Nu se încasează nimic. Poți modifica proiectul și cere o ofertă nouă.</p>
          </div>
        ) : order.company_review?.decision === 'accepted' ? (
          <p className="small good">
            Atelierul a confirmat comanda{order.company_review.delivery_date ? `; termen estimat ${new Date(order.company_review.delivery_date).toLocaleDateString('ro-RO')}` : ''}.
          </p>
        ) : (
          api.reviewOrder && !order.production_authorized && <p className="small muted">Atelierul verifică materialele și termenul, apoi îți confirmă comanda.</p>
        )}

        {order.status !== 'rejected' && <ol className="timeline">
          {STEPS.map((t, i) => (
            <li key={t.id} className={i < idx ? 'is-done' : i === idx ? 'is-now' : ''}>
              <i aria-hidden />
              <div>
                <b>{t.label}</b>
                {i === idx && t.hint && <span className="small muted">{t.hint}</span>}
              </div>
            </li>
          ))}
        </ol>}

        {order.status === 'awaiting_payment' && (
          <div className="callout">
            <p>
              <b>Avans de plată</b>
            </p>
            <p className="small muted">{usingMock ? 'În demo, plata e simulată: butonul confirmă avansul fără card.' : 'Plata se confirmă după ce o primim.'}</p>
            {(usingMock || order.payment.demo) && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void payDemo()}>
                Plătește avansul (demo)
              </button>
            )}
          </div>
        )}

        {!usingMock && !order.payment.demo && order.payment.status === 'pending' && order.status !== 'awaiting_payment' && (
          <p className="callout small">Avansul se plătește prin transfer bancar. Atelierul îl confirmă înainte să pornească producția.</p>
        )}

        {canRetryDocs && (
          <div className="callout">
            <p>
              <b>{docs === 'failed' ? 'Documentația n-a putut fi generată' : 'Documentația n-a pornit încă'}</b>
            </p>
            <p className="small muted">{docs === 'failed' ? 'Agentul tehnic s-a oprit înainte să salveze documentele. Comanda rămâne valabilă; poți porni din nou.' : 'Agentul tehnic pregătește lista de piese, debitarea și desenele.'}</p>
            <button type="button" className="btn btn-primary" onClick={() => void retryDocumentation()}>
              {docs === 'failed' ? 'Încearcă din nou' : 'Generează documentația'}
            </button>
          </div>
        )}

        {docs !== 'not_started' && docs !== 'failed' && (
          <div className="docs">
            <h4>Documentația</h4>
            <p className="small">
              {order.documentation.status === 'running'
                ? 'Agentul tehnic pregătește documentele…'
                : order.documentation.status === 'preliminary'
                  ? 'Documentele sunt gata în variantă preliminară și așteaptă verificarea atelierului.'
                  : 'Documentația a fost aprobată de atelier.'}
            </p>
            {order.documentation.blockers.some((b) => b.severity === 'blocking') && order.status !== 'in_production' && (
              <p className="small warn">Unele materiale se comandă la furnizor; termenul poate crește cu câteva zile.</p>
            )}
          </div>
        )}
        {busy && last && <p className="small muted">{last.text}</p>}
      </section>

      <section className="order__visual">
        <FurniturePreview furniture={order.furniture ?? useApp.getState().snapshot?.furniture ?? []} className="offer__canvas" />
      </section>
    </main>
  );
}
