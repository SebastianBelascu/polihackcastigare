import { useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { Furniture, RoomGeometry, Vec2 } from '../../contract/snapshot';
import { bounds, cornerAngles, openingSpan, toWorld, walls } from '../../lib/room';
import { dims } from '../../lib/model';

export interface PlanEditing {
  /** Planul nou în timpul tragerii unui colț. */
  onOutline: (outline: Vec2[]) => void;
  onInsert: (wall: number) => void;
  onRemove: (corner: number) => void;
  selectedWall: number | null;
  onSelectWall: (wall: number | null) => void;
  invalid: boolean;
}

/** Un loc ales: peretele, de unde începe piesa și (opțional) cât e de lată. */
export interface PlanSpot {
  wall: number;
  offset: number;
  /** lățimea piesei, ca să se vadă cât ocupă pe perete */
  width: number | null;
}

/** Alegerea locurilor pe plan: clic pe un perete, în punctul de unde începe piesa; se pot alege
 *  mai mulți pereți. Clic pe numărul unui perete îl adaugă sau îl scoate. */
export interface PlanPick {
  spots: PlanSpot[];
  /** peretele ales ultimul, al cărui loc se reglează în formular */
  active: number | null;
  /** clic pe perete: îl adaugă sau îi mută începutul */
  onPick: (wall: number, offset: number) => void;
  /** clic pe numărul peretelui: îl adaugă (de la colț) sau îl scoate */
  onToggle: (wall: number) => void;
}

const SNAP = 10;
const ALIGN = 80; // mm: colțul se aliniază cu vecinii (pereți drepți) dacă e atât de aproape
const r10 = (v: number) => Math.round(v / SNAP) * SNAP;

/** Planul camerei văzut de sus, cu cotele pe exteriorul pereților. Cu `edit`, colțurile se trag,
 *  „+” de pe pereți adaugă un colț, dublu clic pe un colț îl scoate, Shift fixează unghiul la 15°. */
export function RoomPlan({ g, furniture = [], estimated = false, edit, pick }: { g: RoomGeometry; furniture?: Furniture[]; estimated?: boolean; edit?: PlanEditing; pick?: PlanPick }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ index: number; vb: string } | null>(null);
  const b = bounds(g.outline_mm);
  const pad = 620;
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) + pad * 2;
  const vb = drag?.vb ?? `${b.minX - pad} ${b.minZ - pad} ${b.maxX - b.minX + pad * 2} ${b.maxZ - b.minZ + pad * 2}`;
  const ws = walls(g.outline_mm);
  const pts = g.outline_mm.map((v) => v.join(',')).join(' ');
  const angles = edit ? cornerAngles(g.outline_mm) : [];
  const handle = span * 0.014;

  const toPlan = (e: ReactMouseEvent): Vec2 => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(el.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };

  const move = (e: ReactMouseEvent) => {
    if (!drag || !edit) return;
    const n = g.outline_mm.length;
    const prev = g.outline_mm[(drag.index - 1 + n) % n];
    const next = g.outline_mm[(drag.index + 1) % n];
    let [x, z] = toPlan(e);
    if (e.shiftKey) {
      // unghiul peretelui dinspre colțul anterior, la multipli de 15°
      const len = Math.hypot(x - prev[0], z - prev[1]);
      const ang = Math.round(Math.atan2(z - prev[1], x - prev[0]) / (Math.PI / 12)) * (Math.PI / 12);
      x = prev[0] + Math.cos(ang) * len;
      z = prev[1] + Math.sin(ang) * len;
    } else {
      for (const nb of [prev, next]) {
        if (Math.abs(x - nb[0]) < ALIGN) x = nb[0];
        if (Math.abs(z - nb[1]) < ALIGN) z = nb[1];
      }
    }
    edit.onOutline(g.outline_mm.map((p, i) => (i === drag.index ? ([r10(x), r10(z)] as Vec2) : p)));
  };

  return (
    <svg
      ref={svg}
      className={`plan ${estimated ? 'is-estimated' : ''} ${edit ? 'is-editable' : ''} ${edit?.invalid ? 'is-invalid' : ''} ${pick ? 'is-picking' : ''}`}
      viewBox={vb}
      role="img"
      aria-label="Planul camerei, văzut de sus"
      onPointerMove={move}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}
    >
      <polygon points={pts} className="plan__floor" onClick={() => edit?.onSelectWall(null)} />
      {furniture.map((f) => {
        const d = dims(f);
        const corners = ([[0, 0], [d.width, 0], [d.width, d.depth], [0, d.depth]] as Vec2[]).map((p) => toWorld(p, f.position_mm, f.rotation_rad[1]));
        const c = corners.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
        return (
          <g key={f.id}>
            <polygon points={corners.map((p) => p.join(',')).join(' ')} className="plan__furniture" />
            <text x={c[0]} y={c[1]} className="plan__label" dy="40">
              {f.label}
            </text>
          </g>
        );
      })}
      <polygon points={pts} className="plan__walls" />
      {g.openings.map((o) => {
        const w = ws[o.wall_index % ws.length];
        if (!w) return null;
        const [p1, p2] = openingSpan(w, o);
        if (o.type === 'window')
          return (
            <g key={o.id} className="plan__window">
              <line x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]} />
            </g>
          );
        const leaf = [p1[0] + w.normal[0] * o.width_mm, p1[1] + w.normal[1] * o.width_mm];
        const cross = w.dir[0] * w.normal[1] - w.dir[1] * w.normal[0];
        return (
          <g key={o.id} className="plan__door">
            <line x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]} className="plan__gap" />
            <line x1={p1[0]} y1={p1[1]} x2={leaf[0]} y2={leaf[1]} />
            <path d={`M ${leaf[0]} ${leaf[1]} A ${o.width_mm} ${o.width_mm} 0 0 ${cross > 0 ? 0 : 1} ${p2[0]} ${p2[1]}`} className="plan__swing" />
          </g>
        );
      })}
      {ws.map((w) => {
        const out = [-w.normal[0], -w.normal[1]];
        const off = 280;
        const a = [w.a[0] + out[0] * off, w.a[1] + out[1] * off];
        const z = [w.b[0] + out[0] * off, w.b[1] + out[1] * off];
        const mid = [(a[0] + z[0]) / 2 + out[0] * 10, (a[1] + z[1]) / 2 + out[1] * 10];
        // textul cotei urmează peretele, dar nu stă niciodată cu capul în jos
        let deg = (Math.atan2(w.dir[1], w.dir[0]) * 180) / Math.PI;
        if (deg > 90) deg -= 180;
        if (deg < -90) deg += 180;
        const selected = edit?.selectedWall === w.index;
        return (
          <g key={w.index} className={`dim ${selected ? 'is-selected' : ''}`} onClick={() => edit?.onSelectWall(selected ? null : w.index)}>
            <line x1={a[0]} y1={a[1]} x2={z[0]} y2={z[1]} />
            <line x1={a[0] - w.normal[0] * 60} y1={a[1] - w.normal[1] * 60} x2={a[0] + w.normal[0] * 60} y2={a[1] + w.normal[1] * 60} />
            <line x1={z[0] - w.normal[0] * 60} y1={z[1] - w.normal[1] * 60} x2={z[0] + w.normal[0] * 60} y2={z[1] + w.normal[1] * 60} />
            <g transform={`translate(${mid[0]} ${mid[1]}) rotate(${deg})`}>
              <rect x={-300} y={-80} width={600} height={160} rx={80} className="dim__bg" />
              <text dy="45" className="dim__text">
                {Math.round(w.length / 10)} cm
              </text>
            </g>
          </g>
        );
      })}
      {pick && (
        <g className="plan__pick">
          {ws.map((w) => {
            const mid: Vec2 = [(w.a[0] + w.b[0]) / 2 + w.normal[0] * handle * 3.2, (w.a[1] + w.b[1]) / 2 + w.normal[1] * handle * 3.2];
            const chosen = pick.spots.some((s) => s.wall === w.index);
            return (
              <g key={`pick${w.index}`}>
                <line
                  x1={w.a[0]}
                  y1={w.a[1]}
                  x2={w.b[0]}
                  y2={w.b[1]}
                  className={`plan__pickhit ${chosen ? 'is-selected' : ''}`}
                  style={{ strokeWidth: handle * 2.4 }}
                  onClick={(e) => {
                    const [x, z] = toPlan(e);
                    const t = (x - w.a[0]) * w.dir[0] + (z - w.a[1]) * w.dir[1];
                    pick.onPick(w.index, Math.round(Math.max(0, Math.min(w.length, t)) / SNAP) * SNAP);
                  }}
                >
                  <title>{`Peretele ${w.index + 1}: ${Math.round(w.length / 10)} cm. Clic unde vrei să înceapă piesa.`}</title>
                </line>
                <g transform={`translate(${mid[0]} ${mid[1]})`} className={`plan__wallno ${chosen ? 'is-selected' : ''}`} onClick={() => pick.onToggle(w.index)}>
                  <title>{chosen ? `Scoate peretele ${w.index + 1}` : `Alege și peretele ${w.index + 1}`}</title>
                  <circle r={handle * 1.5} />
                  <text dy={handle * 0.55}>{w.index + 1}</text>
                </g>
              </g>
            );
          })}
          {pick.spots.map((spot) => {
            const w = ws[spot.wall];
            if (!w) return null;
            const o = Math.min(spot.offset, w.length);
            const span = Math.max(0, Math.min(spot.width ?? 0, w.length - o));
            const at = (t: number, d: number): Vec2 => [w.a[0] + w.dir[0] * t + w.normal[0] * d, w.a[1] + w.dir[1] * t + w.normal[1] * d];
            const p = at(o, 0);
            return (
              <g key={`spot${spot.wall}`} className={`plan__picked ${pick.active === spot.wall ? 'is-active' : ''}`}>
                {span > 0 && <polygon points={[at(o, 0), at(o + span, 0), at(o + span, 450), at(o, 450)].map((q) => q.join(',')).join(' ')} />}
                <circle cx={p[0]} cy={p[1]} r={handle * 1.1} />
              </g>
            );
          })}
        </g>
      )}
      {edit && (
        <g className="plan__edit">
          {ws.map((w) => (
            <line
              key={`hit${w.index}`}
              x1={w.a[0]}
              y1={w.a[1]}
              x2={w.b[0]}
              y2={w.b[1]}
              className={`plan__wallhit ${edit.selectedWall === w.index ? 'is-selected' : ''}`}
              onClick={() => edit.onSelectWall(edit.selectedWall === w.index ? null : w.index)}
            >
              <title>{`Peretele ${w.index + 1}: ${Math.round(w.length / 10)} cm`}</title>
            </line>
          ))}
          {ws.map((w) => {
            const m: Vec2 = [(w.a[0] + w.b[0]) / 2 + w.normal[0] * handle * 2.2, (w.a[1] + w.b[1]) / 2 + w.normal[1] * handle * 2.2];
            return (
              <g key={`add${w.index}`} className="plan__add" transform={`translate(${m[0]} ${m[1]})`} onClick={() => edit.onInsert(w.index)}>
                <title>Adaugă un colț pe acest perete</title>
                <circle r={handle * 0.9} />
                <path d={`M ${-handle * 0.45} 0 H ${handle * 0.45} M 0 ${-handle * 0.45} V ${handle * 0.45}`} />
              </g>
            );
          })}
          {g.outline_mm.map((p, i) => {
            const n = g.outline_mm.length;
            const wa = ws[(i - 1 + n) % n];
            const wb = ws[i];
            const inward: Vec2 = [wa.normal[0] + wb.normal[0], wa.normal[1] + wb.normal[1]];
            const il = Math.hypot(inward[0], inward[1]) || 1;
            const lp: Vec2 = [p[0] + (inward[0] / il) * handle * 4, p[1] + (inward[1] / il) * handle * 4];
            return (
              <g key={`c${i}`}>
                <text x={lp[0]} y={lp[1]} dy={handle * 0.6} className={`plan__angle ${angles[i] === 90 ? 'is-right' : ''}`}>
                  {angles[i]}°
                </text>
                <circle
                  cx={p[0]}
                  cy={p[1]}
                  r={handle}
                  className={`plan__corner ${drag?.index === i ? 'is-dragging' : ''}`}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    (e.target as Element).setPointerCapture?.(e.pointerId);
                    setDrag({ index: i, vb });
                  }}
                  onDoubleClick={() => edit.onRemove(i)}
                >
                  <title>{n > 3 ? 'Trage colțul · dublu clic îl scoate · Shift: unghiuri de 15°' : 'Trage colțul · Shift: unghiuri de 15°'}</title>
                </circle>
              </g>
            );
          })}
        </g>
      )}
    </svg>
  );
}
