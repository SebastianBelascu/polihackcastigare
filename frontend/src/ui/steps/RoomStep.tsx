// Pasul 1: camera. Poze (reconstrucție în backend) sau cote introduse manual.
// Planul e doar previzualizare; backendul acceptă sau respinge geometria la confirmare.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomGeometry, RoomOpening } from '../../contract/snapshot';
import { useApp } from '../../state/store';
import { capabilities, usingMock } from '../../api';
import { confirmRoom, goto, refresh, removePhoto, uploadPhotos } from '../../state/actions';
import { bounds, lOutline, rectOutline, walls } from '../../lib/room';
import { RoomPlan } from '../parts/RoomPlan';

interface Draft {
  shape: 'rect' | 'L';
  w: number; // cm
  l: number;
  h: number;
  cw: number;
  cl: number;
  openings: RoomOpening[];
}

function fromGeometry(g: RoomGeometry | null | undefined): Draft {
  if (!g) return { shape: 'rect', w: 360, l: 420, h: 260, cw: 120, cl: 150, openings: [] };
  const b = bounds(g.outline_mm);
  const isL = g.outline_mm.length === 6;
  let cw = 120;
  let cl = 150;
  if (isL) {
    const p = g.outline_mm;
    cw = (p[2][0] - p[3][0]) / 10;
    cl = (p[4][1] - p[3][1]) / 10;
  }
  return { shape: isL ? 'L' : 'rect', w: (b.maxX - b.minX) / 10, l: (b.maxZ - b.minZ) / 10, h: g.height_mm / 10, cw, cl, openings: g.openings };
}

function toGeometry(d: Draft): RoomGeometry {
  const mm = (v: number) => Math.round(v * 10);
  const outline = d.shape === 'L' ? lOutline(mm(d.w), mm(d.l), mm(d.cw), mm(d.cl)) : rectOutline(mm(d.w), mm(d.l));
  const n = outline.length;
  return { outline_mm: outline, height_mm: mm(d.h), openings: d.openings.map((o) => ({ ...o, wall_index: o.wall_index % n })) };
}

const WALL_NAMES = ['spate', 'dreapta', 'față', 'stânga'];
function wallName(i: number, n: number) {
  return n === 4 ? `Peretele ${i + 1} (${WALL_NAMES[i]})` : `Peretele ${i + 1}`;
}

