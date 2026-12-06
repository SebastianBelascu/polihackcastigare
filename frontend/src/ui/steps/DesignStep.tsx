// Pasul 2: mobilierul. Scena ocupă tot ecranul; asistentul, inspectorul și prețul plutesc peste ea.

import { useEffect } from 'react';
import { useApp } from '../../state/store';
import { runAgent, sendMessage } from '../../state/actions';
import { Viewer } from '../../three/Viewer';
import { AgentPanel } from '../parts/AgentPanel';
import { Inspector } from '../parts/Inspector';
import { PriceBar, VersionControls, ViewControls } from '../parts/Chrome';

const STARTS: { title: string; text: string; prompt: string | null; icon: string }[] = [
  { title: 'Dulap de haine', text: 'Bară, polițe și sertare', prompt: 'Vreau un dulap cu bară de haine și sertare', icon: 'M3 2.5h18v19H3zM12 2.5v19M9.5 10v3M14.5 10v3' },
  { title: 'Dulap până în tavan', text: 'Folosește toată înălțimea', prompt: 'Un dulap până în tavan, alb', icon: 'M2 2h20M4 4.5h16v17H4zM4 9h16M10 13v3M14 13v3' },
  { title: 'Bucătărie', text: 'Dreaptă, în L sau în U', prompt: 'Vreau o bucătărie în L pe doi pereți', icon: 'M2.5 10.5h19M3.5 10.5v11h17v-11M12 10.5v11M8 14.5h1.5M14.5 14.5H16M5 3h6v4.5H5z' },
  { title: 'Descriu eu', text: 'Spune-i asistentului cu vorbele tale', prompt: null, icon: 'M3.5 4.5h17v11h-9l-5 4v-4h-3zM8 9h8M8 12h5' },
];

/** Scena goală: patru porniri, ca să nu începi de la o pagină albă. */
function StartCards({ busy, roomConfirmed }: { busy: boolean; roomConfirmed: boolean }) {
  return (
    <div className="starts glass" role="group" aria-label="Cu ce începem?">
      <header>
        <b>Cu ce începem?</b>
        <span className="small muted">Alege un punct de plecare; ajustezi totul după, prin chat sau direct în scenă.{roomConfirmed ? '' : ' Cotele camerei le poți confirma și mai târziu.'}</span>
      </header>
      <div className="starts__grid">
        {STARTS.map((s) => (
          <button
            key={s.title}
            type="button"
            className="start"
            disabled={busy}
            onClick={() => (s.prompt ? void sendMessage(s.prompt) : document.querySelector<HTMLInputElement>('.composer input')?.focus())}
          >
            <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden>
              <path d={s.icon} stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
            <b>{s.title}</b>
            <span>{s.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// StrictMode rulează efectele de două ori în dev; pornim sesiunea o singură dată per proiect
const started = new Set<string>();

export function DesignStep() {
  const talking = useApp((s) => s.messages.length > 0);
  const busy = useApp((s) => s.busy);
  const hasFurniture = useApp((s) => !!s.snapshot?.furniture.length);
  const roomConfirmed = useApp((s) => s.snapshot?.room.measurements_status === 'confirmed');
  const selection = useApp((s) => s.selection.length > 0);

  useEffect(() => {
    const s = useApp.getState();
    if (!s.projectId || s.messages.length || started.has(s.projectId)) return;
    started.add(s.projectId);
    void runAgent({ trigger: 'session_start' });
  }, []);

  return (
    <main className="stage">
      <div className="stage__canvas">
        <Viewer />
      </div>
      <div className="stage__tools">
        <ViewControls />
        <VersionControls />
      </div>
      {!hasFurniture && talking && <StartCards busy={busy} roomConfirmed={roomConfirmed} />}
      {selection && <Inspector />}
      <AgentPanel />
      <PriceBar />
    </main>
  );
}
