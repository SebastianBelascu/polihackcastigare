// Design Agent SIMULAT: în loc de LLM, recunoaște intenția după cuvinte-cheie în română.
// Backendul real întoarce aceeași formă de intenție structurată (BACKEND.md §3.2).

export type Intent =
  | { kind: 'create_design'; count: number; total_width?: number; width?: number; height?: number; depth?: number; material?: string; to_ceiling?: boolean }
  | { kind: 'resize'; dim: 'width' | 'height' | 'depth'; mode: 'set' | 'delta'; value: number; to_ceiling?: boolean }
  | { kind: 'door_wider'; delta: number }
  | { kind: 'change_material'; material: string; scope: 'selection' | 'all' | 'fronts'; note?: string }
  | { kind: 'add_shelf' }
  | { kind: 'add_drawer' }
  | { kind: 'remove_selected' }
  | { kind: 'cheaper' }
  | { kind: 'estimate_price' }
  | { kind: 'explain'; topic: 'delivery' | 'materials' | 'process' | 'general' }
  | { kind: 'confirm_design' }
  | { kind: 'unsupported'; what: string; alternative: string }
  | { kind: 'needs_selection'; what: string }
  | { kind: 'unknown' };

export interface SelectedPart {
  id: string;
  type: string;
  furnitureId: string;
}

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ț|ţ/g, 't')
    .replace(/ș|ş/g, 's')
    .replace(/\s+/g, ' ')
    .trim();

const WORD_NUM: Record<string, number> = { un: 1, unu: 1, o: 1, doi: 2, doua: 2, trei: 3, patru: 4, cinci: 5 };

/** Prima lungime din text, în mm: „100 mm”, „10 cm”, „1,8 m”, „doi metri”. */
export function parseLength(t: string): number | null {
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*(mm|cm|metri|metru|m)\b/);
  if (m) {
    const v = parseFloat(m[1].replace(',', '.'));
    const u = m[2];
    return Math.round(u === 'mm' ? v : u === 'cm' ? v * 10 : v * 1000);
  }
  const w = t.match(/\b(un|unu|doi|doua|trei|patru|cinci)\s+metr(u|i)\b/);
  if (w) return WORD_NUM[w[1]] * 1000;
  return null;
}

export function parseMaterial(t: string): { material: string; note?: string } | null {
  if (/stejar\s+(inchis|afumat|maro)/.test(t)) return { material: 'pal_nuc', note: 'Cel mai apropiat de stejar închis din catalog e Nucul.' };
  if (/stejar|lemn deschis/.test(t)) return { material: 'pal_stejar' };
  if (/\bnuc\b|lemn inchis|maro/.test(t)) return { material: 'pal_nuc' };
  if (/salvie|verde/.test(t)) return { material: 'mdf_salvie' };
  if (/\balb(a|e|i)?\b/.test(t)) return { material: 'pal_alb' };
  if (/negru|antracit|gri|rosu|albastru|galben|lucios/.test(t)) return { material: '?', note: 'Culoarea asta nu e în catalogul atelierului.' };
  return null;
}

const DEICTIC = /\b(asta|aceasta|acesta|acest|aceste|astea|selectat|selectata|selectate|selectia)\b/;

