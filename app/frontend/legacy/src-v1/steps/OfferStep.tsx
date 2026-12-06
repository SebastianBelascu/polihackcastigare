import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';
import { runAgent } from '../agents/runtime';
import { Chat } from '../components/Chat';
import { RoomPlan } from '../components/RoomPlan';
import { BUSINESS_RULES, colorHex, materialById, HANDLES } from '../lib/catalog';
import { cutList, lei, quote } from '../lib/pricing';

export function OfferStep() {
  const s = useApp();
  const { room, modules, options, discount, deliveryDays, set } = s;
  const [client, setClient] = useState({ name: '', street: '', city: '', phone: '' });
  const ran = useRef(false);
  const q = quote(modules, options, discount);
  const panels = cutList(modules);
  const mat = materialById(options.material);
  const color = mat.colors.find((c) => c.id === options.color);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    runAgent('offer', { context: { discount } });
  }, [discount]);

  const pay = () => {
    const order = s.placeOrder(client);
    set({ step: 'comanda' });
    runAgent('docs', { context: { order } });
  };

  const complete = client.name.trim() && client.street.trim() && client.city.trim() && client.phone.trim();

  return (
    <div className="step step--offer">
      <article className="offer" id="offer-print">
        <header className="offer__head">
          <div>
            <h1>Oferta ta</h1>
            <p>{modules.length} corpuri din {mat.name.toLowerCase()}, {color?.name.toLowerCase()}, {HANDLES.find((h) => h.id === options.handles)?.name.toLowerCase()}.</p>
          </div>
          <div className="offer__total">
            <span className="num">{lei(q.total)}</span>
            <small>cu transport și montaj, livrare în ~{deliveryDays ?? '…'} zile</small>
          </div>
        </header>

        <div className="offer__grid">
          {room && <RoomPlan room={room} modules={modules} color={colorHex(options.material, options.color)} className="plan--small" />}
          <table className="lines">
            <tbody>
              {q.lines.map((l) => (
                <tr key={l.label}><td>{l.label}</td><td className="num">{lei(l.value / (1 - BUSINESS_RULES.margin))}</td></tr>
              ))}
              {q.discount > 0 && <tr className="lines__discount"><td>Discount {Math.round(q.discount * 100)}%</td><td className="num">−{lei(q.listPrice - q.total)}</td></tr>}
              <tr className="lines__total"><td>Total</td><td className="num">{lei(q.total)}</td></tr>
            </tbody>
          </table>
        </div>

        <details className="cutlist">
          <summary>Lista de debitare: {q.panels} piese, {q.boardM2.toFixed(1)} m² de placă</summary>
          <table>
            <thead><tr><th>Corp</th><th>Piesă</th><th className="num">L × l (mm)</th><th className="num">Buc.</th></tr></thead>
            <tbody>
              {panels.map((p, i) => (
                <tr key={i}><td>{p.module}</td><td>{p.part}</td><td className="num">{p.length} × {p.width}</td><td className="num">{p.qty}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      </article>

      <aside className="side">
        <section className="block">
          <h2>Discount</h2>
          <label className="slider">
            <span>Aplicat <b>{Math.round(discount * 100)}%</b> <small>maxim {BUSINESS_RULES.maxDiscount * 100}%, regula firmei</small></span>
            <input type="range" min={0} max={BUSINESS_RULES.maxDiscount} step={0.01} value={discount} onChange={(e) => set({ discount: Number(e.target.value) })} />
          </label>
        </section>

        <section className="block">
          <h2>Livrare</h2>
          <div className="form-grid">
            <label className="field field--block"><span className="field__label">Nume</span><input autoComplete="name" value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} /></label>
            <label className="field field--block"><span className="field__label">Telefon</span><input autoComplete="tel" inputMode="tel" value={client.phone} onChange={(e) => setClient({ ...client, phone: e.target.value })} /></label>
            <label className="field field--block field--wide"><span className="field__label">Strada și numărul</span><input autoComplete="street-address" value={client.street} onChange={(e) => setClient({ ...client, street: e.target.value })} /></label>
            <label className="field field--block field--wide"><span className="field__label">Oraș</span><input autoComplete="address-level2" value={client.city} onChange={(e) => setClient({ ...client, city: e.target.value })} /></label>
          </div>
        </section>

        <Chat thread="client" />

        <div className="side__footer side__footer--split">
          <button type="button" className="btn" onClick={() => window.print()}>Descarcă PDF</button>
          <button type="button" className="btn btn--primary btn--lg" disabled={!complete} title={complete ? undefined : 'Completează datele de livrare'} onClick={pay}>
            Plătește {lei(q.total)}
          </button>
        </div>
        <p className="fineprint">Plata e simulată în acest prototip.</p>
      </aside>
    </div>
  );
}
