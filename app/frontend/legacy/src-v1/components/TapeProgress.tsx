import { useApp, type Step } from '../store';

const STEPS: { id: Step; label: string }[] = [
  { id: 'camera', label: 'Camera' },
  { id: 'mobilier', label: 'Mobilierul' },
  { id: 'oferta', label: 'Oferta' },
  { id: 'comanda', label: 'Comanda' },
];

/** Progresul pașilor, desenat ca o ruletă trasă din carcasă. */
export function TapeProgress() {
  const step = useApp((s) => s.step);
  const room = useApp((s) => s.room);
  const modules = useApp((s) => s.modules);
  const hasOrder = useApp((s) => !!s.activeOrderId);
  const set = useApp((s) => s.set);
  const idx = STEPS.findIndex((s) => s.id === step);
  const reachable = (i: number) =>
    i === 0 || (i === 1 && !!room?.confirmed) || (i === 2 && modules.length > 0 && !!room?.confirmed) || (i === 3 && hasOrder);

  return (
    <nav className="tape-progress" aria-label="Pașii comenzii" style={{ ['--p' as string]: (idx + 1) / STEPS.length }}>
      <div className="tape-progress__track" aria-hidden>
        <div className="tape-progress__blade" />
        <div className="tape-progress__case" />
      </div>
      <ol className="tape-progress__steps">
        {STEPS.map((s, i) => (
          <li key={s.id}>
            <button
              type="button"
              className={`tape-step ${i < idx ? 'is-done' : ''} ${i === idx ? 'is-now' : ''}`}
              aria-current={i === idx ? 'step' : undefined}
              disabled={!reachable(i)}
              onClick={() => set({ step: s.id })}
            >
              <span className="tape-step__n">{i + 1}</span>
              {s.label}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
