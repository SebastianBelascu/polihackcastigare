// Pricing Agent SIMULAT (BACKEND.md §5): estimează doar ce nu e cuantificabil (ajustări, risc),
// cu ipoteze și încredere. Prețul final îl calculează motorul determinist.

import type { PricingAssessment, RoomGeometry } from '../../contract/snapshot';
import type { WardrobeParams } from '../engine/wardrobe';

export function assess(list: WardrobeParams[], geom: RoomGeometry | null, confirmed: boolean): PricingAssessment {
  const doors = list.reduce((s, p) => s + p.door_ids.length, 0);
  const drawers = list.reduce((s, p) => s + p.sections.reduce((a, x) => a + x.drawer_ids.length, 0), 0);
  const wide = list.some((p) => p.width > 2400);
  const mdf = list.some((p) => p.front_material.startsWith('mdf') || p.carcass_material.startsWith('mdf') || Object.values(p.overrides).some((m) => m.startsWith('mdf')));
  const nearCeiling = geom ? list.some((p) => geom.height_mm - p.height < 60) : false;
  const tall = list.some((p) => p.height > 2500);

  const complexity: PricingAssessment['complexity'] = wide || doors > 5 ? 'complex' : drawers > 0 || doors > 3 ? 'medium' : 'standard';
  const labor: PricingAssessment['labor_estimates'] = list.map((p) => ({
    operation: 'manual_fitting',
    person_hours: 0.5,
    basis: `${p.label}: ajustare la pereți; camerele rareori sunt perfect drepte (lucrări similare: 0,4–0,7 h)`,
  }));
  if (tall) labor.push({ operation: 'tall_installation', person_hours: 0.75, basis: 'Corp peste 250 cm: ridicare și fixare cu doi oameni' });
  if (drawers >= 4) labor.push({ operation: 'drawer_adjustment', person_hours: 0.5, basis: `${drawers} sertare de reglat după montaj` });

  return {
    complexity,
    labor_estimates: labor,
    special_operations: mdf ? ['vopsire MDF (externalizată)'] : [],
    risk_level: nearCeiling ? 'medium' : 'low',
    confidence: confirmed ? 'medium' : 'low',
    assumptions: ['Pereții sunt drepți în limita a 10 mm', 'Acces cu liftul sau pe o scară largă', ...(nearCeiling ? ['Sub 6 cm până la tavan: dulapul se asamblează culcat și se ridică cu grijă'] : [])],
    missing_data: confirmed ? [] : ['Cotele camerei nu sunt confirmate'],
    requires_review: complexity === 'complex' || nearCeiling,
    cost_drivers: [mdf ? 'MDF vopsit pe fronturi' : 'Plăcile', drawers ? 'Sertarele cu glisiere' : 'Manopera de montaj'],
    recommendations: [
      ...(mdf ? ['PAL Stejar sau Alb pe fronturi reduce costul plăcilor de circa 3 ori'] : []),
      ...(doors > 4 ? ['Mai puține uși, dar mai late, reduc numărul de balamale'] : []),
      ...(!mdf && doors <= 4 ? ['Configurația folosește dimensiuni standard; nu sunt economii mari fără să schimbi materialul'] : []),
    ],
  };
}
