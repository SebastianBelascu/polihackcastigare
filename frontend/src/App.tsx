import { useEffect } from 'react';
import { useApp } from './state/store';
import { boot, refresh } from './state/actions';
import { usingMock } from './api';
import { ActivityDrawer, Toast, TopBar } from './ui/parts/Chrome';
import { RoomStep } from './ui/steps/RoomStep';
import { DesignStep } from './ui/steps/DesignStep';
import { OfferStep } from './ui/steps/OfferStep';
import { OrderStep } from './ui/steps/OrderStep';
import { Workshop } from './ui/workshop/Workshop';

export default function App() {
  const ready = useApp((s) => s.ready);
  const bootError = useApp((s) => s.bootError);
  const role = useApp((s) => s.role);
  const step = useApp((s) => s.step);

  useEffect(() => {
    void boot();
    if (!usingMock) return;
    // mock-ul anunță schimbările din fundal (reconstrucție, aprobări din atelier)
    let off: (() => void) | undefined;
    void import('./mock/server').then(({ onMockChange }) => {
      off = onMockChange((pid) => {
        if (pid === useApp.getState().projectId) void refresh();
      });
    });
    return () => off?.();
  }, []);

  if (bootError)
    return (
      <div className="boot">
        <h1>Nu pot porni aplicația</h1>
        <p className="muted">{bootError}</p>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
          Încearcă din nou
        </button>
      </div>
    );
  if (!ready)
    return (
      <div className="boot" aria-busy="true">
        <span className="spinner" aria-hidden />
        <p className="muted">Pregătesc atelierul…</p>
      </div>
    );

  return (
    <div className={`app app--${role === 'staff' ? 'staff' : step}`}>
      <TopBar />
      {role === 'staff' ? <Workshop /> : step === 'camera' ? <RoomStep /> : step === 'mobilier' ? <DesignStep /> : step === 'oferta' ? <OfferStep /> : <OrderStep />}
      <ActivityDrawer />
      <Toast />
    </div>
  );
}
