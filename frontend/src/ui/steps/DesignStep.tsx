// Pasul 2: mobilierul. Scena ocupă tot ecranul; asistentul, inspectorul și prețul plutesc peste ea.

import { useEffect } from 'react';
import { useApp } from '../../state/store';
import { runAgent } from '../../state/actions';
import { Viewer } from '../../three/Viewer';
import { AgentPanel } from '../parts/AgentPanel';
import { Inspector } from '../parts/Inspector';
import { PriceBar, VersionControls, ViewControls } from '../parts/Chrome';

// StrictMode rulează efectele de două ori în dev; pornim sesiunea o singură dată per proiect
const started = new Set<string>();

export function DesignStep() {
  const talking = useApp((s) => s.messages.length > 0);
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
      {!hasFurniture && talking && (
        <div className="stage__hint glass" role="note">
          <b>Scena e goală</b>
          <span className="small muted">Spune-i asistentului ce mobilier vrei{roomConfirmed ? '.' : '; cotele camerei le poți confirma și mai târziu.'}</span>
        </div>
      )}
      {selection && <Inspector />}
      <AgentPanel />
      <PriceBar />
    </main>
  );
}
