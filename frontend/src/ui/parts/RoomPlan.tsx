import type { Furniture, RoomGeometry } from '../../contract/snapshot';
import { bounds, footprint, openingSpan, walls } from '../../lib/room';
import { dims } from '../../lib/model';

/** Planul camerei văzut de sus, cu cotele pe exteriorul pereților. */
export function RoomPlan({ g, furniture = [], estimated = false }: { g: RoomGeometry; furniture?: Furniture[]; estimated?: boolean }) {
  const b = bounds(g.outline_mm);
  const pad = 620;
  const vb = `${b.minX - pad} ${b.minZ - pad} ${b.maxX - b.minX + pad * 2} ${b.maxZ - b.minZ + pad * 2}`;
  const ws = walls(g.outline_mm);
  const pts = g.outline_mm.map((v) => v.join(',')).join(' ');

  return (
    <svg className={`plan ${estimated ? 'is-estimated' : ''}`} viewBox={vb} role="img" aria-label="Planul camerei, văzut de sus">
      <polygon points={pts} className="plan__floor" />
      {furniture.map((f) => {
        const d = dims(f);
        const fp = footprint(d.width, d.depth, f.position_mm, f.rotation_rad[1]);
        return (
          <g key={f.id}>
            <rect x={fp.minX} y={fp.minZ} width={fp.maxX - fp.minX} height={fp.maxZ - fp.minZ} className="plan__furniture" />
            <text x={(fp.minX + fp.maxX) / 2} y={(fp.minZ + fp.maxZ) / 2} className="plan__label" dy="40">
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
        const vertical = Math.abs(w.dir[1]) > Math.abs(w.dir[0]);
        return (
          <g key={w.index} className="dim">
            <line x1={a[0]} y1={a[1]} x2={z[0]} y2={z[1]} />
            <line x1={a[0] - w.normal[0] * 60} y1={a[1] - w.normal[1] * 60} x2={a[0] + w.normal[0] * 60} y2={a[1] + w.normal[1] * 60} />
            <line x1={z[0] - w.normal[0] * 60} y1={z[1] - w.normal[1] * 60} x2={z[0] + w.normal[0] * 60} y2={z[1] + w.normal[1] * 60} />
            <g transform={`translate(${mid[0]} ${mid[1]}) rotate(${vertical ? -90 : 0})`}>
              <rect x={-300} y={-80} width={600} height={160} rx={80} className="dim__bg" />
              <text dy="45" className="dim__text">
                {Math.round(w.length / 10)} cm
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
