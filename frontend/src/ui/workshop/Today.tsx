// „Azi”: ce are atelierul de făcut acum, în ordinea urgenței, cu butonul de acțiune pe rând.
// Totul vine din comenzile încărcate și (dacă există) din stoc și privirea de ansamblu.

import { useEffect, useMemo, useState } from 'react';
import type { AccessRequest, AdminOverview, Order, StockRow } from '../../contract/snapshot';
import { api } from '../../api';
import { lei } from '../../lib/model';
import { clientName, due, laneOf, missingSheets, openBlockers, shortId, useNow } from './pipeline';
import type { Section } from './Workshop';

interface Task {
  key: string;
  tone: 'hot' | 'warn' | 'calm';
  title: string;
  detail: string;
  action: string;
  run: () => void;
}

const hello = (now: number) => {
  const h = new Date(now).getHours();
  return h < 11 ? 'Bună dimineața' : h < 18 ? 'Bună ziua' : 'Bună seara';
};

export function TodayPanel({
  orders,
  requests,
  loaded,
  onOpen,
  go,
}: {
  orders: Order[];
  requests: AccessRequest[];
  loaded: boolean;
  onOpen: (id: string) => void;
  go: (s: Section) => void;
}) {
  const [stock, setStock] = useState<StockRow[] | null>(null);
  const [overview, setOverview] = useState<AdminOverview | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => {
      api.adminStock?.().then((s) => live && setStock(s.materials)).catch(() => undefined);
      api.adminOverview?.(30).then((d) => live && setOverview(d)).catch(() => undefined);
    };
    load();
    const t = window.setInterval(() => !document.hidden && load(), 20000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const now = useNow();
  const tasks = useMemo(() => {
    const out: Task[] = [];
    for (const o of orders) {
      const lane = laneOf(o);
      if (lane === 'done' || lane === 'rejected') continue;
      const d = due(o, now);
      const who = `${clientName(o)}${o.client.city ? `, ${o.client.city}` : ''} · ${lei(o.total_minor)}`;
      const open = () => onOpen(o.id);
      if (d.tone === 'late' && lane !== 'production')
        out.push({ key: `late-${o.id}`, tone: 'hot', title: `${o.title}: ${d.label}`, detail: `${who} · încă în „${lane === 'ready' ? 'gata de producție' : 'documentație'}”`, action: 'Deschide', run: open });
      if (lane === 'confirm')
        out.push({ key: `conf-${o.id}`, tone: 'hot', title: `Confirmă comanda ${o.title}`, detail: `${who} · acceptată de client ${new Date(o.created_at).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short' })}`, action: 'Confirmă', run: open });
      if (lane === 'payment' && api.recordPayment)
        out.push({ key: `pay-${o.id}`, tone: 'warn', title: `Avans de primit: ${o.title}`, detail: `${who}${o.payment.deposit_minor ? ` · avans ${lei(o.payment.deposit_minor)}` : ''}`, action: 'Înregistrează', run: open });
      const b = openBlockers(o);
      if (lane === 'tech' && b && o.status === 'technical_review')
        out.push({ key: `blk-${o.id}`, tone: 'warn', title: `${b} ${b === 1 ? 'blocaj' : 'blocaje'} de verificat: ${o.title}`, detail: who, action: 'Verifică', run: open });
      else if (lane === 'tech' && o.status === 'technical_review')
        out.push({ key: `rev-${o.id}`, tone: 'warn', title: `Aprobare tehnică: ${o.title}`, detail: who, action: 'Aprobă', run: open });
      if (o.procurement?.status === 'proposed')
        out.push({ key: `proc-${o.id}`, tone: 'warn', title: `Aprovizionare propusă pentru ${o.title}`, detail: `${o.procurement.supplier} · ${o.procurement.lines.reduce((s, l) => s + l.sheets, 0)} plăci`, action: 'Vezi', run: open });
      if (lane === 'ready' && !missingSheets(o) && o.payment.status === 'confirmed')
        out.push({ key: `rel-${o.id}`, tone: 'calm', title: `Poate intra în producție: ${o.title}`, detail: who, action: 'Pornește', run: open });
      if (d.tone === 'soon' && lane !== 'production')
        out.push({ key: `soon-${o.id}`, tone: 'warn', title: `${o.title}: ${d.label}`, detail: who, action: 'Deschide', run: open });
    }
    const short = (stock ?? []).filter((s) => s.status === 'short');
    if (short.length)
      out.push({
        key: 'stock',
        tone: 'warn',
        title: `${short.length === 1 ? 'Un material nu acoperă' : `${short.length} materiale nu acoperă`} comenzile`,
        detail: `De comandat: ${short.map((s) => `${s.to_order} × ${s.name}`).join(', ')}`,
        action: 'La stoc',
        run: () => go('stoc'),
      });
    else if (!stock) {
      const missing = orders.filter((o) => !['done', 'rejected', 'production'].includes(laneOf(o)) && missingSheets(o) > 0);
      if (missing.length)
        out.push({ key: 'stock', tone: 'warn', title: `Lipsesc plăci pentru ${missing.length === 1 ? 'o comandă' : `${missing.length} comenzi`}`, detail: missing.map((o) => o.title).join(', '), action: 'La stoc', run: () => go('stoc') });
    }
    const pendingAi = requests.filter((r) => r.status === 'pending').length;
    if (pendingAi)
      out.push({ key: 'ai', tone: 'calm', title: `${pendingAi === 1 ? 'O cerere' : `${pendingAi} cereri`} de acces AI suplimentar`, detail: 'Clienți care au atins limita asistentului.', action: 'Vezi', run: () => go('cereri') });
    const rank = { hot: 0, warn: 1, calm: 2 };
    return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
  }, [orders, requests, stock, now, onOpen, go]);

  const active = orders.filter((o) => !['done', 'rejected'].includes(laneOf(o)));
  const inWork = active.reduce((s, o) => s + o.total_minor, 0);
  const upcoming = active
    .map((o) => ({ o, d: due(o, now) }))
    .filter((x) => x.d.days != null && x.d.days <= 14)
    .sort((a, b) => (a.d.days ?? 0) - (b.d.days ?? 0));
  const month = overview?.periods.month;
  const hot = tasks.filter((t) => t.tone === 'hot').length;

  return (
    <section className="today">
      <header className="today__head">
        <div>
          <p className="muted">{new Date(now).toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <h1>{hello(now)}</h1>
          <p className="today__summary">
            {!loaded
              ? 'Mă uit prin comenzi…'
              : !tasks.length
                ? 'Nimic nu așteaptă după tine. Atelierul merge singur.'
                : `${tasks.length === 1 ? 'Un lucru așteaptă' : `${tasks.length} lucruri așteaptă`} o decizie${hot ? `, ${hot === 1 ? 'unul urgent' : `${hot} urgente`}` : ''}.`}
          </p>
        </div>
      </header>

      <div className="kpis">
        <button type="button" className="kpi" onClick={() => go('comenzi')}>
          <span>Comenzi deschise</span>
          <b>{active.length}</b>
          <em>{lei(inWork)} în lucru</em>
        </button>
        <button type="button" className="kpi" onClick={() => go('comenzi')}>
          <span>Termene în 7 zile</span>
          <b>{upcoming.filter((x) => (x.d.days ?? 99) <= 7).length}</b>
          <em>{upcoming.some((x) => x.d.tone === 'late') ? `${upcoming.filter((x) => x.d.tone === 'late').length} întârziate` : 'niciuna întârziată'}</em>
        </button>
        {month && (
          <button type="button" className="kpi" onClick={() => go('rapoarte')}>
            <span>Comenzi în 30 de zile</span>
            <b>{month.orders}</b>
            <em>
              din {month.offers} oferte{month.conversion_pct != null ? ` · ${month.conversion_pct}% conversie` : ''}
            </em>
          </button>
        )}
        {month && (
          <button type="button" className="kpi" onClick={() => go('rapoarte')}>
            <span>Valoare comandată, 30 zile</span>
            <b>{lei(month.ordered_minor)}</b>
            <em>ofertat {lei(month.offered_minor)}</em>
          </button>
        )}
      </div>

      <div className="today__grid">
        <div className="card card--flush">
          <header className="card__head">
            <h3>De făcut</h3>
            {tasks.length > 0 && <span className="lane__count">{tasks.length}</span>}
          </header>
          {!loaded && (
            <div className="tasks">
              <span className="skeleton" />
              <span className="skeleton" />
              <span className="skeleton" />
            </div>
          )}
          {loaded && !tasks.length && (
            <div className="tasks__done">
              <span aria-hidden>✓</span>
              <p>Totul e la zi.</p>
            </div>
          )}
          <ul className="tasks">
            {tasks.map((t) => (
              <li key={t.key} className={`task task--${t.tone}`}>
                <i aria-hidden />
                <div>
                  <b>{t.title}</b>
                  <span className="muted small">{t.detail}</span>
                </div>
                <button type="button" className={`btn btn-sm ${t.tone === 'hot' ? 'btn-primary' : 'btn-quiet'}`} onClick={t.run}>
                  {t.action}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="card card--flush">
          <header className="card__head">
            <h3>Termene apropiate</h3>
          </header>
          {!upcoming.length ? (
            <p className="muted small card__pad">Niciun termen promis în următoarele două săptămâni.</p>
          ) : (
            <ul className="agenda">
              {upcoming.map(({ o, d }) => {
                const date = new Date(o.company_review!.delivery_date!);
                return (
                  <li key={o.id}>
                    <button type="button" onClick={() => onOpen(o.id)}>
                      <span className={`agenda__date due--${d.tone}`}>
                        <b>{date.getDate()}</b>
                        <span>{date.toLocaleDateString('ro-RO', { month: 'short' })}</span>
                      </span>
                      <span className="agenda__main">
                        <b>{o.title}</b>
                        <span className="muted small">
                          {shortId(o.id)} · {clientName(o)} · {d.label}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
