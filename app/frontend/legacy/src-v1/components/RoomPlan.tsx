import type { FurnitureModule, Room } from '../types';
import { bounds, footprint, walls } from '../lib/geometry';

interface Props {
  room: Room;
  modules?: FurnitureModule[];
  color?: string;
  className?: string;
}

const TAPE = 170; // grosimea benzii de ruletă, în mm de plan
const GAP = 260;

/** Plan 2D al camerei, cu cotele desenate ca bandă de ruletă pe exteriorul pereților. */
export function RoomPlan({ room, modules = [], color = '#C49A62', className }: Props) {
  const b = bounds(room.vertices);
  const pad = GAP + TAPE + 260;
  const vb = `${b.minX - pad} ${b.minZ - pad} ${b.maxX - b.minX + pad * 2} ${b.maxZ - b.minZ + pad * 2}`;
  const ws = walls(room);
  const pts = room.vertices.map((v) => v.join(',')).join(' ');

  return (
    <svg className={`plan ${className ?? ''}`} viewBox={vb} role="img" aria-label="Planul camerei, vedere de sus">
      <polygon points={pts} className="plan__floor" />

      {modules.map((m) => {
        const f = footprint(m);
        return (
          <g key={m.id}>
            <rect x={f.minX} y={f.minZ} width={f.maxX - f.minX} height={f.maxZ - f.minZ} className="plan__module" style={{ fill: color }} />
            <text x={(f.minX + f.maxX) / 2} y={(f.minZ + f.maxZ) / 2} className="plan__module-label">{m.name.split(' ')[0]}</text>
          </g>
        );
      })}

      <polygon points={pts} className="plan__walls" />

      {room.openings.map((o) => {
        const w = ws[o.wall % ws.length];
        const p1 = [w.a[0] + w.dir[0] * o.offset, w.a[1] + w.dir[1] * o.offset];
        const p2 = [p1[0] + w.dir[0] * o.width, p1[1] + w.dir[1] * o.width];
        if (o.type === 'window') {
          return (
            <g key={o.id} className="plan__window">
              <line x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]} />
              <line x1={p1[0] + w.normal[0] * 60} y1={p1[1] + w.normal[1] * 60} x2={p2[0] + w.normal[0] * 60} y2={p2[1] + w.normal[1] * 60} />
            </g>
          );
        }
        // ușa: golul, foaia deschisă la 90° și arcul de deschidere
        const leaf = [p1[0] + w.normal[0] * o.width, p1[1] + w.normal[1] * o.width];
        const cross = w.dir[0] * w.normal[1] - w.dir[1] * w.normal[0];
        return (
          <g key={o.id} className="plan__door">
            <line x1={p1[0]} y1={p1[1]} x2={p2[0]} y2={p2[1]} className="plan__gap" />
            <line x1={p1[0]} y1={p1[1]} x2={leaf[0]} y2={leaf[1]} />
            <path d={`M ${leaf[0]} ${leaf[1]} A ${o.width} ${o.width} 0 0 ${cross > 0 ? 0 : 1} ${p2[0]} ${p2[1]}`} className="plan__swing" />
          </g>
        );
      })}

      {ws.map((w) => {
        const out = [-w.normal[0], -w.normal[1]];
        const o = (d: number) => [out[0] * d, out[1] * d];
        const [ox, oz] = o(GAP);
        const [tx, tz] = o(GAP + TAPE);
        const ticks = [];
        for (let d = 0; d <= w.length; d += 100) {
          const big = d % 500 === 0;
          const x = w.a[0] + w.dir[0] * d + ox;
          const z = w.a[1] + w.dir[1] * d + oz;
          const len = big ? TAPE * 0.55 : TAPE * 0.3;
          ticks.push(<line key={d} x1={x} y1={z} x2={x + out[0] * len} y2={z + out[1] * len} className={big ? 'tick tick--big' : 'tick'} />);
        }
        const mid = [(w.a[0] + w.b[0]) / 2 + (ox + tx) / 2, (w.a[1] + w.b[1]) / 2 + (oz + tz) / 2];
        const vertical = Math.abs(w.dir[1]) > Math.abs(w.dir[0]);
        const corners = [
          [w.a[0] + ox, w.a[1] + oz], [w.b[0] + ox, w.b[1] + oz], [w.b[0] + tx, w.b[1] + tz], [w.a[0] + tx, w.a[1] + tz],
        ].map((p) => p.join(',')).join(' ');
        return (
          <g key={w.index} className="tape">
            <polygon points={corners} className="tape__band" />
            {ticks}
            <g transform={`translate(${mid[0]} ${mid[1]}) rotate(${vertical ? -90 : 0})`}>
              <rect x={-330} y={-82} width={660} height={164} className="tape__label-bg" />
              <text className="tape__label" dy="52">{Math.round(w.length / 10)} cm</text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
