// Pasul 1: camera. Cotele se introduc manual, pe plan sau în câmpuri.
// Planul e doar previzualizare; backendul acceptă sau respinge geometria la confirmare.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomGeometry, RoomOpening, Vec2 } from '../../contract/snapshot';
import { useApp } from '../../state/store';
import { api, ApiError, capabilities } from '../../api';
import { confirmRoom, goto, refresh } from '../../state/actions';
import { ROOM_PRESETS, bounds, insertCorner, openingProblem, outlineProblem, presetOutline, rectOutline, removeCorner, resizeOutline, setWallLength, walls, type RoomPreset } from '../../lib/room';
import { RoomPlan } from '../parts/RoomPlan';

/** Planul în lucru: poligonul în mm (colțuri care se trag), înălțimea în cm, ușile și ferestrele. */
interface Draft {
  outline: Vec2[];
  h: number; // cm
  openings: RoomOpening[];
}

function fromGeometry(g: RoomGeometry | null | undefined): Draft {
  if (!g) return { outline: rectOutline(3600, 4200), h: 260, openings: [] };
  return { outline: g.outline_mm, h: g.height_mm / 10, openings: g.openings };
}

function toGeometry(d: Draft): RoomGeometry {
  const n = d.outline.length;
  return { outline_mm: d.outline, height_mm: Math.round(d.h * 10), openings: d.openings.map((o) => ({ ...o, wall_index: o.wall_index % n })) };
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
  const [wall, setWall] = useState<number | null>(null);
  const geometry = useMemo(() => toGeometry(draft), [draft]);
  const ws = useMemo(() => walls(geometry.outline_mm), [geometry]);
  const problem = useMemo(() => outlineProblem(geometry.outline_mm) ?? openingProblem(geometry.outline_mm, geometry.openings, geometry.height_mm), [geometry]);
  const box = bounds(draft.outline);
  const W = (box.maxX - box.minX) / 10;
  const L = (box.maxZ - box.minZ) / 10;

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

  // poza planului: agentul de viziune citește camera, noi doar umplem editorul (clientul confirmă)
  const [reading, setReading] = useState(false);
  const [planNote, setPlanNote] = useState<{ ok: boolean; text: string } | null>(null);
  const readPlan = async (file: File | undefined) => {
    if (!file || !api.roomFromPlan) return;
    setReading(true);
    setPlanNote(null);
    try {
      const { notes, ...g } = await api.roomFromPlan(file);
      setWall(null);
      setDraft(fromGeometry(g));
      setPlanNote({ ok: true, text: `${notes ? notes + ' ' : ''}Verifică cotele pe plan și apasă „Confirm cotele”.` });
    } catch (e) {
      setPlanNote({ ok: false, text: e instanceof ApiError ? e.body.message : 'Nu am putut citi planul. Încearcă o poză mai clară.' });
    } finally {
      setReading(false);
    }
  };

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

  const preset = (kind: RoomPreset) => {
    const outline = presetOutline(kind, W * 10, L * 10);
    setWall(null);
    put({ outline, openings: draft.openings.map((o) => ({ ...o, wall_index: o.wall_index % outline.length })) });
  };
  const sel = wall != null && wall < ws.length ? ws[wall] : null;

  const onConfirm = async () => {
    if (problem) return;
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
          <p className="muted">Pornim de la cotele camerei, ca mobilierul să se potrivească la milimetru. Alege forma, trage colțurile și scrie cotele.</p>
        </header>

        {api.roomFromPlan && (
          <fieldset className="card">
            <legend>Ai un plan?</legend>
            <p className="small muted">Fă o poză planului (schiță, plan de apartament, captură din PDF). Agentul citește pereții, ușile și ferestrele și completează camera.</p>
            <label className={`btn btn-quiet btn-sm${reading ? ' is-disabled' : ''}`} style={{ cursor: reading ? 'wait' : 'pointer' }}>
              {reading ? 'Citesc planul…' : 'Încarcă poza planului'}
              <input
                type="file"
                accept="image/*"
                hidden
                disabled={reading}
                onChange={(e) => {
                  void readPlan(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            {planNote && <p className={`callout small${planNote.ok ? '' : ' callout--warn'}`}>{planNote.text}</p>}
          </fieldset>
        )}

        <fieldset className="card">
          <legend>Forma și cotele</legend>
          {capabilities.roomShapes && (
            <>
              <div className="kinds" role="group" aria-label="Pornește de la o formă">
                {ROOM_PRESETS.map((p) => (
                  <button key={p.id} type="button" className="kind" onClick={() => preset(p.id)}>
                    {p.label}
                  </button>
                ))}
              </div>
              <p className="small muted">Trage colțurile din plan. „+” de pe un perete adaugă un colț, dublu clic pe un colț îl scoate, Shift ține unghiurile la 15°.</p>
            </>
          )}
          <div className="grid3">
            <Num label="Lățime" value={W} onChange={(w) => put({ outline: resizeOutline(draft.outline, w * 10, L * 10) })} />
            <Num label="Lungime" value={L} onChange={(l) => put({ outline: resizeOutline(draft.outline, W * 10, l * 10) })} />
            <Num label="Înălțime" value={draft.h} onChange={(h) => put({ h })} />
          </div>
          {sel && (
            <div className="grid3 wall-edit">
              <Num label={`Peretele ${sel.index + 1}`} value={sel.length / 10} onChange={(v) => put({ outline: setWallLength(draft.outline, sel.index, v * 10) })} />
              <p className="small muted">Schimbi lungimea mutând colțul de la capătul lui, pe aceeași direcție.</p>
            </div>
          )}
          {problem && <p className="callout callout--warn small">{problem}</p>}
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
          <button type="button" className="btn btn-primary" onClick={() => void onConfirm()} disabled={saving || busy || working || !!problem}>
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
              {(W / 100).toFixed(2).replace('.', ',')} × {(L / 100).toFixed(2).replace('.', ',')} m · h {(draft.h / 100).toFixed(2).replace('.', ',')} m
            </span>
          </div>
          <RoomPlan
            g={geometry}
            estimated={estimated}
            furniture={furniture}
            edit={
              capabilities.roomShapes
                ? {
                    onOutline: (outline) => put({ outline }),
                    onInsert: (i) => {
                      const r = insertCorner(draft.outline, draft.openings, i);
                      put({ outline: r.outline, openings: r.openings });
                    },
                    onRemove: (k) => {
                      const r = removeCorner(draft.outline, draft.openings, k);
                      setWall(null);
                      put({ outline: r.outline, openings: r.openings });
                    },
                    selectedWall: wall,
                    onSelectWall: setWall,
                    invalid: !!problem,
                  }
                : undefined
            }
          />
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
