// Cititor DXF (ASCII) pentru previzualizare: linii, polilinii cu arce (bulge), cercuri, arce și
// texte, cu straturile și culorile lor. Coordonatele ies cu y în jos, gata de pus în SVG.

export interface DxfShape {
  layer: string;
  color: string;
  /** drumul SVG (y întors) */
  d?: string;
  text?: { x: number; y: number; h: number; value: string; rotation: number };
}

export interface DxfDrawing {
  shapes: DxfShape[];
  bounds: { x: number; y: number; w: number; h: number };
  layers: string[];
  units: string;
}

// culorile AutoCAD de bază; 7 = „negru pe fundal alb”
const ACI: Record<number, string> = {
  1: '#C0392B', 2: '#B7950B', 3: '#1E8449', 4: '#148F9B', 5: '#2E5EAA', 6: '#8E44AD', 7: '#1F1F1E', 8: '#8A8985', 9: '#B5B4B0',
};
const UNITS: Record<number, string> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };

type Group = [number, string];

function groups(text: string): Group[] {
  const lines = text.split(/\r?\n/);
  const out: Group[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  return out;
}

const n = (v: string | undefined) => (v == null ? 0 : Number(v));
const f = (v: number) => Number(v.toFixed(3));

/** Arcul dintre două puncte cu „bulge” (tangenta sfertului de unghi), ca segment SVG. */
function bulgeArc(x1: number, y1: number, x2: number, y2: number, b: number) {
  const theta = 4 * Math.atan(Math.abs(b));
  const chord = Math.hypot(x2 - x1, y2 - y1);
  const r = chord / (2 * Math.sin(theta / 2));
  // în DXF y e în sus și bulge > 0 = sens trigonometric; cu y întors devine sens orar (sweep 1)
  return `A ${f(r)} ${f(r)} 0 ${theta > Math.PI ? 1 : 0} ${b > 0 ? 1 : 0} ${f(x2)} ${f(-y2)}`;
}

export function readDxf(text: string): DxfDrawing {
  const g = groups(text);
  const layerColor = new Map<string, number>();
  let units = 'mm';
  let section = '';
  const shapes: DxfShape[] = [];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const see = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };

  // entitățile: de la un cod 0 la următorul
  let i = 0;
  const take = () => {
    const start = i;
    i++;
    while (i < g.length && g[i][0] !== 0) i++;
    return g.slice(start, i);
  };
  while (i < g.length) {
    const [code, value] = g[i];
    if (code === 0 && value === 'SECTION') {
      section = g[i + 1]?.[1] ?? '';
      i += 2;
      continue;
    }
    if (code === 9 && value === '$INSUNITS') {
      units = UNITS[n(g[i + 1]?.[1])] ?? units;
      i += 2;
      continue;
    }
    if (code !== 0) {
      i++;
      continue;
    }
    const e = take();
    const type = e[0][1];
    const get = (c: number) => e.find(([k]) => k === c)?.[1];
    if (section === 'TABLES' && type === 'LAYER') {
      const name = get(2);
      if (name) layerColor.set(name, Math.abs(n(get(62))) || 7);
      continue;
    }
    // blocurile s-ar desena doar prin INSERT, pe care desenele noastre nu îl folosesc
    if (section !== 'ENTITIES') continue;
    const layer = get(8) ?? '0';
    const aci = get(62) != null ? n(get(62)) : 256;
    const color = ACI[aci === 256 ? (layerColor.get(layer) ?? 7) : aci] ?? '#23413A';

    if (type === 'LINE') {
      const [x1, y1, x2, y2] = [n(get(10)), n(get(20)), n(get(11)), n(get(21))];
      see(x1, y1);
      see(x2, y2);
      shapes.push({ layer, color, d: `M ${f(x1)} ${f(-y1)} L ${f(x2)} ${f(-y2)}` });
    } else if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
      const pts: [number, number, number][] = [];
      if (type === 'LWPOLYLINE') {
        for (const [k, v] of e) {
          if (k === 10) pts.push([Number(v), 0, 0]);
          else if (k === 20 && pts.length) pts[pts.length - 1][1] = Number(v);
          else if (k === 42 && pts.length) pts[pts.length - 1][2] = Number(v);
        }
      } else {
        // POLYLINE vechi: vârfurile vin ca entități VERTEX până la SEQEND
        while (i < g.length && g[i][1] !== 'SEQEND') {
          const vtx = take();
          if (vtx[0][1] !== 'VERTEX') continue;
          const at = (c: number) => n(vtx.find(([k]) => k === c)?.[1]);
          pts.push([at(10), at(20), at(42)]);
        }
      }
      if (!pts.length) continue;
      const closed = (n(get(70)) & 1) === 1;
      let d = `M ${f(pts[0][0])} ${f(-pts[0][1])}`;
      const segs = closed ? pts.length : pts.length - 1;
      for (let k = 0; k < segs; k++) {
        const [x1, y1, b] = pts[k];
        const [x2, y2] = pts[(k + 1) % pts.length];
        d += b ? ` ${bulgeArc(x1, y1, x2, y2, b)}` : ` L ${f(x2)} ${f(-y2)}`;
      }
      if (closed) d += ' Z';
      pts.forEach(([x, y]) => see(x, y));
      shapes.push({ layer, color, d });
    } else if (type === 'CIRCLE') {
      const [cx, cy, r] = [n(get(10)), n(get(20)), n(get(40))];
      see(cx - r, cy - r);
      see(cx + r, cy + r);
      shapes.push({ layer, color, d: `M ${f(cx - r)} ${f(-cy)} a ${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0 a ${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0` });
    } else if (type === 'ARC') {
      const [cx, cy, r] = [n(get(10)), n(get(20)), n(get(40))];
      const a0 = (n(get(50)) * Math.PI) / 180;
      let a1 = (n(get(51)) * Math.PI) / 180;
      if (a1 <= a0) a1 += 2 * Math.PI;
      const [x1, y1, x2, y2] = [cx + r * Math.cos(a0), cy + r * Math.sin(a0), cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
      see(cx - r, cy - r);
      see(cx + r, cy + r);
      shapes.push({ layer, color, d: `M ${f(x1)} ${f(-y1)} A ${f(r)} ${f(r)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 0 ${f(x2)} ${f(-y2)}` });
    } else if (type === 'TEXT' || type === 'MTEXT') {
      const raw = e.filter(([k]) => k === 1 || k === 3).map(([, v]) => v).join('');
      const value = type === 'MTEXT' ? raw.replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '') : raw;
      const [x, y, h] = [n(get(10)), n(get(20)), n(get(40)) || 10];
      see(x, y);
      see(x + h * value.length * 0.6, y + h);
      shapes.push({ layer, color, text: { x: f(x), y: f(-y), h, value, rotation: -n(get(50)) } });
    }
  }
  if (x0 > x1) [x0, y0, x1, y1] = [0, 0, 100, 100];
  return {
    shapes,
    bounds: { x: x0, y: -y1, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) },
    layers: [...new Set(shapes.map((s) => s.layer))],
    units,
  };
}
