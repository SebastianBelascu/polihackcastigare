import { useEffect } from 'react';
import { useApp } from '../store';
import { Scene3D } from '../components/Scene3D';
import { Chat } from '../components/Chat';
import { quote, lei } from '../lib/pricing';
import { problemsFor, autoPlace } from '../lib/geometry';
import { materialById, templateById } from '../lib/catalog';
import type { Rotation } from '../types';

export function DesignStep() {
  const room = useApp((s) => s.room)!;
  const modules = useApp((s) => s.modules);
  const options = useApp((s) => s.options);
  const deliveryDays = useApp((s) => s.deliveryDays);
  const selectedId = useApp((s) => s.selectedId);
  const view = useApp((s) => s.view);
  const notice = useApp((s) => s.notice);
  const set = useApp((s) => s.set);
  const updateModule = useApp((s) => s.updateModule);
  const removeModule = useApp((s) => s.removeModule);

  const selected = modules.find((m) => m.id === selectedId);
  const q = quote(modules, options);
  const invalid = modules.filter((m) => problemsFor(m, room, modules).length > 0);
  const overBudget = options.budget > 0 && q.total > options.budget;

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => set({ notice: null }), 4000);
    return () => clearTimeout(t);
  }, [notice, set]);

  const rotate = () => {
    if (!selected) return;
    const rot = ((selected.rot + 90) % 360) as Rotation;
    const next = { ...selected, rot };
    if (problemsFor(next, room, modules).length) {
      const placed = autoPlace(next, room, modules.filter((m) => m.id !== selected.id));
      if (placed) updateModule(selected.id, { x: placed.x, z: placed.z, rot: placed.rot });
      else set({ notice: 'Rotit nu mai încape în cameră.' });
    } else updateModule(selected.id, { rot });
  };

  const tpl = selected && templateById(selected.templateId);

  return (
    <div className="step step--design">
      <div className="stage">
        <div className="stage__toolbar">
          <div className="segmented segmented--small" role="radiogroup" aria-label="Vedere">
            <button type="button" role="radio" aria-checked={view === 'plan'} className={view === 'plan' ? 'is-on' : ''} onClick={() => set({ view: 'plan' })}>Plan</button>
            <button type="button" role="radio" aria-checked={view === '3d'} className={view === '3d' ? 'is-on' : ''} onClick={() => set({ view: '3d' })}>3D</button>
          </div>
          <span className="stage__hint">{modules.length ? 'Trage corpurile cu mouse-ul. Se lipesc singure de pereți.' : 'Spune-i agentului ce mobilă vrei.'}</span>
        </div>
        <div className="stage__canvas">
          <Scene3D />
          {notice && <div className="toast" role="status">{notice}</div>}
        </div>

        {selected && tpl && (
          <div className="inspector" aria-label={`Setări ${selected.name}`}>
            <strong>{selected.name}</strong>
            <label className="slider">
              <span>Lățime <b>{selected.w / 10} cm</b></span>
              <input type="range" min={tpl.minW} max={tpl.maxW} step={50} value={selected.w}
                onChange={(e) => {
                  const w = Number(e.target.value);
                  const next = { ...selected, w };
                  if (problemsFor(next, room, modules).length === 0) updateModule(selected.id, { w });
                }} />
            </label>
            <div className="inspector__actions">
              <button type="button" className="btn" onClick={rotate}>Rotește 90°</button>
              <button type="button" className="btn btn--ghost" onClick={() => removeModule(selected.id)}>Șterge</button>
            </div>
          </div>
        )}
      </div>

      <aside className="side">
        <div className={`ticket ${overBudget ? 'is-over' : ''}`}>
          <div className="ticket__row">
            <span>Estimare</span>
            <strong className="num">{modules.length ? lei(q.total) : '—'}</strong>
          </div>
          <div className="ticket__row ticket__row--small">
            <span>{materialById(options.material).name}</span>
            <span className="num">{deliveryDays ? `livrare în ~${deliveryDays} zile` : modules.length ? 'termen în calcul' : ''}</span>
          </div>
          {overBudget && <div className="ticket__warn">Cu {lei(q.total - options.budget)} peste bugetul de {lei(options.budget)}</div>}
        </div>

        <Chat
          thread="client"
          agent="design"
          placeholder="ex. un dulap mare și un birou lângă fereastră"
          suggestions={modules.length ? ['Fă dulapul mai lat', 'Nu-mi place, altă variantă', 'Vreau verde salvie', 'Adaugă o comodă'] : ['Un dulap mare și un birou', 'Pat dublu, două noptiere și un dulap', 'O bibliotecă și o comodă']}
        />

        <div className="side__footer">
          <button
            type="button"
            className="btn btn--primary btn--lg"
            disabled={!modules.length || invalid.length > 0}
            title={invalid.length ? 'Rezolvă corpurile marcate cu roșu' : undefined}
            onClick={() => set({ step: 'oferta' })}
          >
            Vezi oferta
          </button>
        </div>
      </aside>
    </div>
  );
}
