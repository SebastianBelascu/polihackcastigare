import { useEffect, useRef, useState } from 'react';
import { useApp, type Protocol } from '../store';
import { AGENT_LABEL } from './Chat';
import { usingMock } from '../agents/transport';

const PROTOCOL_NOTE: Record<Protocol, string> = {
  'AG-UI': 'fluxul de evenimente agent → interfață',
  A2UI: 'formulare descrise de agent, randate de aplicație',
  A2A: 'un agent deleagă altui agent',
  MCP: 'agentul apelează un tool',
};

/** Jurnalul de activitate: arată, în timp real, ce protocol folosește fiecare agent. */
export function ActivityLog() {
  const log = useApp((s) => s.log);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const last = log.at(-1);
  const counts = log.reduce<Record<string, number>>((a, e) => ({ ...a, [e.protocol]: (a[e.protocol] ?? 0) + 1 }), {});

  useEffect(() => {
    if (open) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [open, log.length]);

  return (
    <section className={`activity ${open ? 'is-open' : ''}`} aria-label="Activitatea agenților">
      <button type="button" className="activity__bar" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="activity__title">Activitatea agenților</span>
        <span className="activity__counts">
          {(['AG-UI', 'A2UI', 'A2A', 'MCP'] as Protocol[]).map((p) => (
            <span key={p} className={`tag tag--${p.toLowerCase().replace('-', '')}`} title={PROTOCOL_NOTE[p]}>{p} {counts[p] ?? 0}</span>
          ))}
        </span>
        <span className="activity__last">{last ? `${AGENT_LABEL[last.agent]}: ${last.label}` : 'Nicio activitate încă'}</span>
        {usingMock && <span className="activity__mock" title="Setează VITE_AGENT_URL ca să folosești backendul">agenți simulați</span>}
      </button>
      {open && (
        <ol className="activity__list" ref={listRef}>
          {log.map((e) => (
            <li key={e.id}>
              <time>{new Date(e.ts).toLocaleTimeString('ro-RO')}</time>
              <span className={`tag tag--${e.protocol.toLowerCase().replace('-', '')}`}>{e.protocol}</span>
              <span className="activity__agent">{AGENT_LABEL[e.agent]}</span>
              <span className="activity__label">{e.label}</span>
              {e.detail && <span className="activity__detail">{e.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