export function RoomStep() {
  const room = useApp((s) => s.snapshot?.room);
  const busy = useApp((s) => s.busy);
  const furniture = useApp((s) => s.snapshot?.furniture);
  const recon = room?.reconstruction;
  const working = recon?.status === 'queued' || recon?.status === 'running';
  const [draft, setDraft] = useState<Draft>(() => fromGeometry(room?.geometry));
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const geometry = useMemo(() => toGeometry(draft), [draft]);
  const ws = useMemo(() => walls(geometry.outline_mm), [geometry]);

  // cât lucrează reconstrucția, citim snapshotul periodic (merge la fel cu backendul real)
  useEffect(() => {
    if (!working) return;
    const t = window.setInterval(() => void refresh(), 900);
    return () => clearInterval(t);
  }, [working]);

  // când sosește o estimare nouă din poze, o punem în formular
  const lastRecon = useRef(recon?.status);
  useEffect(() => {
    if (recon?.status === 'ready' && lastRecon.current !== 'ready' && room?.geometry) setDraft(fromGeometry(room.geometry));
    lastRecon.current = recon?.status;
  }, [recon?.status, room?.geometry]);

  const put = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const putOpening = (id: string, p: Partial<RoomOpening>) => setDraft((d) => ({ ...d, openings: d.openings.map((o) => (o.id === id ? { ...o, ...p } : o)) }));
  const addOpening = (type: 'door' | 'window') =>
    setDraft((d) => ({
      ...d,
      openings: [
        ...d.openings,
        type === 'door'
          ? { id: `door_${Date.now()}`, type, wall_index: 2, offset_mm: 300, width_mm: 900, height_mm: 2100 }
          : { id: `window_${Date.now()}`, type, wall_index: 0, offset_mm: 1000, width_mm: 1200, height_mm: 1400, sill_mm: 900 },
      ],
    }));

  const estimated = room?.measurements_status === 'unconfirmed';
  const confirmed = room?.measurements_status === 'confirmed';
  const photos = room?.assets?.filter((a) => a.kind === 'photo') ?? [];

  const onConfirm = async () => {
    setSaving(true);
    const ok = await confirmRoom(geometry);
    setSaving(false);
    if (ok) goto('mobilier');
  };

  return (
    <main className="room">
      <section className="room__form">
        <header>
          <h1>Camera</h1>
          <p className="muted">Pornim de la cotele camerei, ca mobilierul să se potrivească la milimetru. Poți încărca poze sau scrie cotele direct.</p>
        </header>

        <div
          className={`drop ${dragOver ? 'is-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void uploadPhotos([...e.dataTransfer.files]);
          }}
        >
          <input ref={fileRef} type="file" accept={usingMock ? "image/*" : "image/jpeg,image/png"} multiple hidden onChange={(e) => e.target.files && void uploadPhotos([...e.target.files])} />
          <div>
            <b>Poze cu camera</b>
            <p className="small muted">{capabilities.reconstruction ? '3–6 poze din colțuri, cu ușa și fereastra în cadru. Estimăm cotele, tu le verifici.' : 'Pozele rămân la proiect, ca atelierul să vadă camera. Cotele le scrii mai jos.'}</p>
          </div>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => fileRef.current?.click()} disabled={working}>
            Alege poze
          </button>
          {photos.length > 0 && (
            <ul className="thumbs">
              {photos.map((a) => (
                <li key={a.id}>
                  {a.url ? <img src={a.url} alt={a.name} /> : <span>{a.name}</span>}
                  <button type="button" aria-label={`Șterge ${a.name}`} onClick={() => void removePhoto(a.id)}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {recon && recon.status !== 'none' && (
            <div className={`job job--${recon.status}`} aria-live="polite">
              <div className="meter">
                <i style={{ width: `${Math.round((recon.progress ?? (working ? 0.05 : 1)) * 100)}%` }} />
              </div>
              <span className="small">{recon.status === 'failed' ? recon.message ?? 'Reconstrucția a eșuat. Scrie cotele manual.' : recon.message}</span>
            </div>
          )}
        </div>

        <fieldset className="card">
          <legend>Forma și cotele</legend>
          {capabilities.roomShapes && (
            <div className="seg seg--inline" role="radiogroup" aria-label="Forma camerei">
              <button type="button" role="radio" aria-checked={draft.shape === 'rect'} className={draft.shape === 'rect' ? 'is-on' : ''} onClick={() => put({ shape: 'rect', openings: draft.openings.map((o) => ({ ...o, wall_index: o.wall_index % 4 })) })}>
                Dreptunghi
              </button>
              <button type="button" role="radio" aria-checked={draft.shape === 'L'} className={draft.shape === 'L' ? 'is-on' : ''} onClick={() => put({ shape: 'L' })}>
                În formă de L
              </button>
            </div>
          )}
          <div className="grid3">
            <Num label="Lățime" value={draft.w} onChange={(w) => put({ w })} />
            <Num label="Lungime" value={draft.l} onChange={(l) => put({ l })} />
            <Num label="Înălțime" value={draft.h} onChange={(h) => put({ h })} />
          </div>
          {draft.shape === 'L' && (
            <div className="grid3">
              <Num label="Colț tăiat, lățime" value={draft.cw} onChange={(cw) => put({ cw })} />
              <Num label="Colț tăiat, lungime" value={draft.cl} onChange={(cl) => put({ cl })} />
            </div>
          )}
        </fieldset>

        {capabilities.openings && (
        <fieldset className="card">
          <legend>Uși și ferestre</legend>
          {draft.openings.length === 0 && <p className="small muted">Adaugă ușa camerei, ca mobilierul să nu o blocheze.</p>}
          {draft.openings.map((o) => (
            <div key={o.id} className="opening">
              <b>{o.type === 'door' ? 'Ușă' : 'Fereastră'}</b>
              <label className="field">
                <span>Perete</span>
                <select value={o.wall_index % ws.length} onChange={(e) => putOpening(o.id, { wall_index: Number(e.target.value) })}>
                  {ws.map((w) => (
                    <option key={w.index} value={w.index}>
                      {wallName(w.index, ws.length)} · {Math.round(w.length / 10)} cm
                    </option>
                  ))}
                </select>
              </label>
              <Num label="De la colț" value={o.offset_mm / 10} onChange={(v) => putOpening(o.id, { offset_mm: v * 10 })} />
              <Num label="Lățime" value={o.width_mm / 10} onChange={(v) => putOpening(o.id, { width_mm: v * 10 })} />
              <button type="button" className="icon-btn" aria-label="Șterge golul" onClick={() => put({ openings: draft.openings.filter((x) => x.id !== o.id) })}>
                ×
              </button>
            </div>
          ))}
          <div className="row-gap">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => addOpening('door')}>
              Adaugă ușă
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => addOpening('window')}>
              Adaugă fereastră
            </button>
          </div>
        </fieldset>
        )}

        <footer className="room__actions">
          <button type="button" className="btn btn-primary" onClick={() => void onConfirm()} disabled={saving || busy || working}>
            {confirmed ? 'Salvează cotele' : 'Confirm cotele'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => goto('mobilier')}>
            {confirmed ? 'Mergi la mobilier' : 'Continuă fără cameră'}
          </button>
        </footer>
        {!confirmed && <p className="small muted">Fără cote confirmate prețul rămâne preliminar, iar oferta finală se face după măsurare.</p>}
      </section>

      <section className="room__plan" aria-label="Previzualizare plan">
        <div className="plan-card">
          <div className="plan-card__head">
            <span>{estimated ? 'Estimare din poze · neconfirmată' : confirmed ? 'Cote confirmate' : 'Plan'}</span>
            <span className="muted small">
              {(draft.w / 100).toFixed(2).replace('.', ',')} × {(draft.l / 100).toFixed(2).replace('.', ',')} m · h {(draft.h / 100).toFixed(2).replace('.', ',')} m
            </span>
          </div>
          <RoomPlan g={geometry} estimated={estimated} furniture={furniture} />
        </div>
      </section>
    </main>
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(Math.round(value)));
  useEffect(() => setText(String(Math.round(value))), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input-unit">
        <input
          type="number"
          inputMode="numeric"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== '' && Number.isFinite(n) && n > 0) onChange(n);
          }}
        />
        <em>cm</em>
      </span>
    </label>
  );
}
