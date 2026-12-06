// Comenzile atelierului: tablou pe etape (implicit) sau listă sortabilă, cu căutare și filtre.
// Un clic deschide comanda în panoul din dreapta; lista rămâne pe loc.

import { useMemo, useState } from 'react';
import type { Order } from '../../contract/snapshot';
import { lei } from '../../lib/model';
import { LANES, STATUS, clientName, due, flags, laneOf, matches, nextStep, shortId, useNow, type Lane } from './pipeline';

type View = 'board' | 'list';
type Filter = 'all' | 'attention' | 'due' | 'rejected';
type SortKey = 'due' | 'created' | 'total' | 'client';

const VIEW_KEY = 'cota.orders.view';

export function OrdersPanel({
  orders,
  loaded,
  openId,
  onOpen,
  actions,
}: {
  orders: Order[];
  loaded: boolean;
  openId: string | null;
  onOpen: (id: string) => void;
  actions?: React.ReactNode;
}) {
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) as View) || 'board');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'due', dir: 1 });
  const now = useNow();

  const pickView = (v: View) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };

  const counts = useMemo(() => {
    const c = { attention: 0, due: 0, rejected: 0 };
    for (const o of orders) {
      const l = laneOf(o);
      if (l === 'rejected') c.rejected++;
      else {
        if (flags(o).length || l === 'confirm') c.attention++;
        if (['late', 'soon'].includes(due(o, now).tone)) c.due++;
      }
    }
    return c;
  }, [orders, now]);

  const shown = useMemo(
    () =>
      orders.filter((o) => {
        if (!matches(o, q)) return false;
        const l = laneOf(o);
        if (filter === 'rejected') return l === 'rejected';
        if (l === 'rejected') return false;
        if (filter === 'attention') return flags(o).length > 0 || l === 'confirm';
        if (filter === 'due') return ['late', 'soon'].includes(due(o, now).tone);
        return true;
      }),
    [orders, q, filter, now],
  );

  const sorted = useMemo(() => {
    const val = (o: Order): number | string => {
      switch (sort.key) {
        case 'due':
          return due(o, now).days ?? Number.MAX_SAFE_INTEGER;
        case 'created':
          return Date.parse(o.created_at);
        case 'total':
          return o.total_minor;
        default:
          return clientName(o).toLowerCase();
      }
    };
    return [...shown].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [shown, sort, now]);

  const lanes = useMemo(() => {
    const by = new Map<Lane, Order[]>(LANES.map((l) => [l.id, []]));
    for (const o of sorted) by.get(laneOf(o))?.push(o);
    return by;
  }, [sorted]);

  const sortBy = (key: SortKey) => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : key === 'created' || key === 'total' ? -1 : 1 }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : '');

  return (
    <section className="orders">
      <header className="orders__bar">
        <label className="searchbox">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.6" fill="none" />
            <path d="M10.6 10.6 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input type="search" placeholder="Caută client, oraș, telefon, număr…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Caută comenzi" />
        </label>
        <div className="chips" role="radiogroup" aria-label="Filtru">
          {(
            [
              ['all', 'Toate', null],
              ['attention', 'Cer atenție', counts.attention],
              ['due', 'Termen apropiat', counts.due],
              ['rejected', 'Refuzate', counts.rejected],
            ] as const
          ).map(([id, label, n]) => (
            <button key={id} type="button" role="radio" aria-checked={filter === id} className={`chip ${filter === id ? 'is-on' : ''}`} onClick={() => setFilter(id)}>
              {label}
              {n ? <em>{n}</em> : null}
            </button>
          ))}
        </div>
        <span className="orders__spacer" />
        {actions}
        <div className="seg seg--inline" role="radiogroup" aria-label="Afișare">
          <button type="button" role="radio" aria-checked={view === 'board'} className={view === 'board' ? 'is-on' : ''} onClick={() => pickView('board')}>
            Tablou
          </button>
          <button type="button" role="radio" aria-checked={view === 'list'} className={view === 'list' ? 'is-on' : ''} onClick={() => pickView('list')}>
            Listă
          </button>
        </div>
      </header>

      {!loaded && <BoardSkeleton />}
      {loaded && !orders.length && (
        <div className="empty">
          <b>Nicio comandă încă</b>
          <p className="muted">Când un client acceptă o ofertă, comanda apare aici, în coloana „De confirmat”.</p>
        </div>
      )}
      {loaded && orders.length > 0 && !shown.length && (
        <div className="empty">
          <b>Nimic pentru filtrul ales</b>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={() => {
              setQ('');
              setFilter('all');
            }}
          >
            Arată toate comenzile
          </button>
        </div>
      )}

      {loaded && shown.length > 0 && (view === 'board' && filter !== 'rejected' ? (
        <div className="board">
          {LANES.map((l) => {
            const list = lanes.get(l.id) ?? [];
            const sum = list.reduce((s, o) => s + o.total_minor, 0);
            return (
              <div key={l.id} className={`lane lane--${l.id} ${list.length ? '' : 'is-empty'}`}>
                <header className="lane__head" title={l.hint}>
                  <b>{l.label}</b>
                  <span className="lane__count">{list.length}</span>
                  {sum > 0 && <span className="lane__sum">{lei(sum)}</span>}
                </header>
                <div className="lane__cards">
                  {list.map((o) => (
                    <OrderCard key={o.id} o={o} now={now} active={o.id === openId} onOpen={() => onOpen(o.id)} />
                  ))}
                  {!list.length && <p className="lane__empty">—</p>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="table-scroll card card--flush">
          <table className="table otable">
            <thead>
              <tr>
                <th>Nr.</th>
                <th>Lucrarea</th>
                <th>
                  <button type="button" className="th-sort" onClick={() => sortBy('client')}>
                    Client{arrow('client')}
                  </button>
                </th>
                <th>Etapa</th>
                <th>Pasul următor</th>
                <th>
                  <button type="button" className="th-sort" onClick={() => sortBy('due')}>
                    Termen{arrow('due')}
                  </button>
                </th>
                <th>
                  <button type="button" className="th-sort" onClick={() => sortBy('created')}>
                    Primită{arrow('created')}
                  </button>
                </th>
                <th className="num">
                  <button type="button" className="th-sort" onClick={() => sortBy('total')}>
                    Valoare{arrow('total')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((o) => {
                const d = due(o, now);
                return (
                  <tr key={o.id} className={o.id === openId ? 'is-active' : ''} onClick={() => onOpen(o.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen(o.id)}>
                    <td className="muted">{shortId(o.id)}</td>
                    <td>
                      <b>{o.title}</b>
                      <span className="otable__flags">
                        {flags(o).map((f) => (
                          <em key={f.label} className={`pill pill-${f.tone}`}>
                            {f.label}
                          </em>
                        ))}
                      </span>
                    </td>
                    <td>
                      {clientName(o)}
                      <span className="muted small"> · {o.client.city}</span>
                    </td>
                    <td>
                      <span className={`status status--${o.status}`}>{laneOf(o) === 'confirm' ? 'De confirmat' : STATUS[o.status]}</span>
                    </td>
                    <td className="small">{nextStep(o)}</td>
                    <td>{d.tone !== 'none' ? <span className={`due due--${d.tone}`}>{d.label}</span> : <span className="muted">—</span>}</td>
                    <td className="muted small">{new Date(o.created_at).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short' })}</td>
                    <td className="num">
                      <b>{lei(o.total_minor)}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

function OrderCard({ o, now, active, onOpen }: { o: Order; now: number; active: boolean; onOpen: () => void }) {
  const d = due(o, now);
  const f = flags(o);
  const step = nextStep(o);
  return (
    <button type="button" className={`ocard ${active ? 'is-active' : ''} ${d.tone === 'late' ? 'is-late' : ''}`} onClick={onOpen}>
      <span className="ocard__top">
        <span className="ocard__id">{shortId(o.id)}</span>
        {d.tone !== 'none' && <span className={`due due--${d.tone}`}>{d.label}</span>}
      </span>
      <b className="ocard__title">{o.title}</b>
      <span className="ocard__client">
        {clientName(o)}
        {o.client.city ? ` · ${o.client.city}` : ''}
      </span>
      {f.length > 0 && (
        <span className="ocard__flags">
          {f.map((x) => (
            <em key={x.label} className={`pill pill-${x.tone}`}>
              {x.label}
            </em>
          ))}
        </span>
      )}
      <span className="ocard__foot">
        <span className="ocard__next">{step}</span>
        <b>{lei(o.total_minor)}</b>
      </span>
    </button>
  );
}

function BoardSkeleton() {
  return (
    <div className="board" aria-busy="true" aria-label="Se încarcă">
      {LANES.slice(0, 4).map((l) => (
        <div key={l.id} className="lane">
          <header className="lane__head">
            <b>{l.label}</b>
          </header>
          <div className="lane__cards">
            <span className="skeleton" />
            <span className="skeleton" />
          </div>
        </div>
      ))}
    </div>
  );
}