export function interpret(text: string, ctx: { hasFurniture: boolean; selected: SelectedPart[] }): Intent {
  const t = norm(text);
  const len = parseLength(t);
  const sel = ctx.selected;
  const selTypes = new Set(sel.map((s) => s.type));

  if (/glisant/.test(t)) return { kind: 'unsupported', what: 'uși glisante', alternative: 'uși batante pe balamale cu amortizor, care au nevoie de spațiu în față cât lățimea unei uși' };
  if (/oglind/.test(t)) return { kind: 'unsupported', what: 'uși cu oglindă', alternative: 'o oglindă separată montată pe ușă după livrare' };
  if (/dulap de colt|in forma de l|colt(ar)?\b/.test(t) && /dulap/.test(t)) return { kind: 'unsupported', what: 'dulapuri de colț', alternative: 'două corpuri drepte alăturate în colț' };

  const many = t.match(/(\d+)\s*(de\s+)?(dulapuri|corpuri|sifoniere)/);
  if (many) {
    const count = parseInt(many[1], 10);
    const total = /intr-un metru|intr un metru|pe un metru/.test(t) ? 1000 : len ?? undefined;
    return { kind: 'create_design', count, total_width: total };
  }

  if (/(mai ieftin|reduc|buget|prea scump|economi|costa prea)/.test(t)) return { kind: 'cheaper' };
  if (/(cat costa|ce pret|pretul|cat ar costa|cat ma costa|cat e)/.test(t)) return { kind: 'estimate_price' };

  if (/\busa\b|\busii\b/.test(t) && /(mai lata|mai larga|mai mare)/.test(t)) {
    if (!selTypes.has('door')) return { kind: 'needs_selection', what: 'ușa pe care vrei s-o lărgești' };
    return { kind: 'door_wider', delta: len ?? 100 };
  }

  const mat = parseMaterial(t);
  if (mat && /(fa|schimba|vreau|pune|in |din |sa fie|alege|treci)/.test(t + ' ')) {
    const mentionsPart = /\b(usa|usile|usi|polita|politele|sertar|sertarele|fronturi)\b/.test(t);
    if (DEICTIC.test(t) || (sel.length && mentionsPart && !/\b(toate|tot)\b/.test(t))) {
      if (!sel.length) return { kind: 'needs_selection', what: 'piesa pe care vrei s-o schimbi' };
      return { kind: 'change_material', material: mat.material, scope: 'selection', note: mat.note };
    }
    if (/\b(usile|usi|fronturi|fronturile)\b/.test(t)) return { kind: 'change_material', material: mat.material, scope: 'fronts', note: mat.note };
    if (ctx.hasFurniture) return { kind: 'change_material', material: mat.material, scope: 'all', note: mat.note };
  }

  if (/(polit|raft)/.test(t)) {
    if (/(scoate|elimin|sterge|fara|da jos|ia)/.test(t)) return sel.length ? { kind: 'remove_selected' } : { kind: 'needs_selection', what: 'polița pe care vrei s-o scoți' };
    if (/(adaug|inca|mai multe|mai pune|pune|vreau)/.test(t)) return { kind: 'add_shelf' };
  }
  if (/sertar/.test(t)) {
    if (/(scoate|elimin|sterge|fara)/.test(t)) return sel.length ? { kind: 'remove_selected' } : { kind: 'needs_selection', what: 'sertarul pe care vrei să-l scoți' };
    if (/(adaug|inca|mai multe|mai pune|pune|vreau)/.test(t) && ctx.hasFurniture) return { kind: 'add_drawer' };
  }
  if (/(scoate|elimin|sterge)/.test(t) && DEICTIC.test(t)) return sel.length ? { kind: 'remove_selected' } : { kind: 'needs_selection', what: 'piesa pe care vrei s-o scoți' };

  if (ctx.hasFurniture) {
    const toCeiling = /pana (la|in) tavan/.test(t);
    if (/(mai lat|mai larg)/.test(t)) return { kind: 'resize', dim: 'width', mode: 'delta', value: len ?? 100 };
    if (/(mai ingust|mai stramt|mai putin lat)/.test(t)) return { kind: 'resize', dim: 'width', mode: 'delta', value: -(len ?? 100) };
    if (/(mai inalt)/.test(t) || toCeiling) return { kind: 'resize', dim: 'height', mode: toCeiling ? 'set' : 'delta', value: toCeiling ? 0 : len ?? 100, to_ceiling: toCeiling };
    if (/(mai scund|mai jos|mai mic)/.test(t)) return { kind: 'resize', dim: 'height', mode: 'delta', value: -(len ?? 100) };
    if (/mai adanc/.test(t)) return { kind: 'resize', dim: 'depth', mode: 'delta', value: len ?? 50 };
    if (/(mai putin adanc|mai subtire)/.test(t)) return { kind: 'resize', dim: 'depth', mode: 'delta', value: -(len ?? 50) };
    if (len && /(latime|lat de|lung de|sa aiba|de \d)/.test(t) && !/(inalt|adanc)/.test(t)) return { kind: 'resize', dim: 'width', mode: 'set', value: len };
    if (len && /inalt/.test(t)) return { kind: 'resize', dim: 'height', mode: 'set', value: len };
    if (len && /adanc/.test(t)) return { kind: 'resize', dim: 'depth', mode: 'set', value: len };
  }

  if (/(dulap|sifonier|garderob|dressing)/.test(t) && (!ctx.hasFurniture || /(inca un|alt |al doilea|nou)/.test(t))) {
    const w = len && !/(inalt|adanc)/.test(t) ? len : undefined;
    const hm = t.match(/inalt\w*\s*(de\s*)?(\d+(?:[.,]\d+)?)\s*(cm|m|mm)/);
    const h = hm ? parseLength(`${hm[2]} ${hm[3]}`) ?? undefined : undefined;
    return { kind: 'create_design', count: 1, width: w, height: h, material: mat?.material && mat.material !== '?' ? mat.material : undefined, to_ceiling: /pana (la|in) tavan/.test(t) };
  }

  if (/(oferta|comand|confirm|e gata|asa ramane|perfect|imi place)/.test(t)) return { kind: 'confirm_design' };
  if (/(cat dureaza|termen|cand e gata|livr|in cat timp)/.test(t)) return { kind: 'explain', topic: 'delivery' };
  if (/(ce material|diferent|\bpal\b|\bmdf\b|rezist)/.test(t)) return { kind: 'explain', topic: 'materials' };
  if (/(cum se face|cum lucrati|productie|fabric|montaj)/.test(t)) return { kind: 'explain', topic: 'process' };
  if (/\?$/.test(t)) return { kind: 'explain', topic: 'general' };
  return { kind: 'unknown' };
}
