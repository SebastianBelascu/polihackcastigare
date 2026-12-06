import { useState } from 'react';
import { useApp } from '../store';
import { runAgent } from '../agents/runtime';
import { Chat } from '../components/Chat';
import { RoomPlan } from '../components/RoomPlan';
import { stockCheck, lei } from '../lib/pricing';
import { colorHex, materialById, MATERIALS } from '../lib/catalog';
import { download } from '../lib/download';
import { STATUS_FLOW } from './OrderStep';
import { hardwareFor, quote } from '../lib/pricing';
import type { Order } from '../types';

export function Workshop() {
  const [tab, setTab] = useState<'comenzi' | 'drepturi'>('comenzi');
  return (
    <div className="step step--workshop">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'comenzi'} className={tab === 'comenzi' ? 'is-on' : ''} onClick={() => setTab('comenzi')}>Comenzi</button>
        <button role="tab" aria-selected={tab === 'drepturi'} className={tab === 'drepturi' ? 'is-on' : ''} onClick={() => setTab('drepturi')}>Cine ce poate face</button>
      </div>
      {tab === 'comenzi' ? <Orders /> : <Capabilities />}
    </div>
  );
}

function Orders() {
  const orders = useApp((s) => s.orders);
  const activeId = useApp((s) => s.activeOrderId);
  const set = useApp((s) => s.set);
  const order = orders.find((o) => o.id === activeId) ?? orders.at(-1);

  if (!orders.length) {
    return (
      <div className="empty">
        <h1>Nicio comandă încă</h1>
        <p>Comenzile apar aici imediat după plată, cu documentația deja generată de agent.</p>
        <button className="btn btn--primary" onClick={() => set({ role: 'client' })}>Fă o comandă ca client</button>
      </div>
    );
  }

  return (
    <div className="workshop">
      <nav className="orders" aria-label="Comenzi">
        {orders.map((o) => (
          <button key={o.id} className={`order-row ${o.id === order?.id ? 'is-on' : ''}`} onClick={() => set({ activeOrderId: o.id })}>
            <strong>{o.id}</strong>
            <span>{o.client.name || 'Client'}, {o.client.city}</span>
            <span className={`status status--${o.status}`}>{STATUS_FLOW.find((f) => f.id === o.status)?.label}</span>
          </button>
        ))}
      </nav>
      {order && <OrderDetail order={order} />}
    </div>
  );
}

