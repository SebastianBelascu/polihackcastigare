// Vizualizatorul de documente din atelier: PDF, foi Excel și CSV, desene DXF, imagini, modele 3D
// (GLB), JSON și text, fără să le descarci. Săgețile trec prin tot dosarul; Esc închide.

import { Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import { Canvas } from '@react-three/fiber';
import { Bounds, Gltf, OrbitControls } from '@react-three/drei';
import { closeViewer, stepViewer, useViewer, type ViewDoc } from '../../state/viewer';
import { KIND_LABEL, kindOf, nameFor, parseCsv, sizeLabel, type FileKind } from '../../lib/files';
import { readXlsx, type XCell, type XSheet } from '../../lib/xlsx';
import { readDxf, type DxfDrawing } from '../../lib/dxf';
import { Environment } from '../../three/Viewer';

interface Loaded {
  blob: Blob;
  kind: FileKind;
  url: string;
}

export function DocViewer() {
  const { docs, index } = useViewer();
  const doc = docs[index];
  if (!doc) return null;
  return <Shell key={doc.key} doc={doc} index={index} count={docs.length} />;
}

function Shell({ doc, index, count }: { doc: ViewDoc; index: number; count: number }) {
  const [file, setFile] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let url = '';
    doc
      .load()
      .then(async (raw) => {
        const head = new Uint8Array(await raw.slice(0, 512).arrayBuffer());
        const kind = kindOf(doc.name, raw.type || doc.mime, head);
        // PDF-ul se arată în cititorul browserului doar cu tipul corect
        const blob = kind === 'pdf' && raw.type !== 'application/pdf' ? new Blob([raw], { type: 'application/pdf' }) : raw;
        url = URL.createObjectURL(blob);
        if (alive) setFile({ blob, kind, url });
        else URL.revokeObjectURL(url);
      })
      .catch((e: unknown) => alive && setError(e instanceof Error && e.message ? e.message : 'Documentul nu s-a putut deschide.'));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeViewer();
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (count > 1 && !typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) stepViewer(e.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [count]);

  const fileName = file ? nameFor(doc.name, file.kind, file.blob.type) : doc.name;

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={`Previzualizare: ${doc.name}`}>
      <button type="button" className="viewer__backdrop" aria-label="Închide" onClick={closeViewer} />
      <div className="viewer__panel">
        <header className="viewer__bar">
          <span className="files__ext">{file ? KIND_LABEL[file.kind] : '…'}</span>
          <div className="viewer__title">
            <b title={fileName}>{fileName.replace(/\.[^.]+$/, '')}</b>
            <span className="small muted">{[doc.meta, file && sizeLabel(file.blob.size)].filter(Boolean).join(' · ')}</span>
          </div>
          {count > 1 && (
            <div className="viewer__nav">
              <button type="button" className="btn btn-quiet btn-sm" aria-label="Documentul anterior" onClick={() => stepViewer(-1)}>
                ‹
              </button>
              <span className="small muted">
                {index + 1} / {count}
              </span>
              <button type="button" className="btn btn-quiet btn-sm" aria-label="Documentul următor" onClick={() => stepViewer(1)}>
                ›
              </button>
            </div>
          )}
          <div className="viewer__actions">
            {file && (file.kind === 'pdf' || file.kind === 'image') && (
              <a className="btn btn-quiet btn-sm" href={file.url} target="_blank" rel="noopener noreferrer">
                Tab nou
              </a>
            )}
            {file && (
              <a className="btn btn-primary btn-sm" href={file.url} download={fileName}>
                Descarcă
              </a>
            )}
            <button type="button" className="btn btn-quiet btn-sm viewer__close" aria-label="Închide (Esc)" onClick={closeViewer}>
              ✕
            </button>
          </div>
        </header>
        <div className={`viewer__body viewer__body--${file?.kind ?? 'loading'}`}>
          {error ? <p className="viewer__msg warn">{error}</p> : !file ? <p className="viewer__msg muted">Se deschide…</p> : <Body file={file} name={fileName} />}
        </div>
      </div>
    </div>
  );
}

function Body({ file, name }: { file: Loaded; name: string }) {
  switch (file.kind) {
    case 'pdf':
      return <iframe className="viewer__frame" src={`${file.url}#view=FitH`} title={name} />;
    case 'image':
      return <img className="viewer__image" src={file.url} alt={name} />;
    case 'xlsx':
    case 'csv':
      return <SheetFile file={file} />;
    case 'dxf':
      return <DxfFile file={file} />;
    case 'glb':
      return <ModelView url={file.url} />;
    case 'json':
    case 'text':
      return <TextFile file={file} json={file.kind === 'json'} />;
    default:
      return (
        <p className="viewer__msg muted">
          Fișierul acesta nu are previzualizare. Îl poți descărca și deschide în programul lui.
        </p>
      );
  }
}

// ---------------------------------------------------------------------------- foi de calcul

