// Locurile alese pe plan (PlacePicker): unul sau mai mulți pereți, fiecare cu distanța de la primul
// lui colț și lățimea dorită, transformate în mesajul pentru agent (wall_index + offset_mm, exact
// ce primește propose_furniture; o piesă pe fiecare perete ales).

export interface PlaceSpot {
  wall_index: number;
  offset_mm: number;
  width_mm: number | null;
}

export interface PlaceData {
  request: string;
  spots: PlaceSpot[];
}

const num = (v: unknown) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Math.round(Number(v)));

export function placeData(d: Record<string, unknown>): PlaceData {
  const list = Array.isArray(d.spots) ? (d.spots as Record<string, unknown>[]) : [];
  const spots = list
    .map((s) => ({ wall_index: num(s.wall_index), offset_mm: num(s.offset_mm) ?? 0, width_mm: num(s.width_mm) }))
    .filter((s): s is PlaceSpot => s.wall_index != null);
  // formă veche: un singur perete direct în date
  const legacy = num(d.wall_index);
  if (!spots.length && legacy != null) spots.push({ wall_index: legacy, offset_mm: num(d.offset_mm) ?? 0, width_mm: num(d.width_mm) });
  return { request: String(d.request ?? '').trim(), spots };
}

const cm = (mm: number) => `${Math.round(mm / 10)} cm`;

const where = (s: PlaceSpot) => `peretele ${s.wall_index + 1}, de la ${cm(s.offset_mm)} față de colțul lui${s.width_mm ? `, lat de ${cm(s.width_mm)}` : ''}`;

/** Ce vede clientul în chat după ce alege locurile. */
export function placeSummary(p: PlaceData): string {
  if (!p.spots.length) return p.request;
  const at = p.spots.length === 1 ? `pe ${where(p.spots[0])}` : `pe pereții ${p.spots.map((s) => s.wall_index + 1).join(' și ')} (${p.spots.map(where).join('; ')})`;
  return p.request ? `${p.request} (${at})` : `Pune-o ${at}`;
}

/** Mesajul pentru agent: cererea plus locurile exacte, ca să nu mai întrebe unde. */
export function placeMessage(p: PlaceData): string {
  if (!p.spots.length) return p.request;
  const request = p.request || 'Pune piesa discutată';
  const spot = (s: PlaceSpot) =>
    `peretele ${s.wall_index + 1} (wall_index ${s.wall_index}), începând la offset_mm ${s.offset_mm} de la primul colț al peretelui${s.width_mm ? `, lățime dorită aproximativ ${s.width_mm} mm` : ''}`;
  if (p.spots.length === 1)
    return `${request}. Locul ales de mine pe plan: ${spot(p.spots[0])}. Folosește exact wall_index și offset_mm în propose_furniture și fă direct propunerea, fără alte întrebări.`;
  // piesele care s-ar lovi în colț le mută backendul pe peretele lor, până la primul loc liber
  return `${request}. Am ales pe plan ${p.spots.length} pereți și vreau câte o piesă pe fiecare, în aceeași propunere (add_to_candidate_id): ${p.spots.map(spot).join('; ')}. Folosește exact aceste wall_index și offset_mm în propose_furniture. Fă direct propunerea, fără alte întrebări.`;
}
