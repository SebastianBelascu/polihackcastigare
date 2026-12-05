// Agenți simulați. Emit exact evenimentele pe care le va emite backendul (AG-UI),
// ca frontendul să poată fi dezvoltat și prezentat fără server.
// Când backendul e gata, fișierul ăsta nu mai e folosit (vezi transport.ts).

import type { AgentName, FurnitureModule, Opening, Order, Room } from '../types';
import { MATERIALS, TEMPLATES, materialById, templateById, BUSINESS_RULES, HANDLES } from '../lib/catalog';
import { autoPlace, area, lRoom, problemsFor, rectRoom } from '../lib/geometry';
import { cutList, quote, stockCheck, lei, type StockCheck } from '../lib/pricing';
import type { A2UISurface, AgentEvent, JsonPatchOp, RunInput, SharedState } from './protocol';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 9)}`;
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

type Gen = AsyncGenerator<AgentEvent, void, unknown>;

async function* say(text: string): Gen {
  const messageId = uid('msg');
  yield { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' };
  for (const chunk of text.match(/\S+\s*/g) ?? []) {
    await sleep(18 + Math.random() * 30);
    yield { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: chunk };
  }
  yield { type: 'TEXT_MESSAGE_END', messageId };
}

async function* tool(name: string, args: unknown, ms = 450): Gen {
  const toolCallId = uid('tool');
  yield { type: 'TOOL_CALL_START', toolCallId, toolCallName: name };
  yield { type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify(args) };
  await sleep(ms);
  yield { type: 'TOOL_CALL_END', toolCallId };
}

export async function* mockRun(agent: AgentName, input: RunInput): Gen {
  const runId = uid('run');
  yield { type: 'RUN_STARTED', threadId: input.threadId, runId };
  await sleep(250);
  try {
    switch (agent) {
      case 'vision': yield* visionAgent(input); break;
      case 'design': yield* designAgent(input); break;
      case 'supply': yield* supplyAgent(input.state, input.context?.stock as Record<string, number>, 'design'); break;
      case 'offer': yield* offerAgent(input); break;
      case 'docs': yield* docsAgent(input); break;
      case 'supplier': yield* supplierAgent(input); break;
    }
  } catch (e) {
    yield { type: 'RUN_ERROR', message: e instanceof Error ? e.message : String(e) };
  }
  yield { type: 'RUN_FINISHED', threadId: input.threadId, runId };
}

// ---------------------------------------------------------------------------
// Vision agent: poze / plan -> geometria camerei, cu dimensiuni de confirmat

const PLAN_ROOMS: Record<string, { shape: 'rect' | 'L'; w: number; l: number; cw?: number; cl?: number }> = {
  dormitor: { shape: 'rect', w: 4200, l: 3600 },
  living: { shape: 'L', w: 5600, l: 4800, cw: 2200, cl: 2000 },
  birou: { shape: 'rect', w: 3000, l: 2800 },
};

function buildRoom(d: Record<string, string | number>, confirmed: boolean): Room {
  const shape = d.shape === 'L' ? 'L' : 'rect';
  const w = Number(d.w), l = Number(d.l);
  const vertices = shape === 'L' ? lRoom(w, l, Number(d.cw), Number(d.cl)) : rectRoom(w, l);
  const windowWall = shape === 'L' ? 4 : 2;
  const windowWallLen = shape === 'L' ? w - Number(d.cw) : w;
  const winW = Number(d.winW);
  const openings: Opening[] = [
    { id: 'door', type: 'door', wall: 0, offset: Number(d.doorOffset), width: 900, height: 2050, swing: 'in-left' },
    { id: 'window', type: 'window', wall: windowWall, offset: Math.max(200, (windowWallLen - winW) / 2), width: winW, height: 1400, sill: 900 },
  ];
  return { shape, height: Number(d.h), vertices, openings, confirmed };
}

async function* visionAgent(input: RunInput): Gen {
  if (input.action?.name === 'confirm_room') {
    const room = buildRoom(input.action.data, true);
    yield* tool('create_room', { vertices: room.vertices, height: room.height });
    yield { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/room', value: room }] };
    yield { type: 'CUSTOM', name: 'a2ui_close', value: { surfaceId: input.action.surfaceId } };
    yield* say(`Am confirmat camera: ${(area(room.vertices) / 1e6).toFixed(1)} m², înălțime ${room.height / 10} cm. Mergi mai departe la mobilier.`);
    return;
  }

  const ctx = input.context ?? {};
  const photos = Number(ctx.photos ?? 0);
  const planRoom = ctx.planRoom as string | undefined;
  const preset = planRoom ? PLAN_ROOMS[planRoom] : ctx.template === 'L' ? { shape: 'L' as const, w: 5000, l: 4400, cw: 2000, cl: 1800 } : { shape: 'rect' as const, w: 4200, l: 3600 };

  if (photos) yield* tool('analyze_room_images', { images: photos }, 900);
  if (planRoom) yield* tool('extract_room_from_plan', { room: planRoom }, 700);

  const data: Record<string, string | number> = {
    shape: preset.shape, w: preset.w, l: preset.l, h: 2600, doorOffset: 300, winW: 1200,
    ...(preset.shape === 'L' ? { cw: preset.cw ?? 2000, cl: preset.cl ?? 1800 } : {}),
  };
  yield { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/room', value: buildRoom(data, false) }] };

  const intro = photos
    ? `Am analizat ${photos === 1 ? 'o fotografie' : `${photos} fotografii`}. Văd o ușă lângă colț și o fereastră pe peretele opus. Din poze nu pot măsura exact, așa că valorile de mai jos sunt estimate.`
    : planRoom
      ? `Am găsit camera în plan. Cotele din plan pot fi rotunjite, așa că verifică-le.`
      : `Pornesc de la șablonul ales. Completează dimensiunile reale.`;
  yield* say(`${intro} Măsoară cu ruleta și corectează ce nu se potrivește.`);

  const surface: A2UISurface = {
    surfaceId: 'confirm-room',
    agent: 'vision',
    title: 'Confirmă dimensiunile camerei',
    data,
    components: [
      { id: 'note', kind: 'text', text: 'Valorile marcate „estimat” vin din analiză. Mobila se face pe aceste cote, așa că merită măsurate.', tone: 'note' },
      { id: 'w', kind: 'number', label: 'Lățime', path: 'w', unit: 'mm', min: 1500, max: 12000, step: 10, estimated: true },
      { id: 'l', kind: 'number', label: 'Lungime', path: 'l', unit: 'mm', min: 1500, max: 12000, step: 10, estimated: true },
      ...(preset.shape === 'L'
        ? ([
            { id: 'cw', kind: 'number', label: 'Decupaj L, lățime', path: 'cw', unit: 'mm', min: 500, max: 6000, step: 10, estimated: true },
            { id: 'cl', kind: 'number', label: 'Decupaj L, lungime', path: 'cl', unit: 'mm', min: 500, max: 6000, step: 10, estimated: true },
          ] as const)
        : []),
      { id: 'h', kind: 'number', label: 'Înălțime tavan', path: 'h', unit: 'mm', min: 2200, max: 4000, step: 10, estimated: true },
      { id: 'door', kind: 'number', label: 'Ușa: distanța de la colț', path: 'doorOffset', unit: 'mm', min: 0, max: 5000, step: 10, estimated: true },
      { id: 'win', kind: 'number', label: 'Fereastra: lățime', path: 'winW', unit: 'mm', min: 400, max: 4000, step: 10, estimated: true },
    ],
    actions: [{ label: 'Confirmă dimensiunile', name: 'confirm_room', primary: true }],
  };
  yield { type: 'CUSTOM', name: 'a2ui', value: surface };
}

// ---------------------------------------------------------------------------
// Design agent: cerere în limbaj natural -> module parametrice în cameră

function keywordRegex(kw: string) {
  return kw === 'pat' ? /\bpat(ul|uri)?\b/ : new RegExp(`\\b${norm(kw)}`);
}

function findTemplates(text: string) {
  let rest = norm(text);
  const found: { templateId: string; count: number }[] = [];
  const pairs = TEMPLATES.flatMap((t) => t.keywords.map((k) => ({ t, k }))).sort((a, b) => b.k.length - a.k.length);
  for (const { t, k } of pairs) {
    const re = keywordRegex(k);
    const m = rest.match(re);
    if (!m || m.index === undefined) continue;
    const before = rest.slice(Math.max(0, m.index - 12), m.index);
    const num = before.match(/(\d+|doua|doi|trei)\s*$/);
    const count = num ? ({ doua: 2, doi: 2, trei: 3 } as Record<string, number>)[num[1]] ?? Number(num[1]) : 1;
    if (!found.some((f) => f.templateId === t.id)) found.push({ templateId: t.id, count: Math.min(count, 4) });
    rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
  }
  return found;
}

const COLOR_WORDS: Record<string, { material?: string; color: string }> = {
  alb: { color: 'alb' }, antracit: { material: 'pal', color: 'antracit' }, gri: { material: 'pal', color: 'antracit' },
  sonoma: { material: 'pal', color: 'stejar-sonoma' }, salvie: { material: 'mdf', color: 'salvie' }, verde: { material: 'mdf', color: 'salvie' },
  bleumarin: { material: 'mdf', color: 'bleumarin' }, albastru: { material: 'mdf', color: 'bleumarin' },
  natur: { material: 'stejar', color: 'natur' }, afumat: { material: 'stejar', color: 'afumat' },
};

function newModule(templateId: string): Omit<FurnitureModule, 'x' | 'z' | 'rot'> {
  const t = templateById(templateId)!;
  return { id: uid(t.id), templateId: t.id, name: t.name, w: t.w, d: t.d, h: t.h };
}

function optionsSurface(state: SharedState): A2UISurface {
  return {
    surfaceId: 'design-options',
    agent: 'design',
    title: 'Finisaje și buget',
    data: { material: state.options.material, color: state.options.color, handles: state.options.handles, budget: state.options.budget },
    components: [
      {
        id: 'material', kind: 'choice', label: 'Material', path: 'material',
        options: MATERIALS.map((m) => ({ value: m.id, label: m.name, hint: `${m.pricePerM2} lei/m²` })),
      },
      {
        id: 'color', kind: 'choice', label: 'Culoare', path: 'color',
        options: MATERIALS.flatMap((m) => m.colors.map((c) => ({ value: c.id, label: c.name, swatch: c.hex, hint: m.id }))),
      },
      { id: 'handles', kind: 'choice', label: 'Mânere', path: 'handles', options: HANDLES.map((h) => ({ value: h.id, label: h.name })) },
      { id: 'budget', kind: 'number', label: 'Buget maxim', path: 'budget', unit: 'lei', min: 0, max: 200000, step: 500 },
      { id: 'n', kind: 'text', text: 'Prețul și termenul de livrare se recalculează după ce aplici.', tone: 'note' },
    ],
    actions: [{ label: 'Aplică finisajele', name: 'apply_options', primary: true }],
  };
}

async function* designAgent(input: RunInput): Gen {
  const state = structuredClone(input.state);
  const room = state.room;
  if (!room) { yield* say('Întâi am nevoie de cameră: încarcă poze sau alege un șablon.'); return; }
  const patch: JsonPatchOp[] = [];
  const stock = input.context?.stock as Record<string, number>;
  const selectedId = input.context?.selectedId as string | undefined;

  // --- acțiuni venite din formulare A2UI
  if (input.action?.name === 'apply_options') {
    const d = input.action.data;
    const mat = materialById(String(d.material));
    const color = mat.colors.some((c) => c.id === d.color) ? String(d.color) : mat.colors[0].id;
    state.options = { material: mat.id, color, handles: String(d.handles), budget: Number(d.budget) };
    yield { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/options', value: state.options }] };
    yield* say(`Am aplicat ${mat.name}, ${mat.colors.find((c) => c.id === color)?.name.toLowerCase()}.`);
    yield* afterChange(state, stock);
    return;
  }
  if (input.action?.name === 'switch_pal') {
    state.options = { ...state.options, material: 'pal', color: 'alb' };
    yield { type: 'CUSTOM', name: 'a2ui_close', value: { surfaceId: 'budget' } };
    yield { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/options', value: state.options }] };
    yield* say('Am trecut corpurile pe PAL melaminat alb.');
    yield* afterChange(state, stock);
    return;
  }
  if (input.action?.name === 'keep') {
    yield { type: 'CUSTOM', name: 'a2ui_close', value: { surfaceId: 'budget' } };
    yield* say('Bine, păstrăm finisajul. Poți negocia discountul la ofertă (maxim 10%).');
    return;
  }

  const text = norm(input.message ?? '');
  const wasEmpty = state.modules.length === 0;
  const templates = findTemplates(text);
  const targets = (() => {
    const byKw = state.modules.filter((m) => templates.some((t) => t.templateId === m.templateId));
    if (byKw.length) return byKw;
    const sel = state.modules.find((m) => m.id === selectedId);
    return sel ? [sel] : state.modules.slice(-1);
  })();
  const did: string[] = [];

  // ștergere
  if (/\b(sterge|scoate|elimina|fara|renunt)/.test(text)) {
    yield* tool('remove_furniture', { ids: targets.map((t) => t.id) });
    for (const t of targets) {
      const i = state.modules.findIndex((m) => m.id === t.id);
      state.modules.splice(i, 1);
      patch.push({ op: 'remove', path: `/modules/${i}` });
      did.push(`am scos ${t.name.toLowerCase()}`);
    }
  }
  // redimensionare
  else if (/(mai lat|mai mare|largeste|lateste|mai lung)/.test(text) || /(mai ingust|mai mic|micsoreaza|mai scurt)/.test(text)) {
    const grow = /(mai lat|mai mare|largeste|lateste|mai lung)/.test(text);
    for (const t of targets) {
      const tpl = templateById(t.templateId)!;
      const i = state.modules.findIndex((m) => m.id === t.id);
      const w = Math.min(tpl.maxW, Math.max(tpl.minW, t.w + (grow ? 200 : -200)));
      yield* tool('resize_furniture', { id: t.id, w });
      const others = state.modules.filter((m) => m.id !== t.id);
      const inPlace = { ...t, w };
      const placed = problemsFor(inPlace, room, others).length === 0 ? inPlace : autoPlace(inPlace, room, others) ?? inPlace;
      state.modules[i] = placed;
      patch.push({ op: 'replace', path: `/modules/${i}`, value: placed });
      did.push(`${t.name.toLowerCase()} are acum ${w / 10} cm lățime`);
    }
  }
  // rearanjare
  else if (/(nu (imi )?place|rearanj|alta varianta|alt aranjament|muta|aranjeaza altfel)/.test(text) && state.modules.length && !templates.length) {
    const variant = 1 + Math.floor(Math.random() * 3);
    yield* tool('generate_room_layout', { variant });
    const placed: FurnitureModule[] = [];
    for (const m of [...state.modules].sort((a, b) => b.w * b.d - a.w * a.d)) {
      placed.push(autoPlace(m, room, placed, variant) ?? autoPlace(m, room, placed) ?? m);
    }
    state.modules = placed;
    patch.push({ op: 'replace', path: '/modules', value: placed });
    yield* tool('check_collisions', { modules: placed.length });
    did.push('am propus altă aranjare, pornind de la alt perete');
  }
  // adăugare
  else if (templates.length) {
    yield* tool('get_furniture_templates', { query: templates.map((t) => t.templateId) });
    const toAdd = templates.flatMap((t) => Array.from({ length: t.count }, () => newModule(t.templateId)));
    toAdd.sort((a, b) => b.w * b.d - a.w * a.d);
    for (const m of toAdd) {
      const placed = autoPlace(m, room, state.modules);
      if (!placed) { did.push(`${m.name.toLowerCase()} nu mai încape fără să blocheze ușa sau fereastra`); continue; }
      yield* tool('add_furniture', { templateId: m.templateId, x: placed.x, z: placed.z, rot: placed.rot }, 300);
      state.modules.push(placed);
      patch.push({ op: 'add', path: '/modules/-', value: placed });
      did.push(`am pus ${m.name.toLowerCase()} lângă perete`);
    }
    yield* tool('check_collisions', { modules: state.modules.length }, 250);
  }

  // culoare / material menționate în text
  for (const [word, c] of Object.entries(COLOR_WORDS)) {
    if (!new RegExp(`\\b${word}`).test(text)) continue;
    const material = c.material ?? state.options.material;
    const mat = materialById(material);
    const color = mat.colors.find((x) => x.id === c.color || x.id.startsWith(c.color))?.id ?? mat.colors[0].id;
    state.options = { ...state.options, material, color };
    patch.push({ op: 'replace', path: '/options', value: state.options });
    did.push(`finisaj ${mat.colors.find((x) => x.id === color)?.name.toLowerCase()}`);
    break;
  }

  if (!patch.length) {
    yield* say(did.length ? cap(did.join('; ')) + '.' : 'Nu am înțeles ce să schimb. Poți cere de exemplu „un dulap și un birou”, „fă dulapul mai lat”, „scoate comoda” sau „vreau alb”.');
    return;
  }
  yield { type: 'STATE_DELTA', delta: patch };
  yield* say(cap(did.join('; ')) + '. Poți trage corpurile cu mouse-ul în vederea de sus.');
  if (wasEmpty) yield { type: 'CUSTOM', name: 'a2ui', value: optionsSurface(state) };
  yield* afterChange(state, stock);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function* afterChange(state: SharedState, stock: Record<string, number>): Gen {
  if (!state.modules.length) return;
  yield* supplyAgent(state, stock, 'design');
  const q = quote(state.modules, state.options);
  if (state.options.budget > 0 && q.total > state.options.budget) {
    const pal = quote(state.modules, { ...state.options, material: 'pal' });
    const over = q.total - state.options.budget;
    yield* say(`Atenție: estimarea e ${lei(q.total)}, cu ${lei(over)} peste buget.`);
    if (state.options.material !== 'pal') {
      yield {
        type: 'CUSTOM', name: 'a2ui', value: {
          surfaceId: 'budget', agent: 'design', title: 'Peste buget',
          data: {},
          components: [{ id: 't', kind: 'text', text: `Pe PAL melaminat aceeași mobilă costă ${lei(pal.total)}. Schimb materialul?`, tone: 'warn' }],
          actions: [{ label: 'Trec pe PAL', name: 'switch_pal', primary: true }, { label: 'Păstrez materialul', name: 'keep' }],
        },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Supply agent, apelat prin A2A (design -> supply)

function deliveryEstimate(state: SharedState, stock: Record<string, number>) {
  const q = quote(state.modules, state.options);
  const mat = materialById(state.options.material);
  const missing = Math.max(0, q.boardM2 - (stock?.[mat.id] ?? mat.stockM2));
  const days = BUSINESS_RULES.workshopDays + 2 + (missing > 0 ? mat.leadDays : 0);
  return { days, missing, mat };
}

async function* supplyAgent(state: SharedState, stock: Record<string, number>, from: AgentName): Gen {
  yield { type: 'CUSTOM', name: 'a2a', value: { from, to: 'supply', direction: 'request', method: 'message/send', skill: 'delivery-estimate', summary: `${state.modules.length} corpuri, ${materialById(state.options.material).name}` } };
  yield* tool('check_stock', { material: state.options.material }, 350);
  const { days, missing, mat } = deliveryEstimate(state, stock);
  yield {
    type: 'CUSTOM', name: 'a2a', value: {
      from: 'supply', to: from, direction: 'response', method: 'message/send', skill: 'delivery-estimate',
      summary: missing > 0 ? `${days} zile: lipsesc ${missing.toFixed(1)} m² ${mat.name}, furnizorul livrează în ${mat.leadDays} zile` : `${days} zile, materialul e pe stoc`,
    },
  };
  yield { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/deliveryDays', value: days }] };
}

// ---------------------------------------------------------------------------
// Agent ofertare

async function* offerAgent(input: RunInput): Gen {
  const state = input.state;
  const discount = Number(input.context?.discount ?? 0);
  yield* tool('get_business_rules', { firm: 'atelier' }, 350);
  yield* tool('calculate_quote', { modules: state.modules.length, material: state.options.material, discount }, 500);
  yield* supplyAgent(state, input.context?.stock as Record<string, number>, 'offer');
  const q = quote(state.modules, state.options, discount);
  const { days } = deliveryEstimate(state, input.context?.stock as Record<string, number>);
  yield* say(
    `Oferta e gata: ${lei(q.total)} cu transport și montaj inclus, livrare în aproximativ ${days} zile. ` +
    `Marja firmei rămâne ${Math.round((q.profit / q.total) * 100)}%. Pot acorda cel mult ${BUSINESS_RULES.maxDiscount * 100}% discount.`,
  );
}

// ---------------------------------------------------------------------------
// Agent documentație (după plată)

function gcodeFor(order: Order) {
  const lines = ['; G-code generat pentru CNC, debitare panouri', `; Comanda ${order.id}`, 'G21 ; mm', 'G90', 'G0 Z20'];
  cutList(order.modules).forEach((p, i) => {
    for (let k = 0; k < p.qty; k++) {
      lines.push(`; ${i + 1}.${k + 1} ${p.module} / ${p.part} ${p.length}x${p.width}`);
      lines.push('G0 X0 Y0', 'G1 Z-19 F800', `G1 X${p.length} F4000`, `G1 Y${p.width}`, 'G1 X0', 'G1 Y0', 'G0 Z20');
    }
  });
  lines.push('M30');
  return lines.join('\n');
}

function csvFor(order: Order) {
  const mat = materialById(order.options.material);
  const rows = cutList(order.modules).map((p) =>
    [p.module, p.part, p.length, p.width, p.qty, p.material === 'hdf' ? 'HDF 3 mm' : mat.name, p.edge.toFixed(2)].join(';'),
  );
  return ['Corp;Piesă;Lungime mm;Lățime mm;Buc;Material;Cant m/buc', ...rows].join('\n');
}

function assemblyFor(order: Order) {
  const parts = order.modules.map((m, i) => `${i + 1}. ${m.name}, ${m.w / 10}×${m.d / 10}×${m.h / 10} cm: montează laterala stângă pe fund, apoi blatul, spatele HDF, polițele, la final ușile și reglajul balamalelor.`);
  return [`Schiță de montaj, comanda ${order.id}`, '', ...parts, '', 'Fixează corpurile înalte în perete cu kitul anti-răsturnare inclus.'].join('\n');
}

async function* docsAgent(input: RunInput): Gen {
  const order = input.context?.order as Order;
  const stock = input.context?.stock as Record<string, number>;
  yield* tool('generate_cut_list', { order: order.id }, 600);
  yield* tool('generate_gcode', { machine: 'CNC nesting', panels: cutList(order.modules).length }, 800);
  yield* tool('generate_assembly_sheet', { order: order.id }, 400);
  yield {
    type: 'CUSTOM', name: 'app', value: {
      kind: 'documents', orderId: order.id, documents: [
        { id: 'csv', name: `debitare-${order.id}.csv`, kind: 'csv', content: csvFor(order) },
        { id: 'gcode', name: `cnc-${order.id}.nc`, kind: 'gcode', content: gcodeFor(order) },
        { id: 'montaj', name: `montaj-${order.id}.txt`, kind: 'txt', content: assemblyFor(order) },
      ],
    },
  };
  yield* tool('check_stock', { order: order.id }, 300);
  const missing = stockCheck(order.modules, order.options, stock).filter((s) => !s.ok);
  const status = missing.length ? 'asteapta-materiale' : 'documentatie';
  yield { type: 'CUSTOM', name: 'app', value: { kind: 'order_status', orderId: order.id, status } };
  yield* say(
    missing.length
      ? `Documentația e gata. Lipsesc: ${missing.map((m) => `${m.item} (${(m.need - m.have).toFixed(1)} ${m.unit})`).join(', ')}. Comanda așteaptă materialele înainte să ajungă la atelier.`
      : 'Documentația e gata și toate materialele sunt pe stoc. Comanda așteaptă acceptul atelierului.',
  );
}

// ---------------------------------------------------------------------------
// Agent furnizori: scrie emailul de comandă, omul aprobă (HITL)

async function* supplierAgent(input: RunInput): Gen {
  const order = input.context?.order as Order;
  const missing = (input.context?.missing ?? []) as StockCheck[];
  if (input.action?.name === 'send_email') {
    yield { type: 'CUSTOM', name: 'a2ui_close', value: { surfaceId: 'approve-email' } };
    yield* tool('send_email', { to: input.action.data.supplier }, 700);
    yield* say('Am trimis emailul. Furnizorul a confirmat prețul și livrează mâine dimineață.');
    await sleep(900);
    yield* tool('receive_goods', { order: order.id }, 500);
    const delta: Record<string, number> = {};
    for (const m of missing) {
      const mat = MATERIALS.find((x) => x.name === m.item);
      const key = mat?.id ?? (m.item === 'Balamale' ? 'balamale' : m.item === 'Glisiere' ? 'glisiere' : 'manere');
      delta[key] = Math.ceil(m.need - m.have) + 5;
    }
    yield { type: 'CUSTOM', name: 'app', value: { kind: 'stock', delta } };
    yield { type: 'CUSTOM', name: 'app', value: { kind: 'order_status', orderId: order.id, status: 'documentatie' } };
    yield* say('Materialele au intrat în stoc. Comanda poate fi acceptată în producție.');
    return;
  }
  if (input.action?.name === 'cancel') {
    yield { type: 'CUSTOM', name: 'a2ui_close', value: { surfaceId: 'approve-email' } };
    yield* say('Nu am trimis nimic.');
    return;
  }
  yield* tool('search_suppliers', { items: missing.map((m) => m.item) }, 700);
  yield* tool('compare_prices', { offers: 3 }, 500);
  const list = missing.map((m) => `- ${m.item}: ${Math.ceil(m.need - m.have) + 5} ${m.unit}`).join('\n');
  yield* say('Am găsit cel mai bun preț la Depozitul de panouri Nord, cu 6% sub ultima factură. Am pregătit emailul, verifică-l înainte să-l trimit.');
  yield {
    type: 'CUSTOM', name: 'a2ui', value: {
      surfaceId: 'approve-email', agent: 'supplier', title: 'Email către furnizor',
      data: {
        supplier: 'nord',
        email: `Bună ziua,\n\nVă rugăm să ne livrați pentru comanda ${order.id}:\n${list}\n\nPutem prelua mâine dimineață. Vă rugăm confirmați prețul de pe ultima ofertă, minus 6%.\n\nMulțumim,\nAtelierul`,
      },
      components: [
        { id: 's', kind: 'choice', label: 'Furnizor', path: 'supplier', options: [
          { value: 'nord', label: 'Depozitul de panouri Nord', hint: 'cel mai ieftin, 1 zi' },
          { value: 'centru', label: 'Feronerie & PAL Centru', hint: '+4%, azi' },
        ] },
        { id: 'e', kind: 'textarea', label: 'Mesaj', path: 'email', rows: 9 },
      ],
      actions: [{ label: 'Trimite emailul', name: 'send_email', primary: true }, { label: 'Anulează', name: 'cancel' }],
    },
  };
}