function OrderDetail({ order }: { order: Order }) {
  const stock = useApp((s) => s.stock);
  const room = useApp((s) => s.room);
  const busy = useApp((s) => s.busy.atelier);
  const setStatus = useApp((s) => s.setOrderStatus);
  const set = useApp((s) => s.set);
  const reserved = ['acceptata', 'productie', 'livrare'].includes(order.status);
  // după accept, materialele sunt deja scoase din stoc: le arătăm ca rezervate
  const checks = stockCheck(order.modules, order.options, stock).map((c) =>
    reserved ? { ...c, have: c.have + c.need, ok: true } : c,
  );
  const missing = checks.filter((c) => !c.ok);
  const docsReady = order.documents.length > 0;

  const accept = () => {
    // consumă materialele din stoc
    const q = quote(order.modules, order.options);
    const hw = hardwareFor(order.modules);
    const next = { ...stock };
    next[order.options.material] -= q.boardM2;
    next.balamale -= hw.hinges;
    next.glisiere -= hw.slides;
    next.manere -= hw.handles;
    set({ stock: next });
    setStatus(order.id, 'acceptata');
  };

  return (
    <div className="order-detail">
      <section className="order-detail__main">
        <header className="step__head">
          <h1>{order.id}</h1>
          <p>{order.modules.length} corpuri, {materialById(order.options.material).name}, {lei(order.total)}. Livrare promisă în {order.deliveryDays} zile.</p>
        </header>

        {room && <RoomPlan room={room} modules={order.modules} color={colorHex(order.options.material, order.options.color)} className="plan--small" />}

        <h2>Stoc pentru comanda asta</h2>
        <table className="stock">
          <thead><tr><th>Material</th><th className="num">Necesar</th><th className="num">În stoc</th><th /></tr></thead>
          <tbody>
            {checks.map((c) => (
              <tr key={c.item} className={c.ok ? '' : 'is-missing'}>
                <td>{c.item}</td>
                <td className="num">{c.need.toFixed(c.unit === 'm²' ? 1 : 0)} {c.unit}</td>
                <td className="num">{c.have.toFixed(c.unit === 'm²' ? 1 : 0)} {c.unit}</td>
                <td>{reserved ? 'rezervat' : c.ok ? 'ok' : 'lipsește'}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h2>Documentație</h2>
        {docsReady ? (
          <ul className="docs">
            {order.documents.map((d) => (
              <li key={d.id}>
                <span>{d.name}</span>
                <small>{d.kind === 'csv' ? 'debitare, pentru Excel' : d.kind === 'gcode' ? 'fișier CNC' : 'pentru client'}</small>
                <button className="btn btn--small" onClick={() => download(d.name, d.content)}>Descarcă</button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">Agentul de documentație lucrează la fișiere…</p>
        )}

        <div className="step__actions">
          {order.status === 'asteapta-materiale' && (
            <button className="btn btn--primary" disabled={busy} onClick={() => runAgent('supplier', { context: { order, missing } })}>
              Cere materialele de la furnizor
            </button>
          )}
          {order.status === 'documentatie' && (
            <button className="btn btn--primary" disabled={missing.length > 0 || !docsReady} onClick={accept}
              title={missing.length ? 'Se acceptă doar când toate materialele sunt în stoc' : undefined}>
              Acceptă în producție
            </button>
          )}
          {order.status === 'acceptata' && <button className="btn btn--primary" onClick={() => setStatus(order.id, 'productie')}>Pornește producția</button>}
          {order.status === 'productie' && <button className="btn btn--primary" onClick={() => setStatus(order.id, 'livrare')}>Trimite la livrare</button>}
          {order.status === 'livrare' && <p className="hint">Comanda e pe drum.</p>}
        </div>
      </section>

      <aside className="side">
        <h2 className="side__title">Agenții atelierului</h2>
        <Chat thread="atelier" empty="Aici scriu agenții de documentație și de furnizori." surfaceContext={() => ({ order, missing })} />
      </aside>
    </div>
  );
}

const CAPS: { cap: string; client: string; atelier: string; agent: string; protocol: string }[] = [
  { cap: 'Încarcă poze și planul casei', client: 'da', atelier: '—', agent: 'Agent cameră: doar citește', protocol: 'AG-UI' },
  { cap: 'Estimează forma și cotele camerei', client: 'manual', atelier: '—', agent: 'Agent cameră: propune', protocol: 'AG-UI, MCP' },
  { cap: 'Confirmă dimensiunile', client: 'da, obligatoriu', atelier: '—', agent: 'nu poate', protocol: 'A2UI' },
  { cap: 'Adaugă, mută, redimensionează mobilier', client: 'da', atelier: '—', agent: 'Agent design: da', protocol: 'AG-UI (STATE_DELTA), MCP' },
  { cap: 'Alege material, culoare, buget', client: 'da', atelier: '—', agent: 'Agent design: propune', protocol: 'A2UI' },
  { cap: 'Calculează termenul de livrare', client: '—', atelier: 'vede', agent: 'Agent stocuri, la cererea altor agenți', protocol: 'A2A' },
  { cap: 'Calculează prețul', client: 'vede', atelier: 'vede', agent: 'Agent ofertare: da, cu marja din DB', protocol: 'MCP' },
  { cap: 'Acordă discount', client: 'până la 10%', atelier: 'setează limita', agent: 'nu poate depăși limita', protocol: '—' },
  { cap: 'Plătește', client: 'da', atelier: '—', agent: 'nu poate', protocol: '—' },
  { cap: 'Generează debitare, CNC, schiță de montaj', client: '—', atelier: 'descarcă', agent: 'Agent documentație: după plată', protocol: 'MCP' },
  { cap: 'Comandă materiale de la furnizor', client: '—', atelier: 'aprobă emailul', agent: 'Agent furnizori: pregătește, trimite doar după aprobare', protocol: 'A2UI (HITL)' },
  { cap: 'Acceptă comanda în producție', client: '—', atelier: 'da, doar cu stoc complet', agent: 'nu poate', protocol: '—' },
  { cap: 'Schimbă marja și discountul maxim', client: '—', atelier: 'doar administratorul', agent: 'doar citește', protocol: '—' },
];

function Capabilities() {
  return (
    <div className="caps">
      <header className="step__head">
        <h1>Cine ce poate face</h1>
        <p>Agenții propun și execută, dar deciziile cu bani, cote și producție rămân la oameni.</p>
      </header>
      <table className="caps__table">
        <thead><tr><th>Capabilitate</th><th>Client</th><th>Atelier</th><th>Agent</th><th>Protocol</th></tr></thead>
        <tbody>
          {CAPS.map((c) => (
            <tr key={c.cap}><td>{c.cap}</td><td>{c.client}</td><td>{c.atelier}</td><td>{c.agent}</td><td>{c.protocol}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="fineprint">Stoc inițial: {MATERIALS.map((m) => `${m.name} ${m.stockM2} m²`).join(', ')}.</p>
    </div>
  );
}
