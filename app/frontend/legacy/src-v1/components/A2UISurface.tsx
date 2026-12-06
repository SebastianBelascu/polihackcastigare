import { useApp } from '../store';
import { submitSurface } from '../agents/runtime';
import type { A2UIComponent } from '../agents/protocol';

/**
 * Randează un formular A2UI cu componentele aplicației.
 * Agentul descrie doar structura și datele; aspectul și validarea rămân în frontend.
 */
export function A2UISurfaceView({ surfaceId, context }: { surfaceId: string; context?: () => Record<string, unknown> }) {
  const sf = useApp((s) => s.surfaces[surfaceId]);
  const setData = useApp((s) => s.setSurfaceData);
  const busy = useApp((s) => (sf ? s.busy[sf.agent === 'docs' || sf.agent === 'supplier' ? 'atelier' : 'client'] : false));
  if (!sf) return null;

  if (sf.closed) {
    return <div className="surface surface--closed">{sf.title}: trimis</div>;
  }

  const material = String(sf.data.material ?? '');

  return (
    <form
      className="surface"
      onSubmit={(e) => {
        e.preventDefault();
        const primary = sf.actions.find((a) => a.primary) ?? sf.actions[0];
        submitSurface(surfaceId, primary.name, context?.());
      }}
    >
      <div className="surface__head">
        <span className="surface__title">{sf.title}</span>
        <span className="tag tag--a2ui" title="Formular generat de agent (A2UI)">A2UI</span>
      </div>
      {sf.components.map((c: A2UIComponent) => {
        switch (c.kind) {
          case 'text':
            return <p key={c.id} className={`surface__text ${c.tone === 'warn' ? 'is-warn' : ''}`}>{c.text}</p>;
          case 'number':
            return (
              <label key={c.id} className="field">
                <span className="field__label">
                  {c.label}
                  {c.estimated && <em className="estimated">estimat</em>}
                </span>
                <span className="field__input">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={c.min}
                    max={c.max}
                    step={c.step}
                    value={sf.data[c.path] ?? ''}
                    onChange={(e) => setData(surfaceId, c.path, e.target.value === '' ? '' : Number(e.target.value))}
                  />
                  {c.unit && <span className="unit">{c.unit}</span>}
                </span>
              </label>
            );
          case 'textarea':
            return (
              <label key={c.id} className="field field--block">
                <span className="field__label">{c.label}</span>
                <textarea rows={c.rows ?? 4} value={String(sf.data[c.path] ?? '')} onChange={(e) => setData(surfaceId, c.path, e.target.value)} />
              </label>
            );
          case 'choice': {
            // culorile se filtrează după materialul ales (hint = id-ul materialului)
            const opts = c.path === 'color' && material ? c.options.filter((o) => o.hint === material) : c.options;
            const swatches = opts.some((o) => o.swatch);
            return (
              <fieldset key={c.id} className={`choice ${swatches ? 'choice--swatches' : ''}`}>
                <legend className="field__label">{c.label}</legend>
                <div className="choice__options">
                  {opts.map((o) => (
                    <label key={o.value} className={`chip ${sf.data[c.path] === o.value ? 'is-on' : ''}`}>
                      <input
                        type="radio"
                        name={`${surfaceId}-${c.path}`}
                        value={o.value}
                        checked={sf.data[c.path] === o.value}
                        onChange={() => {
                          setData(surfaceId, c.path, o.value);
                          if (c.path === 'material') {
                            const first = sf.components.find((x) => x.kind === 'choice' && x.path === 'color');
                            const col = first && first.kind === 'choice' ? first.options.find((x) => x.hint === o.value) : undefined;
                            if (col) setData(surfaceId, 'color', col.value);
                          }
                        }}
                      />
                      {o.swatch && <span className="swatch" style={{ background: o.swatch }} />}
                      <span>{o.label}</span>
                      {o.hint && !o.swatch && <small>{o.hint}</small>}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          }
        }
      })}
      <div className="surface__actions">
        {sf.actions.map((a) =>
          a.primary ? (
            <button key={a.name} type="submit" className="btn btn--primary" disabled={busy}>{a.label}</button>
          ) : (
            <button key={a.name} type="button" className="btn" disabled={busy} onClick={() => submitSurface(surfaceId, a.name, context?.())}>{a.label}</button>
          ),
        )}
      </div>
    </form>
  );
}
