import { useApp } from './store';
import { TapeProgress } from './components/TapeProgress';
import { ActivityLog } from './components/ActivityLog';
import { RoomStep } from './steps/RoomStep';
import { DesignStep } from './steps/DesignStep';
import { OfferStep } from './steps/OfferStep';
import { OrderStep } from './steps/OrderStep';
import { Workshop } from './steps/Workshop';

export default function App() {
  const role = useApp((s) => s.role);
  const step = useApp((s) => s.step);
  const set = useApp((s) => s.set);

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="/" aria-label="cotă, mobilă pe măsură">
          <span className="brand__mark" aria-hidden>
            <svg viewBox="0 0 28 28"><rect x="2" y="6" width="18" height="16" rx="3" /><rect x="18" y="12" width="9" height="4" /></svg>
          </span>
          cotă
        </a>
        {role === 'client' ? <TapeProgress /> : <p className="topbar__title">Atelierul lui Gheorghe</p>}
        <div className="segmented segmented--small role-switch" role="radiogroup" aria-label="Rol">
          <button type="button" role="radio" aria-checked={role === 'client'} className={role === 'client' ? 'is-on' : ''} onClick={() => set({ role: 'client' })}>Client</button>
          <button type="button" role="radio" aria-checked={role === 'atelier'} className={role === 'atelier' ? 'is-on' : ''} onClick={() => set({ role: 'atelier' })}>Atelier</button>
        </div>
      </header>

      <main className="main">
        {role === 'atelier' ? (
          <Workshop />
        ) : step === 'camera' ? (
          <RoomStep />
        ) : step === 'mobilier' ? (
          <DesignStep />
        ) : step === 'oferta' ? (
          <OfferStep />
        ) : (
          <OrderStep />
        )}
      </main>

      <ActivityLog />
    </div>
  );
}
