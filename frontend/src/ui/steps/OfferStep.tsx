// Pasul 3: oferta finală, legată de o versiune. Prețul vine calculat de backend; aici doar îl arătăm.

import { useState } from 'react';
import { useApp } from '../../state/store';
import { acceptQuote, goto } from '../../state/actions';
import { lei } from '../../lib/model';
import { FurniturePreview } from '../../three/Viewer';
import { shortVersion } from '../parts/Chrome';
import { downloadDocument } from '../../lib/download';
import { validCui } from '../../lib/cui';
import type { ClientDetails } from '../../contract/snapshot';

const EMPTY: Required<ClientDetails> = {
  type: 'person', name: '', city: '', phone: '', email: '', street: '', county: '',
  postal_code: '', company_name: '', cui: '', reg_com: '',
};

export function OfferStep() {
  const quote = useApp((s) => s.quote);
  const snapshot = useApp((s) => s.snapshot);
  const [client, setClient] = useState<Required<ClientDetails>>(EMPTY);
  const [custom, setCustom] = useState(false);
  const [sending, setSending] = useState(false);
  const set = (k: keyof ClientDetails) => (e: { target: { value: string } }) => setClient({ ...client, [k]: e.target.value });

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
  const company = client.type === 'company';
  const cuiBad = company && client.cui.trim() !== '' && !validCui(client.cui);
  const emailBad = client.email.trim() !== '' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(client.email.trim());
  const ready =
    client.name.trim().length > 1 &&
    client.city.trim().length > 1 &&
    client.street.trim().length > 3 &&
    /^[+0-9 ()-]{9,}$/.test(client.phone.trim()) &&
    !emailBad &&
    (!company || (client.company_name.trim().length > 1 && validCui(client.cui))) &&
    custom;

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
          {quote.pdf_url && (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() =>
                void downloadDocument({
                  id: quote.id,
                  type: 'report',
                  name: `oferta-${quote.id.slice(0, 8)}.pdf`,
                  status: 'generated',
                  url: quote.pdf_url!,
                  mime: 'application/pdf',
                  version_id: quote.version_id,
                })
              }
            >
              Descarcă oferta (PDF)
            </button>
          )}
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
            await acceptQuote(company ? client : { ...client, company_name: '', cui: '', reg_com: '' });
            setSending(false);
          }}
        >
          <h4>Date de facturare și livrare</h4>
          <div className="seg seg--inline" role="radiogroup" aria-label="Cine cumpără">
            <button type="button" role="radio" aria-checked={!company} className={!company ? 'is-on' : ''} onClick={() => setClient({ ...client, type: 'person' })}>
              Persoană fizică
            </button>
            <button type="button" role="radio" aria-checked={company} className={company ? 'is-on' : ''} onClick={() => setClient({ ...client, type: 'company' })}>
              Firmă
            </button>
          </div>
          {company && (
            <div className="grid3">
              <label className="field">
                <span>Denumire firmă</span>
                <input autoComplete="organization" value={client.company_name} onChange={set('company_name')} required />
              </label>
              <label className="field">
                <span>CUI</span>
                <input inputMode="numeric" placeholder="RO12345678" value={client.cui} onChange={set('cui')} aria-invalid={cuiBad} required />
                {cuiBad && <span className="field__error">CUI-ul nu e valid. Verifică cifrele.</span>}
              </label>
              <label className="field">
                <span>Nr. Reg. Com. (opțional)</span>
                <input placeholder="J12/1234/2020" value={client.reg_com} onChange={set('reg_com')} />
              </label>
            </div>
          )}
          <div className="grid3">
            <label className="field">
              <span>{company ? 'Persoană de contact' : 'Nume și prenume'}</span>
              <input autoComplete="name" value={client.name} onChange={set('name')} required />
            </label>
            <label className="field">
              <span>Telefon</span>
              <input type="tel" autoComplete="tel" value={client.phone} onChange={set('phone')} required />
            </label>
            <label className="field">
              <span>Email (opțional)</span>
              <input type="email" autoComplete="email" value={client.email} onChange={set('email')} aria-invalid={emailBad} />
            </label>
          </div>
          <label className="field">
            <span>{company ? 'Adresa sediului (stradă, număr)' : 'Adresa de livrare (stradă, număr, bloc, apartament)'}</span>
            <input autoComplete="street-address" value={client.street} onChange={set('street')} required />
          </label>
          <div className="grid3">
            <label className="field">
              <span>Localitate</span>
              <input autoComplete="address-level2" value={client.city} onChange={set('city')} required />
            </label>
            <label className="field">
              <span>Județ</span>
              <input autoComplete="address-level1" value={client.county} onChange={set('county')} />
            </label>
            <label className="field">
              <span>Cod poștal</span>
              <input inputMode="numeric" autoComplete="postal-code" value={client.postal_code} onChange={set('postal_code')} />
            </label>
          </div>
          <label className="check check--top">
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} required />
            <span>
              Am înțeles că mobilierul e făcut după dimensiunile mele și, conform art. 16 lit. c) din OUG 34/2014, nu pot
              renunța la comandă în 14 zile. Am garanția legală de conformitate de 2 ani.
            </span>
          </label>
          <div className="row-gap">
            <button type="submit" className="btn btn-primary" disabled={!ready || outdated || sending}>
              Accept oferta
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => goto('mobilier')}>
              Mai modific
            </button>
          </div>
          <p className="small muted">
            Acceptarea creează comanda și primești confirmarea în PDF. Plătești avansul în pasul următor. Datele le folosim
            doar pentru comandă, factură și livrare.
          </p>
        </form>
      </section>
    </main>
  );
}
