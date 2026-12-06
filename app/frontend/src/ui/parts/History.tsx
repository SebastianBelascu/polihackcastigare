// Istoricul proiectelor contului: fiecare proiect cu scena lui (camera + mobilierul) și ofertele,
// fiecare ofertă redată exact cum a fost emisă, în oricare dintre variantele ei de material.

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../state/store';
import { newProject, openProject } from '../../state/actions';
import { api, ApiError } from '../../api';
import { lei, swapMaterials } from '../../lib/model';
import { downloadDocument } from '../../lib/download';
import { RoomScene } from '../../three/Viewer';
import type { ProjectListItem, ProjectSnapshot, ProjectStatus, Quote, QuoteHistoryItem } from '../../contract/snapshot';

const STATUS: Record<ProjectStatus, [string, string]> = {
  collecting_requirements: ['Început', ''],
  room_setup: ['Camera', ''],
  design_review: ['În lucru', ''],
  quote_ready: ['Ofertă', 'pill-ok'],
  ordered: ['Comandat', 'pill-ok'],
};

const QUOTE_STATUS: Record<Quote['status'], [string, string]> = {
  final: ['Valabilă', 'pill-ok'],
  accepted: ['Acceptată', 'pill-ok'],
  superseded: ['Înlocuită', ''],
  expired: ['Expirată', 'pill-warn'],
};

const day = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const cm = (mm: number | null | undefined) => (mm ? Math.round(mm / 10) : '?');

export function HistoryPanel() {
  const open = useApp((s) => s.historyOpen);
  if (!open) return null;
  return <History />;
}

function close() {
  useApp.setState({ historyOpen: false });
}

