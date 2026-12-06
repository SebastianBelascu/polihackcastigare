// Validatorul de fezabilitate SIMULAT (BACKEND.md §7.3). Regulile sunt demo, nu norme reale.

import type { RoomGeometry, Validation, ValidationIssue, Vec2 } from '../../contract/snapshot';
import { RULES } from './catalog';
import { doorWidth, type WardrobeParams } from './wardrobe';
import { boxOf, cm, footprint, keepOutZones, overlaps, pointInPolygon, swingZone } from '../../lib/room';

const err = (code: string, message: string, ids: string[], suggestions?: string[]): ValidationIssue => ({ code, severity: 'error', message, component_ids: ids, suggestions });
const warn = (code: string, message: string, ids: string[], suggestions?: string[]): ValidationIssue => ({ code, severity: 'warning', message, component_ids: ids, suggestions });

const inside = (b: ReturnType<typeof boxOf>, outline: Vec2[]) =>
  ([[b.minX + 1, b.minZ + 1], [b.maxX - 1, b.minZ + 1], [b.maxX - 1, b.maxZ - 1], [b.minX + 1, b.maxZ - 1]] as Vec2[]).every((c) => pointInPolygon(c, outline));

export function validate(geom: RoomGeometry | null, confirmed: boolean, list: WardrobeParams[]): Validation {
  const issues: ValidationIssue[] = [];

  for (const p of list) {
    const L = p.label;
    if (p.width < RULES.width.min)
      issues.push(err('WIDTH_BELOW_MIN', `${L}: are ${cm(p.width)}, iar un corp cu uși are minimum ${cm(RULES.width.min)}.`, [p.id], [`Lățime de cel puțin ${cm(RULES.width.min)}`]));
    if (p.width > RULES.width.max)
      issues.push(err('WIDTH_ABOVE_MAX', `${L}: plăcile au 280 cm, deci un singur corp poate avea maximum ${cm(RULES.width.max)}.`, [p.id], ['Două corpuri alăturate']));
    if (p.height < RULES.height.min || p.height > RULES.height.max)
      issues.push(err('HEIGHT_OUT_OF_RANGE', `${L}: înălțimea trebuie să fie între ${cm(RULES.height.min)} și ${cm(RULES.height.max)}.`, [p.id]));
    if (p.depth < RULES.depth.min || p.depth > RULES.depth.max)
      issues.push(err('DEPTH_OUT_OF_RANGE', `${L}: adâncimea trebuie să fie între ${cm(RULES.depth.min)} și ${cm(RULES.depth.max)}.`, [p.id]));
    if (geom && p.height > geom.height_mm - RULES.ceilingGap)
      issues.push(err('HEIGHT_EXCEEDS_ROOM', `${L}: are ${cm(p.height)}, dar camera are ${cm(geom.height_mm)}. Trebuie ${RULES.ceilingGap / 10} cm liberi ca să se poată ridica la montaj.`, [p.id], [`Înălțime de ${cm(geom.height_mm - RULES.ceilingGap)}`]));

    const dw = doorWidth(p);
    if (dw > RULES.door.max || dw < RULES.door.min)
      issues.push(err('DOOR_WIDTH', `${L}: ușile ar avea ${cm(dw)}; balamalele duc uși între ${cm(RULES.door.min)} și ${cm(RULES.door.max)}.`, p.door_ids));

    for (const s of p.sections) {
      if (s.kind === 'shelves' && s.shelf_ids.length) {
        const spacing = (p.height - RULES.plinth - 36) / (s.shelf_ids.length + 1);
        if (spacing < RULES.shelfMinSpacing)
          issues.push(warn('SHELF_SPACING', `${L}: între polițe rămân doar ${cm(spacing)}. Încap doar obiecte foarte mici.`, s.shelf_ids, ['Mai puține polițe']));
      }
      if (s.drawer_ids.length > RULES.maxDrawersPerSection)
        issues.push(err('TOO_MANY_DRAWERS', `${L}: încap maximum ${RULES.maxDrawersPerSection} sertare sub bara de haine.`, s.drawer_ids));
    }

    if (!geom) continue;
    const fp = footprint(p.width, p.depth, p.position, p.rotY);
    if (!inside(fp, geom.outline_mm)) issues.push(err('OUTSIDE_ROOM', `${L}: iese din cameră.`, [p.id], ['Mută-l lângă un perete liber']));

    for (const z of keepOutZones(geom)) {
      if (!overlaps(fp, z.box)) continue;
      if (z.opening.type === 'door') issues.push(err('BLOCKS_DOOR', `${L}: blochează ușa camerei.`, [p.id], ['Mută-l pe alt perete']));
      else if (p.height > (z.opening.sill_mm ?? 900)) issues.push(err('COVERS_WINDOW', `${L}: acoperă fereastra.`, [p.id], ['Mută-l pe alt perete']));
    }

    const sz = swingZone(p.width, p.depth, Math.min(dw, 600), p.position, p.rotY);
    if (!inside(sz, geom.outline_mm)) issues.push(err('NO_DOOR_CLEARANCE', `${L}: ușile nu au loc să se deschidă complet.`, p.door_ids, ['Lasă spațiu liber în față']));

    for (const o of list) {
      if (o.id === p.id) continue;
      const ofp = footprint(o.width, o.depth, o.position, o.rotY);
      if (overlaps(fp, ofp) && p.id < o.id) issues.push(err('COLLISION', `${L} se suprapune cu ${o.label}.`, [p.id, o.id]));
      if (overlaps(sz, ofp)) issues.push(err('NO_DOOR_CLEARANCE', `${L}: ușile lovesc ${o.label}.`, p.door_ids));
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return { status: hasError ? 'invalid' : !confirmed ? 'incomplete' : 'valid', issues };
}
