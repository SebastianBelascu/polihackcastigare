// Uneltele unui corp din scenă: bara care apare la hover (sau când e selectat) deasupra lui,
// cu mută (trage de mâner), rotește, detalii și șterge. Ștergerea cere o a doua apăsare; oricum e
// o versiune nouă, deci Ctrl+Z o anulează.

import { useEffect, useState, type PointerEvent as RPointerEvent } from 'react';
import type { Furniture } from '../../contract/snapshot';
import { api, capabilities } from '../../api';
import { removeFurniture, rotateFurniture, select } from '../../state/actions';

/** Un buton care se „armează” la prima apăsare și acționează la a doua (în 3 secunde). */
function useArmed(ms = 3000) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), ms);
    return () => window.clearTimeout(t);
  }, [armed, ms]);
  return [armed, setArmed] as const;
}

export function PieceTools({
  f,
  label,
  onMoveStart,
  onEnter,
  onLeave,
}: {
  f: Furniture;
  /** dimensiunile corpului sau ale piesei selectate, sub bară */
  label: string | null;
  onMoveStart: (e: RPointerEvent<HTMLButtonElement>) => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const [armed, setArmed] = useArmed();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  const name = f.label ?? 'corpul';

  return (
    <div className="piece-tools">
      <div
        className="piece-tools__bar glass"
        role="toolbar"
        aria-label={`Unelte pentru ${name}`}
        onPointerEnter={onEnter}
        onPointerLeave={() => {
          setArmed(false);
          onLeave();
        }}
        // clicurile pe bară nu ajung la scenă (nu deselectează, nu rotesc camera)
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {capabilities.move && (
          <button type="button" className="tool tool--move" title="Trage ca să muți" aria-label={`Mută ${name}`} disabled={busy} onPointerDown={onMoveStart}>
            <MoveIcon />
          </button>
        )}
        {capabilities.rotate && (
          <button type="button" className="tool" title="Rotește 90°" aria-label={`Rotește ${name} cu 90°`} disabled={busy} onClick={() => void run(() => rotateFurniture(f, 90))}>
            <RotateIcon />
          </button>
        )}
        <button type="button" className="tool" title="Dimensiuni și finisaje" aria-label={`Detalii ${name}`} onClick={() => select(f.id)}>
          <SlidersIcon />
        </button>
        {api.removeFurniture && (
          <>
            <span className="piece-tools__sep" aria-hidden />
            {armed ? (
              <button type="button" className="tool tool--armed" disabled={busy} onClick={() => void run(() => removeFurniture(f.id))} autoFocus>
                <TrashIcon /> {busy ? 'Șterg…' : 'Șterge'}
              </button>
            ) : (
              <button type="button" className="tool tool--danger" title="Scoate din proiect" aria-label={`Șterge ${name}`} disabled={busy} onClick={() => setArmed(true)}>
                <TrashIcon />
              </button>
            )}
          </>
        )}
      </div>
      {label && <div className="dim-tag">{label}</div>}
    </div>
  );
}

/** Varianta din inspector: același „apasă de două ori”, ca buton întreg. */
export function RemoveButton({ f, busy }: { f: Furniture; busy: boolean }) {
  const [armed, setArmed] = useArmed();
  return (
    <div className="remove-row">
      <button
        type="button"
        className={`btn btn-sm ${armed ? 'btn-danger' : 'btn-quiet btn-danger-quiet'}`}
        disabled={busy}
        onClick={() => (armed ? void removeFurniture(f.id) : setArmed(true))}
      >
        <TrashIcon /> {armed ? `Sigur? Scoate ${f.label ?? 'corpul'}` : 'Scoate din proiect'}
      </button>
      <span className="muted small">{armed ? 'Apasă încă o dată ca să confirmi.' : 'Poți anula cu Ctrl+Z.'}</span>
    </div>
  );
}

const icon = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

function MoveIcon() {
  return (
    <svg {...icon}>
      <path d="M8 1.5v13M1.5 8h13M8 1.5 6.2 3.3M8 1.5l1.8 1.8M8 14.5l-1.8-1.8M8 14.5l1.8-1.8M1.5 8l1.8-1.8M1.5 8l1.8 1.8M14.5 8l-1.8-1.8M14.5 8l-1.8 1.8" />
    </svg>
  );
}

function RotateIcon() {
  return (
    <svg {...icon}>
      <path d="M13.2 6.5A5.5 5.5 0 1 0 13.5 9" />
      <path d="M13.6 2.6v4h-4" />
    </svg>
  );
}

function SlidersIcon() {
  return (
    <svg {...icon}>
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
      <circle cx="10" cy="4.5" r="1.5" />
      <circle cx="6" cy="11.5" r="1.5" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg {...icon}>
      <path d="M2.5 4h11M6.5 4V2.6h3V4M4 4l.7 9.3c.05.65.6 1.2 1.25 1.2h4.1c.65 0 1.2-.55 1.25-1.2L12 4M6.6 7v4.6M9.4 7v4.6" />
    </svg>
  );
}
