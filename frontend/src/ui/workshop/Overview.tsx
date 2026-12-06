// Privirea de ansamblu a firmei: câte oferte și comenzi pe săptămână, lună, trimestru, an,
// ce așteaptă o decizie și graficul ofertelor față de comenzi.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AdminOverview, OrderStage } from '../../contract/snapshot';
import { api } from '../../api';
import { handleError } from '../../state/actions';
import { lei } from '../../lib/model';
import { STAGE } from './office';

/** Validată cu dataviz/validate_palette.js pe fundal alb: toate verificările trec. */
const C_OFFERS = '#14967A';
const C_ORDERS = '#D0861F';

const RANGES = [
  [7, '7 zile'],
  [30, '30 zile'],
  [90, '90 zile'],
  [365, '12 luni'],
] as const;

const PERIODS = [
  ['week', 'Ultima săptămână'],
  ['month', 'Ultima lună'],
  ['quarter', 'Ultimele 3 luni'],
  ['year', 'Ultimul an'],
  ['all', 'De la început'],
] as const;

export function Overview({ go }: { go: (tab: 'oferte' | 'stoc' | 'comenzi') => void }) {
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<AdminOverview | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api.adminOverview!(days)
        .then((d) => live && setData(d))
        .catch((e) => live && handleError(e, 'Nu pot încărca privirea de ansamblu.'));
    void load();
    const t = window.setInterval(load, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [days]);

  if (!data) return <p className="muted">Se încarcă…</p>;
  const stages = (Object.keys(STAGE) as OrderStage[]).map((k) => [k, data.stages[k] ?? 0] as const);
  const totalOrders = stages.reduce((s, [, n]) => s + n, 0);

  return (
    <section className="office">
      <div className="attention">
        <button type="button" className={`attention__item ${data.to_confirm ? 'is-hot' : ''}`} onClick={() => go('oferte')}>
          <b>{data.to_confirm}</b>
          <span>{data.to_confirm === 1 ? 'comandă de confirmat' : 'comenzi de confirmat'}</span>
        </button>
        <button type="button" className={`attention__item ${data.stock_alerts ? 'is-hot' : ''}`} onClick={() => go('stoc')}>
          <b>{data.stock_alerts}</b>
          <span>{data.stock_alerts === 1 ? 'material sub necesar' : 'materiale sub necesar'}</span>
        </button>
        <button type="button" className="attention__item" onClick={() => go('oferte')}>
          <b>{data.awaiting_client}</b>
          <span>{data.awaiting_client === 1 ? 'ofertă așteaptă clientul' : 'oferte așteaptă clientul'}</span>
        </button>
      </div>

      <div className="card">
        <h3>Oferte și comenzi pe perioade</h3>
        <div className="table-scroll">
          <table className="table table--num">
            <thead>
              <tr>
                <th>Perioada</th>
                <th>Oferte emise</th>
                <th>Comenzi</th>
                <th>Confirmate de firmă</th>
                <th>Conversie</th>
                <th>Valoare ofertată</th>
                <th>Valoare comandată</th>
              </tr>
            </thead>
            <tbody>
              {PERIODS.map(([k, label]) => {
                const p = data.periods[k];
                return (
                  <tr key={k}>
                    <td>{label}</td>
                    <td>{p.offers}</td>
                    <td>{p.orders}</td>
                    <td>{p.confirmed}</td>
                    <td>{p.conversion_pct == null ? '—' : `${p.conversion_pct}%`}</td>
                    <td>{lei(p.offered_minor)}</td>
                    <td>{lei(p.ordered_minor)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small muted">O ofertă cu mai multe variante de material se numără o dată. Comenzile refuzate de firmă nu intră în total.</p>
      </div>

      <div className="card">
        <div className="row-between">
          <h3>Oferte față de comenzi</h3>
          <div className="seg seg--inline" role="tablist" aria-label="Interval">
            {RANGES.map(([d, label]) => (
              <button key={d} type="button" role="tab" aria-selected={days === d} className={days === d ? 'is-on' : ''} onClick={() => setDays(d)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <ul className="legend" aria-label="Legendă">
          <li>
            <i style={{ background: C_OFFERS }} /> Oferte emise
          </li>
          <li>
            <i style={{ background: C_ORDERS }} /> Comenzi acceptate de clienți
          </li>
        </ul>
        <BarChart data={data.series} />
        <details className="small">
          <summary>Vezi ca tabel</summary>
          <table className="table table--num">
            <thead>
              <tr>
                <th>{data.series.bucket === 'day' ? 'Ziua' : data.series.bucket === 'week' ? 'Săptămâna din' : 'Luna'}</th>
                <th>Oferte</th>
                <th>Comenzi</th>
                <th>Valoare ofertată</th>
              </tr>
            </thead>
            <tbody>
              {data.series.points.map((p) => (
                <tr key={p.start}>
                  <td>{bucketLabel(p.start, data.series.bucket, true)}</td>
                  <td>{p.offers}</td>
                  <td>{p.orders}</td>
                  <td>{lei(p.offered_minor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>

      <div className="office__two">
        <div className="card">
          <h3>Comenzile, după stare</h3>
          {totalOrders === 0 ? (
            <p className="muted small">Nicio comandă încă.</p>
          ) : (
            <ul className="stages">
              {stages.map(([k, n]) => (
                <li key={k}>
                  <span className={`pill ${STAGE[k].pill}`}>{STAGE[k].label}</span>
                  <span className="stages__bar" aria-hidden>
                    <i style={{ width: `${(100 * n) / totalOrders}%` }} />
                  </span>
                  <b>{n}</b>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => go('comenzi')}>
            Deschide comenzile
          </button>
        </div>
        <div className="card">
          <h3>Ce se cere în oferte</h3>
          <p className="small muted">Corpurile din ofertele emise în intervalul ales.</p>
          {data.furniture.length ? (
            <ul className="stages">
              {data.furniture.map((f) => (
                <li key={f.name}>
                  <span>{f.name}</span>
                  <span className="stages__bar" aria-hidden>
                    <i style={{ width: `${(100 * f.count) / data.furniture[0].count}%` }} />
                  </span>
                  <b>{f.count}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Nicio ofertă în interval.</p>
          )}
        </div>
      </div>
    </section>
  );
}

const MONTHS = ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function bucketLabel(iso: string, bucket: AdminOverview['series']['bucket'], long = false) {
  const [y, m, d] = iso.split('-').map(Number);
  if (bucket === 'month') return `${MONTHS[m - 1]}${long ? ` ${y}` : ''}`;
  return `${d} ${MONTHS[m - 1]}${long ? ` ${y}` : ''}`;
}

/** Coloane grupate (oferte, comenzi) pe aceeași axă de numere; hover pe fiecare interval. */
function BarChart({ data }: { data: AdminOverview['series'] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = data.points;
  const H = 220;
  const pad = { l: 34, r: 8, t: 12, b: 28 };
  const plotW = width - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const max = Math.max(1, ...pts.map((p) => Math.max(p.offers, p.orders)));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : Math.ceil(max / 5);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const band = plotW / Math.max(1, pts.length);
  const bar = Math.max(2, Math.min(12, (band - 6) / 2));
  const y = (v: number) => pad.t + plotH - (v / top) * plotH;
  const every = Math.max(1, Math.ceil(pts.length / Math.floor(plotW / 56)));

  const column = (x: number, v: number, color: string) => {
    if (!v) return null;
    const h = (v / top) * plotH;
    const r = Math.min(4, bar / 2, h);
    const y0 = pad.t + plotH;
    return <path d={`M${x},${y0} V${y0 - h + r} Q${x},${y0 - h} ${x + r},${y0 - h} H${x + bar - r} Q${x + bar},${y0 - h} ${x + bar},${y0 - h + r} V${y0} Z`} fill={color} />;
  };

  const h = hover == null ? null : pts[hover];
  return (
    <div className="chart" ref={box} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={H} role="img" aria-label={`Oferte și comenzi, ultimele ${data.days} zile`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="chart__grid" />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="chart__tick">
              {t}
            </text>
          </g>
        ))}
        {pts.map((p, i) => {
          const x0 = pad.l + i * band + (band - (2 * bar + 2)) / 2;
          return (
            <g key={p.start}>
              {hover === i && <rect x={pad.l + i * band} y={pad.t} width={band} height={plotH} className="chart__hover" />}
              {column(x0, p.offers, C_OFFERS)}
              {column(x0 + bar + 2, p.orders, C_ORDERS)}
              {i % every === 0 && (
                <text x={pad.l + i * band + band / 2} y={H - 8} textAnchor="middle" className="chart__tick">
                  {bucketLabel(p.start, data.bucket)}
                </text>
              )}
              <rect x={pad.l + i * band} y={pad.t} width={band} height={plotH + pad.b} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          );
        })}
      </svg>
      {h && hover != null && (
        <div className="chart__tip" style={{ left: Math.min(width - 190, Math.max(0, pad.l + hover * band + band / 2 - 90)) }}>
          <b>{data.bucket === 'week' ? `Săptămâna din ${bucketLabel(h.start, 'day', true)}` : bucketLabel(h.start, data.bucket, true)}</b>
          <span>
            <i style={{ background: C_OFFERS }} /> {h.offers} {h.offers === 1 ? 'ofertă' : 'oferte'} · {lei(h.offered_minor)}
          </span>
          <span>
            <i style={{ background: C_ORDERS }} /> {h.orders} {h.orders === 1 ? 'comandă' : 'comenzi'}
          </span>
        </div>
      )}
    </div>
  );
}