function useAsync<T>(make: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    let alive = true;
    make()
      .then((value) => alive && setState({ value }))
      .catch((e: unknown) => alive && setState({ error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

/** Un CSV ca foaie: primul rând e capul de tabel. */
function csvSheet(text: string): XSheet {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  const width = Math.max(0, ...rows.map((r) => r.length));
  const numeric = (s: string) => (/^-?\d+([.,]\d+)?$/.test(s.trim()) ? Number(s.replace(',', '.')) : null);
  return {
    name: 'CSV',
    rows: rows.map((r, i) =>
      Array.from({ length: width }, (_, c): XCell => {
        const text = r[c] ?? '';
        return { text, num: i ? numeric(text) : null, style: i ? {} : { bold: true, color: '#FFFFFF', fill: '#23413A', align: 'center', wrap: true } };
      }),
    ),
    heights: [],
    widths: Array.from({ length: width }, (_, c) => Math.min(320, Math.max(60, ...rows.slice(0, 200).map((r) => (r[c] ?? '').length * 7.5 + 18)))),
    header: rows.length ? 0 : null,
    lastData: rows.length - 1,
    frozenRows: 1,
    gridlines: true,
  };
}

function SheetFile({ file }: { file: Loaded }) {
  const { value, error } = useAsync(async () => (file.kind === 'csv' ? [csvSheet(await file.blob.text())] : readXlsx(await file.blob.arrayBuffer())), [file]);
  const [tab, setTab] = useState(0);
  if (error) return <p className="viewer__msg warn">Foaia nu s-a putut citi: {error}</p>;
  if (!value) return <p className="viewer__msg muted">Citesc foaia…</p>;
  if (!value.length) return <p className="viewer__msg muted">Foaia e goală.</p>;
  const sheet = value[Math.min(tab, value.length - 1)];
  return (
    <div className="sheet-view">
      <SheetTable key={tab} sheet={sheet} />
      {value.length > 1 && (
        <nav className="sheet-tabs" aria-label="Foi">
          {value.map((s, i) => (
            <button key={s.name} type="button" className={i === tab ? 'is-on' : ''} onClick={() => setTab(i)}>
              {s.name}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

function cellStyle(c: XCell, height: number | null): CSSProperties {
  const s = c.style;
  return {
    fontWeight: s.bold ? 600 : undefined,
    fontStyle: s.italic ? 'italic' : undefined,
    fontSize: s.size ? `${Math.round((s.size * 4) / 3)}px` : undefined,
    color: s.color && s.color !== '#000000' ? s.color : undefined,
    background: s.fill,
    textAlign: s.align ?? (c.num != null ? 'right' : 'left'),
    whiteSpace: s.wrap ? 'pre-wrap' : 'nowrap',
    borderTop: s.top,
    borderBottom: s.bottom,
    height: height ?? undefined,
  };
}

function SheetTable({ sheet }: { sheet: XSheet }) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const { header, lastData } = sheet;
  const hasTable = header != null && lastData != null && lastData > header;

  const rows = useMemo(() => {
    const all = sheet.rows.map((cells, r) => ({ cells, r }));
    if (!hasTable) return all;
    let data = all.slice(header + 1, lastData + 1);
    const q = query.trim().toLowerCase();
    if (q) data = data.filter(({ cells }) => cells.some((c) => c.text.toLowerCase().includes(q)));
    if (sort)
      data = [...data].sort((a, b) => {
        const x = a.cells[sort.col];
        const y = b.cells[sort.col];
        const d = x.num != null && y.num != null ? x.num - y.num : x.text.localeCompare(y.text, 'ro', { numeric: true });
        return d * sort.dir;
      });
    return [...all.slice(0, header + 1), ...data, ...all.slice(lastData + 1)];
  }, [sheet, hasTable, header, lastData, query, sort]);

  const shown = hasTable ? rows.length - (sheet.rows.length - (lastData - header)) : 0;
  const total = hasTable ? lastData - header : 0;

  return (
    <>
      {hasTable && (
        <div className="sheet-tools">
          <label className="field search">
            <span className="sr-only">Caută în tabel</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Caută în tabel…" />
          </label>
          <span className="small muted">
            {shown === total ? `${total} rânduri` : `${shown} din ${total} rânduri`}
            {sort ? ' · sortat după ' + sheet.rows[header][sort.col].text : ' · apasă pe un cap de coloană ca să sortezi'}
          </span>
        </div>
      )}
      <div className={`sheet${sheet.gridlines ? ' sheet--grid' : ''}`}>
        <table style={{ width: sheet.widths.reduce((a, b) => a + b, 0) }}>
          <colgroup>
            {sheet.widths.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <tbody>
            {rows.map(({ cells, r }) => {
              const isHead = hasTable && r === header;
              return (
                <tr key={r} className={isHead ? 'sheet__head' : undefined}>
                  {cells.map((c, ci) =>
                    c.hidden ? null : (
                      <td
                        key={ci}
                        colSpan={c.span?.[0]}
                        rowSpan={c.span?.[1]}
                        style={cellStyle(c, sheet.heights[r] ?? null)}
                        title={!c.style.wrap && c.text.length > 24 ? c.text : undefined}
                        onClick={isHead ? () => setSort((s) => (s?.col === ci ? (s.dir === 1 ? { col: ci, dir: -1 } : null) : { col: ci, dir: 1 })) : undefined}
                        aria-sort={isHead && sort?.col === ci ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                      >
                        {c.text}
                        {isHead && sort?.col === ci && <span aria-hidden> {sort.dir === 1 ? '▲' : '▼'}</span>}
                      </td>
                    ),
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------- DXF

function DxfFile({ file }: { file: Loaded }) {
  const { value, error } = useAsync(async () => readDxf(await file.blob.text()), [file]);
  if (error) return <p className="viewer__msg warn">Desenul nu s-a putut citi: {error}</p>;
  if (!value) return <p className="viewer__msg muted">Citesc desenul…</p>;
  if (!value.shapes.length) return <p className="viewer__msg muted">Desenul nu are elemente de afișat.</p>;
  return <DxfView drawing={value} />;
}

function DxfView({ drawing }: { drawing: DxfDrawing }) {
  const svg = useRef<SVGSVGElement>(null);
  const fit = useMemo(() => {
    const { x, y, w, h } = drawing.bounds;
    const pad = Math.max(w, h) * 0.04;
    return { x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad };
  }, [drawing]);
  const [vb, setVb] = useState(fit);
  const [labels, setLabels] = useState(true);
  const drag = useRef<{ x: number; y: number; vb: typeof vb } | null>(null);

  const zoom = (factor: number, cx?: number, cy?: number) =>
    setVb((v) => {
      const px = cx ?? v.x + v.w / 2;
      const py = cy ?? v.y + v.h / 2;
      return { x: px - (px - v.x) * factor, y: py - (py - v.y) * factor, w: v.w * factor, h: v.h * factor };
    });

  // rotița mărește în jurul cursorului (ascultător activ, ca pagina să nu se deruleze)
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const m = el.getScreenCTM();
      if (!m) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, p.x, p.y);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const down = (e: RPointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vb };
  };
  const move = (e: RPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    const m = svg.current?.getScreenCTM();
    if (!d || !m) return;
    setVb({ ...d.vb, x: d.vb.x - (e.clientX - d.x) / m.a, y: d.vb.y - (e.clientY - d.y) / m.d });
  };

  const { w, h } = drawing.bounds;
  const size = (v: number) => Math.round(v).toLocaleString('ro-RO');
  return (
    <div className="dxf">
      <div className="dxf__tools">
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => zoom(1 / 1.4)} aria-label="Mărește">
          +
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => zoom(1.4)} aria-label="Micșorează">
          −
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setVb(fit)}>
          Încadrează
        </button>
        <label className="check small">
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Etichete
        </label>
        <span className="small muted">
          {size(w)} × {size(h)} {drawing.units} · {drawing.shapes.length} elemente · rotița mărește, tragi ca să muți
        </span>
      </div>
      <svg
        ref={svg}
        className="dxf__canvas"
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => setVb(fit)}
      >
        {drawing.shapes.map((s, i) =>
          s.d ? (
            <path key={i} d={s.d} stroke={s.color} fill={s.d.endsWith('Z') ? s.color : 'none'} fillOpacity={0.05} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
          ) : s.text && labels ? (
            <text key={i} x={s.text.x} y={s.text.y} fontSize={s.text.h} fill={s.color} transform={s.text.rotation ? `rotate(${s.text.rotation} ${s.text.x} ${s.text.y})` : undefined}>
              {s.text.value}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------- 3D, text

function ModelView({ url }: { url: string }) {
  return (
    <div className="viewer__model">
      <Canvas dpr={[1, 2]} camera={{ fov: 36, position: [3, 2.2, 3.4], near: 0.01, far: 200 }}>
        <color attach="background" args={['#F6F6F4']} />
        <Environment />
        <ambientLight intensity={0.5} />
        <directionalLight position={[4, 7, 5]} intensity={1.3} />
        <Suspense fallback={null}>
          <Bounds fit clip observe margin={1.25}>
            <Gltf src={url} />
          </Bounds>
        </Suspense>
        <OrbitControls makeDefault enableDamping />
      </Canvas>
      <span className="viewer__hint small muted">Tragi ca să rotești, rotița mărește.</span>
    </div>
  );
}

const TEXT_LIMIT = 400_000;

function TextFile({ file, json }: { file: Loaded; json: boolean }) {
  const { value } = useAsync(async () => {
    const raw = (await file.blob.text()).replace(/^﻿/, '');
    if (!json) return raw;
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }, [file, json]);
  if (value == null) return <p className="viewer__msg muted">Se deschide…</p>;
  return (
    <pre className="viewer__text">
      {value.slice(0, TEXT_LIMIT)}
      {value.length > TEXT_LIMIT && '\n\n… (fișierul continuă; descarcă-l ca să-l vezi tot)'}
    </pre>
  );
}
