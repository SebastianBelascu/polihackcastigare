import { useApp } from '../store';
import type { OrderStatus } from '../types';
import { download } from '../lib/download';
import { lei } from '../lib/pricing';

export const STATUS_FLOW: { id: OrderStatus; label: string; detail: string }[] = [
  { id: 'platita', label: 'Plătită', detail: 'Am primit plata. Se generează lista de debitare și fișierele CNC.' },
  { id: 'asteapta-materiale', label: 'Materiale', detail: 'Atelierul comandă ce lipsește din stoc.' },
  { id: 'documentatie', label: 'Gata de producție', detail: 'Documentația e gata și materialele sunt în stoc. Atelierul confirmă.' },
  { id: 'acceptata', label: 'Acceptată', detail: 'Atelierul a programat comanda.' },
  { id: 'productie', label: 'În producție', detail: 'Se debitează și se cantuiește.' },
  { id: 'livrare', label: 'Livrare', detail: 'Ajunge la tine și se montează.' },
];

export const statusIndex = (s: OrderStatus) => STATUS_FLOW.findIndex((f) => f.id === s);

export function OrderStep() {
  const order = useApp((s) => s.orders.find((o) => o.id === s.activeOrderId));
  const set = useApp((s) => s.set);
  if (!order) return null;
  const idx = statusIndex(order.status);
  const flow = STATUS_FLOW;
  const assembly = order.documents.find((d) => d.id === 'montaj');

  return (
    <div className="step step--order">
      <header className="step__head">
        <h1>Comanda {order.id}</h1>
        <p>{lei(order.total)}, livrare estimată în {order.deliveryDays} zile. Îți scriem la fiecare pas.</p>
      </header>
      <ol className="timeline">
        {flow.map((f) => {
          const i = statusIndex(f.id);
          const state = i < idx ? 'done' : i === idx ? 'now' : 'next';
          return (
            <li key={f.id} className={`timeline__item is-${state}`}>
              <span className="timeline__mark" aria-hidden />
              <div>
                <strong>{f.label}</strong>
                <p>{f.detail}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="step__actions">
        {assembly && <button type="button" className="btn" onClick={() => download(assembly.name, assembly.content)}>Descarcă schița de montaj</button>}
        <button type="button" className="btn btn--ghost" onClick={() => set({ role: 'atelier' })}>Vezi comanda în atelier</button>
      </div>
    </div>
  );
}
