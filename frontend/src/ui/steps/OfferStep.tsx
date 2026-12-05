// Pasul 3: oferta finală, legată de o versiune. Prețul vine calculat de backend; aici doar îl arătăm.

import { useState } from 'react';
import { useApp } from '../../state/store';
import { acceptQuote, goto } from '../../state/actions';
import { lei } from '../../lib/model';
import { FurniturePreview } from '../../three/Viewer';
import { shortVersion } from '../parts/Chrome';

export function OfferStep() {
  const quote = useApp((s) => s.quote);
  const snapshot = useApp((s) => s.snapshot);
  const [client, setClient] = useState({ name: '', city: '', phone: '' });
  const [sending, setSending] = useState(false);

  if (!quote || !snapshot) {
    return (
      <main className="page">
        <p>Nu există încă o ofertă pentru acest proiect.</p>
        <button type="button" className="btn btn-primary" onClick={() => goto('mobilier')}>
          Înapoi la mobilier
        </button>
      </main>
    );
  }

  const outdated = quote.version_id !== snapshot.version_id || quote.status === 'superseded';
  const valid = new Date(quote.valid_until).toLocaleDateString('ro-RO', { day: 'numeric', month: 'long' });
  const ready = client.name.trim().length > 1 && client.city.trim().length > 1 && /^[+0-9 ()-]{9,}$/.test(client.phone.trim());

  return (
    <main className="page offer">
      <section className="offer__visual">
        <FurniturePreview furniture={snapshot.furniture} className="offer__canvas" />
        <ul className="offer__summary">
          {quote.furniture_summary.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>

      <section className="offer__doc card">
        <header>
          <h1>Oferta ta</h1>
          <p className="muted small">
            Versiunea {shortVersion({ id: quote.version_id, number: snapshot.version_number ?? 0 })} · valabilă până pe {valid}
            {quote.delivery_days ? ` · gata în ~${quote.delivery_days} zile lucrătoare` : ''}
          </p>
        </header>
        {outdated && (
          <p className="callout callout--warn">
            Ai schimbat proiectul după ce am făcut oferta. Generează una nouă din pasul Mobilierul.
          </p>
        )}

        <dl className="lines">
          {quote.lines.map((l) => (
            <div key={l.label} className="lines__row">
              <dt>
                {l.label}
                {l.detail && <span className="muted small">{l.detail}</span>}
              </dt>
              <dd>{lei(l.amount_minor)}</dd>
            </div>
          ))}
          <div className="lines__row lines__sub">
            <dt>Subtotal</dt>
            <dd>{lei(quote.subtotal_minor)}</dd>
          </div>
          <div className="lines__row lines__sub">
            <dt>{quote.tax_label}</dt>
            <dd>{lei(quote.tax_minor)}</dd>
          </div>
          <div className="lines__row lines__total">
            <dt>Total</dt>
            <dd>{lei(quote.total_minor)}</dd>
          </div>
        </dl>

        <div className="services">
          <div>
            <h4>Inclus</h4>
            <ul>
              {quote.services.included.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
          {quote.services.excluded.length > 0 && (
            <div>
              <h4>Nu e inclus</h4>
              <ul className="muted">
                {quote.services.excluded.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <form
          className="client-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!ready || outdated) return;
            setSending(true);
            await acceptQuote({ name: client.name.trim(), city: client.city.trim(), phone: client.phone.trim() });
            setSending(false);
          }}
        >
          <h4>Datele tale</h4>
          <div className="grid3">
            <label className="field">
              <span>Nume</span>
              <input autoComplete="name" value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} required />
            </label>
            <label className="field">
              <span>Oraș</span>
              <input autoComplete="address-level2" value={client.city} onChange={(e) => setClient({ ...client, city: e.target.value })} required />
            </label>
            <label className="field">
              <span>Telefon</span>
              <input type="tel" autoComplete="tel" value={client.phone} onChange={(e) => setClient({ ...client, phone: e.target.value })} required />
            </label>
          </div>
          <div className="row-gap">
            <button type="submit" className="btn btn-primary" disabled={!ready || outdated || sending}>
              Accept oferta
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => goto('mobilier')}>
              Mai modific
            </button>
          </div>
          <p className="small muted">Acceptarea creează comanda. Plătești avansul în pasul următor.</p>
        </form>
      </section>
    </main>
  );
}
