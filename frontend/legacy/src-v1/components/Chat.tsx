import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useApp } from '../store';
import type { AgentName, Thread } from '../types';
import { runAgent } from '../agents/runtime';
import { A2UISurfaceView } from './A2UISurface';

export const AGENT_LABEL: Record<AgentName, string> = {
  vision: 'Agent cameră',
  design: 'Agent design',
  supply: 'Agent stocuri',
  offer: 'Agent ofertare',
  docs: 'Agent documentație',
  supplier: 'Agent furnizori',
};

interface Props {
  thread: Thread;
  agent?: AgentName; // cui îi trimite mesajele inputul; fără agent, chatul e doar de citit
  placeholder?: string;
  suggestions?: string[];
  empty?: string;
  surfaceContext?: () => Record<string, unknown>;
}

export function Chat({ thread, agent, placeholder, suggestions = [], empty, surfaceContext }: Props) {
  const messages = useApp(useShallow((s) => s.messages.filter((m) => m.thread === thread)));
  const busy = useApp((s) => s.busy[thread]);
  const addUserMessage = useApp((s) => s.addUserMessage);
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, messages.at(-1)?.text]);

  const send = (value: string) => {
    const v = value.trim();
    if (!v || !agent || busy) return;
    addUserMessage(thread, v);
    setText('');
    runAgent(agent, { message: v });
  };

  return (
    <section className="chat" aria-label="Conversația cu agenții">
      <div className="chat__list" ref={listRef} aria-live="polite">
        {messages.length === 0 && empty && <p className="chat__empty">{empty}</p>}
        {messages.map((m) =>
          m.surfaceId ? (
            <div key={m.id} className="msg msg--agent msg--surface">
              <span className="msg__who">{m.agent && AGENT_LABEL[m.agent]}</span>
              <A2UISurfaceView surfaceId={m.surfaceId} context={surfaceContext} />
            </div>
          ) : (
            <div key={m.id} className={`msg msg--${m.role}`}>
              {m.role === 'agent' && <span className="msg__who">{m.agent && AGENT_LABEL[m.agent]}</span>}
              <p>{m.text}{m.pending && <span className="caret" aria-hidden />}</p>
            </div>
          ),
        )}
        {busy && !messages.at(-1)?.pending && <div className="chat__thinking">lucrează…</div>}
      </div>
      {agent && (
        <>
          {suggestions.length > 0 && (
            <div className="chat__suggestions">
              {suggestions.map((s) => (
                <button key={s} type="button" className="suggestion" disabled={busy} onClick={() => send(s)}>{s}</button>
              ))}
            </div>
          )}
          <form className="chat__input" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={placeholder}
              aria-label="Mesaj către agent"
            />
            <button className="btn btn--primary" disabled={busy || !text.trim()}>Trimite</button>
          </form>
        </>
      )}
    </section>
  );
}