function History() {
  const current = useApp((s) => s.projectId);
  const [projects, setProjects] = useState<ProjectListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(current);

  useEffect(() => {
    api.listProjects().then(setProjects, (e) => setError(e instanceof ApiError ? e.body.message : 'Nu ajung la server.'));
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const item = projects?.find((p) => p.project_id === selected) ?? null;

  return (
    <div className="projects-backdrop" onClick={close}>
      <section className="projects glass" role="dialog" aria-modal="true" aria-label="Proiectele mele" onClick={(e) => e.stopPropagation()}>
        <header className="projects__head">
          <div>
            <h2>Proiectele mele</h2>
            <p className="muted small">{projects ? `${projects.length} ${projects.length === 1 ? 'proiect salvat' : 'proiecte salvate'} în contul tău` : 'Le încarc…'}</p>
          </div>
          <div className="row-gap">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => void newProject()}>
              Proiect nou
            </button>
            <button type="button" className="icon-btn" aria-label="Închide" onClick={close}>
              ×
            </button>
          </div>
        </header>
        {error && <p className="callout callout--warn">{error}</p>}
        <div className="projects__body">
          <ol className="projects__list" aria-label="Proiecte">
            {projects?.map((p) => (
              <li key={p.project_id}>
                <ProjectRow p={p} current={p.project_id === current} on={p.project_id === selected} onPick={() => setSelected(p.project_id)} />
              </li>
            ))}
            {projects && !projects.length && <li className="muted small">Niciun proiect încă.</li>}
          </ol>
          {selected ? <ProjectDetail key={selected} projectId={selected} item={item} current={selected === current} /> : <div className="projects__empty muted">Alege un proiect din stânga.</div>}
        </div>
      </section>
    </div>
  );
}

function ProjectRow({ p, current, on, onPick }: { p: ProjectListItem; current: boolean; on: boolean; onPick: () => void }) {
  const s = p.summary;
  const [label, tone] = STATUS[p.status] ?? STATUS.design_review;
  const what = s?.furniture.length ? s.furniture.join(', ') : 'Fără mobilier încă';
  return (
    <button type="button" className={`hrow ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={onPick}>
      <span className="hrow__top">
        <b>{p.title}</b>
        <em className={`pill ${tone}`}>{current ? 'Deschis acum' : label}</em>
      </span>
      <span className="hrow__what">{what}</span>
      <span className="hrow__meta muted">
        {s?.room ? `Camera ${cm(s.room.width_mm)} × ${cm(s.room.depth_mm)} cm · ` : ''}
        {s?.order ? `Comandă ${lei(s.order.total_minor)}` : s?.latest_quote ? `${s.offers} ${s.offers === 1 ? 'ofertă' : 'oferte'} · ${lei(s.latest_quote.total_minor)}` : 'Fără ofertă'}
        {' · '}
        {day(p.updated_at)}
      </span>
    </button>
  );
}

type Shown = { kind: 'current' } | { kind: 'offer'; quoteId: string; variantId: string | null };

function ProjectDetail({ projectId, item, current }: { projectId: string; item: ProjectListItem | null; current: boolean }) {
  const [snap, setSnap] = useState<ProjectSnapshot | null>(null);
  // fără listarea ofertelor pe backend, lista rămâne goală (și o spunem)
  const [offers, setOffers] = useState<QuoteHistoryItem[] | null>(() => (api.listQuotes ? null : []));
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState<Shown>({ kind: 'current' });

  useEffect(() => {
    api.getProject(projectId).then(setSnap, () => setFailed(true));
    api.listQuotes?.(projectId).then(setOffers, () => setOffers([]));
  }, [projectId]);

  const offer = shown.kind === 'offer' ? (offers?.find((o) => o.quote.id === shown.quoteId) ?? null) : null;
  const variant = offer && shown.kind === 'offer' ? (offer.quote.variants?.find((v) => v.quote_id === shown.variantId) ?? null) : null;
  const scene = useMemo(() => {
    if (offer) return { room: offer.room ?? snap?.room.geometry ?? null, furniture: swapMaterials(offer.furniture, variant?.swaps) };
    return { room: snap?.room.geometry ?? null, furniture: snap?.furniture ?? [] };
  }, [offer, variant, snap]);

  if (failed) return <div className="projects__empty muted">Proiectul nu s-a putut încărca.</div>;

  const caption = offer
    ? `Oferta din ${day(offer.created_at)}${offer.version_number ? ` · v${offer.version_number}` : ''}${variant ? ` · varianta ${variant.label}` : ''}`
    : `Proiectul acum${snap?.version_number ? ` · v${snap.version_number}` : ''}`;

  return (
    <div className="projects__detail">
      <div className="projects__stage">
        {snap ? <RoomScene room={scene.room} furniture={scene.furniture} className="projects__scene" /> : <div className="projects__scene projects__scene--loading" aria-busy="true" />}
        <span className="projects__caption glass">{caption}</span>
        {!scene.furniture.length && snap && <span className="projects__hint muted small">Fără mobilier în scena asta.</span>}
      </div>

      <div className="projects__offers">
        <div className="projects__offers-head">
          <h4>Oferte</h4>
          {shown.kind === 'offer' && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setShown({ kind: 'current' })}>
              Arată proiectul acum
            </button>
          )}
        </div>
        {!offers && <p className="muted small">Le încarc…</p>}
        {offers && !offers.length && <p className="muted small">{item?.summary?.offers ? 'Ofertele nu se pot lista pe acest server.' : 'Nicio ofertă emisă pentru proiectul ăsta.'}</p>}
        <ol className="offers">
          {offers?.map((o) => (
            <OfferRow key={o.quote.id} o={o} shown={shown} onShow={(variantId) => setShown({ kind: 'offer', quoteId: o.quote.id, variantId })} />
          ))}
        </ol>
      </div>

      <footer className="projects__foot">
        <button type="button" className="btn btn-primary" onClick={() => void openProject(projectId)}>
          {current ? 'Înapoi la proiect' : item?.summary?.order ? 'Deschide comanda' : 'Deschide proiectul'}
        </button>
        <span className="muted small">Se deschide cu camera, mobilierul{item?.summary?.order ? ' și comanda' : item?.summary?.latest_quote ? ' și oferta' : ''} salvate.</span>
      </footer>
    </div>
  );
}

function OfferRow({ o, shown, onShow }: { o: QuoteHistoryItem; shown: Shown; onShow: (variantId: string | null) => void }) {
  const q = o.quote;
  const variants = q.variants ?? [];
  const [now] = useState(Date.now);
  const expired = q.status === 'final' && Date.parse(q.valid_until) < now;
  const [label, tone] = QUOTE_STATUS[expired ? 'expired' : q.status];
  const accepted = variants.find((v) => v.status === 'accepted');
  const on = shown.kind === 'offer' && shown.quoteId === q.id;
  const pdf = (url: string | null, id: string, suffix = '') =>
    url &&
    void downloadDocument({ id, type: 'report', name: `oferta-${q.id.slice(0, 8)}${suffix}.pdf`, status: 'generated', url, mime: 'application/pdf', version_id: q.version_id });
  return (
    <li className={`offers__row ${on ? 'is-on' : ''}`}>
      <div className="offers__top">
        <button type="button" className="linkish" onClick={() => onShow(accepted?.quote_id ?? variants.find((v) => v.design)?.quote_id ?? null)}>
          <b>{day(o.created_at)}</b>
          {o.version_number ? <span className="muted"> · v{o.version_number}</span> : null}
        </button>
        <em className={`pill ${accepted ? 'pill-ok' : tone}`}>{accepted ? `Acceptată: ${accepted.label}` : label}</em>
        <b className="offers__total">{lei((accepted ?? q).total_minor)}</b>
      </div>
      {variants.length > 1 ? (
        <div className="offers__variants" role="group" aria-label="Variante de material">
          {variants.map((v) => (
            <span key={v.quote_id} className={`vchip ${on && shown.kind === 'offer' && shown.variantId === v.quote_id ? 'is-on' : ''} ${v.status === 'accepted' ? 'is-accepted' : ''}`}>
              <button type="button" onClick={() => onShow(v.quote_id)} title="Arată varianta în scenă">
                {v.label} · {lei(v.total_minor)}
              </button>
              {v.pdf_url && (
                <button type="button" className="vchip__pdf" aria-label={`PDF varianta ${v.label}`} title="Descarcă PDF" onClick={() => pdf(v.pdf_url, v.quote_id, `-${v.label.toLowerCase()}`)}>
                  PDF
                </button>
              )}
            </span>
          ))}
        </div>
      ) : (
        <div className="offers__variants">
          <button type="button" className="chip" onClick={() => onShow(null)}>
            Arată în scenă
          </button>
          {q.pdf_url && (
            <button type="button" className="chip" onClick={() => pdf(q.pdf_url, q.id)}>
              PDF
            </button>
          )}
        </div>
      )}
    </li>
  );
}
