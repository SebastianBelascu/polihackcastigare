// Arhiva firmei: câte un dosar pe proiect, cu ofertele, comanda, documentele de producție și
// cele de montaj și predare. Fișa de montaj, PV-ul, garanția și bonul de consum se scriu la cerere
// din datele proiectului, deci sunt mereu la zi.

import { useEffect, useMemo, useState } from 'react';
import type { ArchiveEntry, ArchiveFile, ArchiveFolder } from '../../contract/snapshot';
import { api } from '../../api';
import { handleError } from '../../state/actions';
import { lei } from '../../lib/model';
import { roDate, save, STAGE } from './office';
import { openViewer, type ViewDoc } from '../../state/viewer';

type Filter = 'all' | 'orders' | 'offers';

export function ArchivePanel({ onOpenOrder }: { onOpenOrder: (id: string) => void }) {
  const [list, setList] = useState<ArchiveEntry[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  useEffect(() => {
    api.archive!()
      .then(setList)
      .catch((e) => handleError(e, 'Nu pot încărca arhiva.'));
  }, [openId]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter(
      (f) =>
        (filter === 'all' || (filter === 'orders' ? !!f.order : !f.order)) &&
        (!q || `${f.name} ${f.client} ${f.city ?? ''} ${f.order?.number ?? ''} ${f.client_email ?? ''}`.toLowerCase().includes(q)),
    );
  }, [list, query, filter]);

  // pe ani, cei mai noi primii: arhiva se citește ca un dulap de dosare
  const years = useMemo(() => {
    const m = new Map<string, ArchiveEntry[]>();
    for (const f of shown) {
      const y = (f.order?.accepted_at ?? f.created_at).slice(0, 4);
      (m.get(y) ?? m.set(y, []).get(y)!).push(f);
    }
    return [...m].sort((a, b) => b[0].localeCompare(a[0]));
  }, [shown]);

  if (openId) return <FolderView projectId={openId} onBack={() => setOpenId(null)} onOpenOrder={onOpenOrder} />;

  return (
    <section className="office">
      <div className="archive__bar">
        <label className="field search">
          <span>Caută după client, proiect, oraș sau număr de comandă</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ex. Pop, Cluj, CMD-2026" />
        </label>
        <div className="seg seg--inline" role="tablist" aria-label="Filtru">
          {(
            [
              ['all', 'Toate'],
              ['orders', 'Cu comandă'],
              ['offers', 'Doar ofertă'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? 'is-on' : ''} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!list && <p className="muted">Se încarcă…</p>}
      {list && !shown.length && <p className="empty">Niciun dosar găsit.</p>}
      {years.map(([year, folders]) => (
        <div key={year} className="archive__year">
          <h3>
            {year} <span className="muted small">{folders.length} {folders.length === 1 ? 'dosar' : 'dosare'}</span>
          </h3>
          <div className="folders">
            {folders.map((f) => (
              <button key={f.project_id} type="button" className="folder" onClick={() => setOpenId(f.project_id)}>
                <FolderIcon />
                <span className="folder__name">{f.name}</span>
                <span className="small muted">
                  {f.client}
                  {f.city ? `, ${f.city}` : ''}
                </span>
                <span className="folder__meta small muted">
                  {f.offers} {f.offers === 1 ? 'ofertă' : 'oferte'} · {f.files} fișiere · {roDate(f.updated_at)}
                </span>
                {f.order ? (
                  <span className="row-gap folder__foot">
                    <span className={`pill ${STAGE[f.order.stage].pill}`}>{STAGE[f.order.stage].label}</span>
                    <b className="small">{lei(f.order.total_minor)}</b>
                  </span>
                ) : (
                  <span className="pill folder__foot">Fără comandă</span>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

const EXT_LABEL: Record<string, string> = { pdf: 'PDF', xlsx: 'XLSX', csv: 'CSV', dxf: 'DXF', json: 'JSON', jpg: 'JPG', png: 'PNG', glb: 'GLB', txt: 'TXT', zip: 'ZIP' };
const ext = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';

function FolderView({ projectId, onBack, onOpenOrder }: { projectId: string; onBack: () => void; onOpenOrder: (id: string) => void }) {
  const [f, setF] = useState<ArchiveFolder | null>(null);
  const [zipping, setZipping] = useState(false);

  useEffect(() => {
    api.archiveFolder!(projectId)
      .then(setF)
      .catch((e) => handleError(e, 'Nu pot deschide dosarul.'));
  }, [projectId]);

  const download = (file: ArchiveFile) => void save(() => api.archiveFile!(projectId, file));
  // tot dosarul, în ordinea secțiunilor: în vizualizator săgețile trec de la un document la altul
  const all = useMemo(
    () =>
      (f?.sections ?? []).flatMap((s) =>
        s.files.map(
          (file): ViewDoc => ({
            key: file.id,
            name: file.name,
            mime: file.mime,
            meta: [s.title, file.note, file.created_at && roDate(file.created_at), file.internal && 'intern'].filter(Boolean).join(' · '),
            load: async () => (await api.archiveFile!(projectId, file)).blob,
          }),
        ),
      ),
    [f, projectId],
  );
  const view = (file: ArchiveFile) => openViewer(all, Math.max(0, all.findIndex((d) => d.key === file.id)));
  const zip = async () => {
    setZipping(true);
    await save(() => api.archiveZip!(projectId), 'Dosarul nu s-a descărcat.');
    setZipping(false);
  };

  return (
    <section className="office">
      <nav className="crumbs" aria-label="Unde ești">
        <button type="button" className="linklike" onClick={onBack}>
          Arhivă
        </button>
        <span aria-hidden>/</span>
        <span>{f?.name ?? '…'}</span>
      </nav>
      {!f ? (
        <p className="muted">Se încarcă…</p>
      ) : (
        <>
          <header className="card folder-head">
            <div>
              <h2>{f.name}</h2>
              <p className="muted">
                {f.client}
                {f.client_details?.city ? `, ${f.client_details.city}` : ''}
                {f.client_details?.phone ? ` · ${f.client_details.phone}` : ''}
                {f.client_email ? ` · ${f.client_email}` : ''}
              </p>
              <p className="small muted">
                Creat {roDate(f.created_at)} · modificat {roDate(f.updated_at)} · {f.versions} {f.versions === 1 ? 'versiune' : 'versiuni'} de design
              </p>
              {f.order && (
                <p className="row-gap small">
                  <span className={`pill ${STAGE[f.order.stage].pill}`}>{STAGE[f.order.stage].label}</span>
                  Comanda {f.order.number} · {lei(f.order.total_minor)} · acceptată {roDate(f.order.accepted_at)}
                  {f.order.company_review?.delivery_date && ` · termen ${roDate(f.order.company_review.delivery_date)}`}
                  {f.order.company_review?.decision === 'rejected' && <span className="warn"> · motiv: {f.order.company_review.note}</span>}
                </p>
              )}
            </div>
            <div className="folder-head__actions">
              <button type="button" className="btn btn-primary" disabled={zipping} onClick={() => void zip()}>
                {zipping ? 'Pregătesc arhiva…' : 'Descarcă tot dosarul (ZIP)'}
              </button>
              {f.order && (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpenOrder(f.order!.id)}>
                  Deschide comanda
                </button>
              )}
            </div>
          </header>

          <div className="subfolders">
            {f.sections.map((s) => (
              <div key={s.key} className="card subfolder">
                <h3>
                  <FolderIcon small /> {s.title} <span className="muted small">{s.files.length}</span>
                </h3>
                {!s.files.length && <p className="small muted">Gol.</p>}
                <ul className="files">
                  {s.files.map((file) => (
                    <li key={file.id}>
                      <span className="files__ext">{EXT_LABEL[ext(file.name)] ?? ext(file.name).toUpperCase()}</span>
                      <span className="files__name">
                        <button type="button" className="linklike" onClick={() => view(file)} title="Deschide în vizualizator">
                          <b>{file.name.replace(/\.[^.]+$/, '')}</b>
                        </button>
                        <span className="small muted">
                          {[file.note, file.created_at && roDate(file.created_at), file.size && `${Math.max(1, Math.round(file.size / 1024))} KB`, file.source === 'generated' && 'generat la cerere'].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {file.internal && <span className="pill">intern</span>}
                      <span className="files__actions">
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => view(file)}>
                          Deschide
                        </button>
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => download(file)}>
                          Descarcă
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <p className="small muted">Documentele marcate „intern” rămân în atelier. Fișa de montaj, procesul-verbal și certificatul de garanție se tipăresc pentru echipa de montaj și client.</p>
        </>
      )}
    </section>
  );
}

function FolderIcon({ small }: { small?: boolean }) {
  const s = small ? 18 : 34;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden className="folder__icon">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.38a1.5 1.5 0 0 1 1.06.44L11.5 7h8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor" />
    </svg>
  );
}
