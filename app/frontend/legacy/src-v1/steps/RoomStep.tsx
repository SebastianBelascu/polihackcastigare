import { useRef, useState } from 'react';
import { useApp } from '../store';
import { runAgent } from '../agents/runtime';
import { Chat } from '../components/Chat';
import { RoomPlan } from '../components/RoomPlan';
import { area } from '../lib/geometry';

type Source = 'template' | 'plan';

export function RoomStep() {
  const photos = useApp((s) => s.photos);
  const planImage = useApp((s) => s.planImage);
  const room = useApp((s) => s.room);
  const busy = useApp((s) => s.busy.client);
  const set = useApp((s) => s.set);
  const [source, setSource] = useState<Source>('template');
  const [template, setTemplate] = useState<'rect' | 'L'>('rect');
  const [planRoom, setPlanRoom] = useState<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const planInput = useRef<HTMLInputElement>(null);

  const addPhotos = (files: FileList | null) => {
    if (!files) return;
    const next = [...files].filter((f) => f.type.startsWith('image/')).map((f) => ({ id: crypto.randomUUID(), url: URL.createObjectURL(f), name: f.name }));
    set({ photos: [...photos, ...next].slice(0, 8) });
  };

  const analyze = () =>
    runAgent('vision', {
      context: { photos: photos.length, template, planRoom: source === 'plan' ? planRoom : undefined },
    });

  const canAnalyze = source === 'template' || (planImage && planRoom);

  return (
    <div className="step step--room">
      <div className="room-input">
        <header className="step__head">
          <h1>Camera ta</h1>
          <p>Fă câteva poze din colțuri, ca să se vadă pereții, ușa și fereastra. Agentul estimează forma camerei, tu confirmi cotele.</p>
        </header>

        <section className="block" aria-labelledby="photos-h">
          <h2 id="photos-h">Fotografii</h2>
          <div
            className="dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); addPhotos(e.dataTransfer.files); }}
          >
            {photos.length === 0 ? (
              <button type="button" className="dropzone__empty" onClick={() => photoInput.current?.click()}>
                <strong>Adaugă poze cu camera</strong>
                <span>Trage imaginile aici sau alege din telefon. Merge și fără poze, pornind de la un șablon.</span>
              </button>
            ) : (
              <div className="thumbs">
                {photos.map((p) => (
                  <figure key={p.id} className="thumb">
                    <img src={p.url} alt={p.name} />
                    <button type="button" aria-label={`Scoate ${p.name}`} onClick={() => set({ photos: photos.filter((x) => x.id !== p.id) })}>×</button>
                  </figure>
                ))}
                <button type="button" className="thumb thumb--add" onClick={() => photoInput.current?.click()}>Mai adaugă</button>
              </div>
            )}
            <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => addPhotos(e.target.files)} />
          </div>
        </section>

        <section className="block" aria-labelledby="shape-h">
          <h2 id="shape-h">Ai planul locuinței?</h2>
          <div className="segmented" role="radiogroup" aria-label="Sursa formei camerei">
            <button type="button" role="radio" aria-checked={source === 'template'} className={source === 'template' ? 'is-on' : ''} onClick={() => setSource('template')}>Nu, aleg forma</button>
            <button type="button" role="radio" aria-checked={source === 'plan'} className={source === 'plan' ? 'is-on' : ''} onClick={() => setSource('plan')}>Da, încarc planul</button>
          </div>

          {source === 'template' ? (
            <div className="shapes">
              {(['rect', 'L'] as const).map((t) => (
                <button key={t} type="button" className={`shape ${template === t ? 'is-on' : ''}`} onClick={() => setTemplate(t)} aria-pressed={template === t}>
                  <svg viewBox="0 0 60 48" aria-hidden>
                    {t === 'rect' ? <rect x="6" y="6" width="48" height="36" /> : <polygon points="6,6 54,6 54,26 34,26 34,42 6,42" />}
                  </svg>
                  <span>{t === 'rect' ? 'Dreptunghiulară' : 'În formă de L'}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="plan-upload">
              {!planImage ? (
                <button type="button" className="dropzone__empty" onClick={() => planInput.current?.click()}>
                  <strong>Încarcă planul</strong>
                  <span>Poză sau PDF exportat ca imagine, de la dezvoltator ori din actele casei.</span>
                </button>
              ) : (
                <>
                  <img src={planImage} alt="Planul încărcat" className="plan-upload__img" />
                  <p className="hint">Agentul a găsit 3 încăperi. Pe care o mobilăm?</p>
                  <div className="chips">
                    {[['dormitor', 'Dormitor, 4,2 × 3,6 m'], ['living', 'Living în L, 5,6 × 4,8 m'], ['birou', 'Birou, 3,0 × 2,8 m']].map(([id, label]) => (
                      <button key={id} type="button" className={`chip ${planRoom === id ? 'is-on' : ''}`} onClick={() => setPlanRoom(id)}>{label}</button>
                    ))}
                  </div>
                </>
              )}
              <input ref={planInput} type="file" accept="image/*" hidden onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) set({ planImage: URL.createObjectURL(f) });
              }} />
            </div>
          )}
        </section>

        <div className="step__actions">
          <button type="button" className="btn btn--primary btn--lg" disabled={busy || !canAnalyze} onClick={analyze}>
            {room ? 'Analizează din nou' : photos.length ? 'Analizează pozele' : 'Pornește de la șablon'}
          </button>
        </div>
      </div>

      <div className="room-result">
        {room ? (
          <div className="room-preview">
            <RoomPlan room={room} />
            <dl className="facts">
              <div><dt>Suprafață</dt><dd>{(area(room.vertices) / 1e6).toFixed(1)} m²</dd></div>
              <div><dt>Înălțime</dt><dd>{room.height / 10} cm</dd></div>
              <div><dt>Cote</dt><dd>{room.confirmed ? 'confirmate' : 'de confirmat'}</dd></div>
            </dl>
            {room.confirmed && (
              <button type="button" className="btn btn--primary btn--lg" onClick={() => set({ step: 'mobilier' })}>Alege mobilierul</button>
            )}
          </div>
        ) : (
          <div className="room-preview room-preview--empty">
            <p>Planul camerei apare aici după analiză.</p>
          </div>
        )}
        <Chat thread="client" empty="Agentul de cameră îți răspunde aici." />
      </div>
    </div>
  );
}
