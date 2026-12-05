import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../state/store';
import { select, sendMessage } from '../../state/actions';
import { usingMock } from '../../api';
import { partLabel } from '../../lib/model';
import { A2UISurfaceView } from './A2UIRenderer';

const STEP_LABEL: Record<string, string> = {
  authorize_request: 'Verific accesul',
  interpret_intent: 'Înțeleg cererea',
  route_intent: 'Aleg pașii',
  design: 'Proiectez',
  validate_design: 'Verific dacă se poate face',
  commit_version: 'Salvez versiunea nouă',
  publish_design: 'Actualizez scena',
  generate_bom: 'Calculez piesele',
  material_candidates: 'Caut materiale compatibile',
  simulate_nesting: 'Așez piesele pe plăci',
  request_pricing_assessment: 'Agentul de ofertare estimează manopera',
  validate_assessment: 'Verific estimarea',
  calculate_prices: 'Calculez prețul',
  request_execution_assessment: 'Agentul tehnic analizează comanda',
  generate_documents: 'Generez documentele',
  technical_review: 'Trimit la verificarea tehnică',
  // nodurile LangGraph din backendul real
  authorize: 'Verific accesul',
  approve: 'Pregătesc propunerea',
  apply: 'Salvez versiunea nouă',
  prepare: 'Calculez piesele și plăcile',
  pricing: 'Agentul de ofertare estimează manopera',
  price: 'Calculez prețul',
  documentation: 'Agentul tehnic generează documentele',
};

// Pe backendul real: dulap, pat, noptieră, comodă, birou, bibliotecă și comodă TV (fără bară de haine sau colțare).
const SUGGEST = usingMock
  ? {
      empty: ['Vreau un dulap cu bară de haine și sertare', 'Un dulap până în tavan, alb', 'Ce materiale aveți?'],
      design: ['Fă-l mai lat cu 20 cm', 'Vreau ușile din nuc', 'Mai adaugă o poliță', 'Mai ieftin'],
      selected: ['Fă asta din nuc', 'Scoate polița asta', 'Fă ușa selectată cu 100 mm mai lată'],
    }
  : {
      empty: ['Adaugă mobilier', 'Un pat de 160 × 200 din stejar natur', 'Un dulap alb de 100 cm, cu 2 uși', 'Ce materiale aveți?'],
      design: ['Adaugă mobilier', 'Pune o noptieră lângă pat', 'Vreau corpul din stejar închis', 'Calculează prețul'],
      selected: ['Fă asta din stejar închis', 'Mai adaugă o poliță', 'Fă-l mai lat cu 10 cm'],
    };

export function AgentPanel({ className = '' }: { className?: string }) {
  const messages = useApp((s) => s.messages);
  const busy = useApp((s) => s.busy);
  const runStep = useApp((s) => s.runStep);
  const selection = useApp((s) => s.selection);
  const snapshot = useApp((s) => s.snapshot);
  const quota = snapshot?.ai_usage.status;
  const [draft, setDraft] = useState('');
  const thread = useRef<HTMLDivElement>(null);

  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: 'smooth' });
  }, [messages, runStep]);

  const suggestions = selection.length ? SUGGEST.selected : snapshot?.furniture.length ? SUGGEST.design : SUGGEST.empty;
  const blocked = quota === 'quota_exhausted';

  const send = (text: string) => {
    if (!text.trim() || busy || blocked) return;
    setDraft('');
    void sendMessage(text);
  };

  return (
    <aside className={`agent glass ${className}`} aria-label="Asistentul de design">
      <header className="agent__head">
        <i className={`dot ${busy ? 'is-busy' : ''}`} aria-hidden />
        <span>Asistentul</span>
        {busy && <span className="agent__status" aria-live="polite">{STEP_LABEL[runStep ?? ''] ?? 'Lucrez'}…</span>}
      </header>

      <div className="thread" ref={thread} aria-live="polite">
        {messages.length === 0 && <p className="thread__empty">Scrie ce vrei, cu cuvintele tale. Poți apăsa și pe o piesă din scenă ca să lucrăm doar pe ea.</p>}
        {messages.map((m) =>
          m.surfaceId ? (
            <A2UISurfaceView key={m.id} surfaceId={m.surfaceId} />
          ) : m.role === 'user' ? (
            <div key={m.id} className="msg msg--me">
              {m.chips && (
                <span className="msg__chips">
                  {m.chips.map((c) => (
                    <span key={c} className="chip chip--ref">
                      {c}
                    </span>
                  ))}
                </span>
              )}
              {m.text}
            </div>
          ) : (
            <div key={m.id} className={`msg msg--bot ${m.error ? 'is-error' : ''}`}>
              {m.text}
              {m.pending && <span className="caret" aria-hidden />}
            </div>
          ),
        )}
      </div>

      {!busy && !blocked && (
        <div className="chips" aria-label="Sugestii">
          {suggestions.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => send(s)}>
              {s}
            </button>
          ))}
        </div>
      )}

      {selection.length > 0 && (
        <div className="selection" aria-label="Piese selectate trimise cu mesajul">
          {selection.map((id) => (
            <span key={id} className="chip chip--ref">
              {partLabel(snapshot, id)}
              <button type="button" aria-label="Scoate din selecție" onClick={() => select(id, true)}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={blocked ? 'Limita de AI atinsă: poți edita manual' : selection.length ? 'Ce schimb la piesa selectată?' : 'Spune ce vrei să schimbi'}
          aria-label="Mesaj către asistent"
          disabled={blocked}
        />
        <button className="send" type="submit" aria-label="Trimite" disabled={busy || blocked || !draft.trim()}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </form>
    </aside>
  );
}
