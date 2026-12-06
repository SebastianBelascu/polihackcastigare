// Singurul loc unde se traduce ce trimite backendul ca A2UI în tipurile frontendului.
// Backendul trimite mesaje A2UI v0.8 (surfaceUpdate / beginRendering). Procesorul de mai jos le
// adună pe suprafețe și, la beginRendering, rezolvă componenta rădăcină:
//   - catalogul standard (Column, Text, Button) → confirmarea unei propuneri;
//   - catalogul atelierului (KitchenBrief, WardrobeBrief, PlacePicker) → formularul ales de agent.
// Orice altă componentă e respinsă: agentul nu poate afișa decât ce e în catalog.

import type { A2UICatalogName, A2UISurface } from '../contract/a2ui';

export const CATALOG: A2UICatalogName[] = [
  'RoomDimensionsForm',
  'BudgetForm',
  'FurnitureViewer',
  'ComponentInspector',
  'MaterialSelector',
  'PriceOptions',
  'ValidationIssues',
  'ConfirmationDialog',
  'QuotaNotice',
  'VersionHistory',
  'QuoteSummary',
  'WardrobeBrief',
  'KitchenBrief',
  'PlacePicker',
];

const ACTION_NAME = /^[a-z][a-z0-9_]{0,40}$/;

/** Validează suprafața: componentă din catalog, acțiuni cu nume simple, fără cod. Altfel null. */
export function toSurface(value: unknown): A2UISurface | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<A2UISurface>;
  if (typeof v.surfaceId !== 'string' || !v.surfaceId) return null;
  if (!v.component || !CATALOG.includes(v.component)) return null;
  const actions = Array.isArray(v.actions)
    ? v.actions.filter((a) => a && typeof a.name === 'string' && ACTION_NAME.test(a.name) && typeof a.label === 'string')
    : [];
  return {
    surfaceId: v.surfaceId,
    component: v.component,
    title: typeof v.title === 'string' ? v.title : undefined,
    agent: v.agent,
    props: v.props && typeof v.props === 'object' ? v.props : {},
    actions,
    interaction_id: typeof v.interaction_id === 'string' ? v.interaction_id : undefined,
  };
}

// ---------- A2UI v0.8 pe fir ----------

/** Catalogul atelierului, declarat de backend în app/protocols/a2ui.py. */
export const WORKSHOP_CATALOG_ID = 'furniture-workshop/a2ui-catalog/v1';
/** Componentele pe care agentul le poate cere din catalogul atelierului. */
const AGENT_COMPONENTS: A2UICatalogName[] = ['KitchenBrief', 'WardrobeBrief', 'PlacePicker'];

type WireComponent = Record<string, Record<string, unknown>>;
export interface A2UIWireMessage {
  surfaceUpdate?: { surfaceId: string; components: { id: string; component: WireComponent }[] };
  beginRendering?: { surfaceId: string; root: string; catalogId?: string };
  deleteSurface?: { surfaceId: string };
}

export interface WireButton {
  name: string;
  label: string;
  primary: boolean;
  context: Record<string, unknown>;
}

export type ResolvedSurface =
  | { kind: 'confirmation'; surfaceId: string; message: string; buttons: WireButton[] }
  | { kind: 'catalog'; surfaceId: string; component: A2UICatalogName; props: Record<string, string>; actions: Record<string, string> };

const literal = (v: unknown): unknown => {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  return o.literalString ?? o.literalBoolean ?? o.literalNumber;
};

/** Adună mesajele A2UI ale unui stream; `push` întoarce suprafața când backendul cere randarea. */
export function createA2uiProcessor() {
  const surfaces = new Map<string, Map<string, WireComponent>>();

  function resolve(surfaceId: string, rootId: string, catalogId?: string): ResolvedSurface | null {
    const comps = surfaces.get(surfaceId);
    const root = comps?.get(rootId);
    if (!comps || !root) return null;
    const [type, body] = Object.entries(root)[0] ?? [];
    if (!type || !body) return null;

    // catalogul atelierului: o singură componentă, cu proprietăți text și acțiuni cu nume simple
    if (catalogId === WORKSHOP_CATALOG_ID) {
      if (!AGENT_COMPONENTS.includes(type as A2UICatalogName)) return null;
      const props: Record<string, string> = {};
      const actions: Record<string, string> = {};
      for (const [key, value] of Object.entries(body)) {
        const text = literal(value);
        const name = (value as { name?: unknown } | null)?.name;
        if (typeof text === 'string') props[key] = text;
        else if (typeof name === 'string' && ACTION_NAME.test(name)) actions[key] = name;
      }
      return { kind: 'catalog', surfaceId, component: type as A2UICatalogName, props, actions };
    }

    // catalogul standard: parcurgem arborele și păstrăm textele și butoanele
    const texts: string[] = [];
    const buttons: WireButton[] = [];
    const textOf = (id: unknown) => {
      const t = typeof id === 'string' ? literal((comps.get(id)?.Text as { text?: unknown } | undefined)?.text) : undefined;
      return typeof t === 'string' ? t : '';
    };
    const walk = (id: string, depth = 0) => {
      const c = comps.get(id);
      if (!c || depth > 8) return;
      const [t, b] = Object.entries(c)[0] ?? [];
      if (t === 'Text') texts.push(textOf(id));
      else if (t === 'Button') {
        const action = b.action as { name?: unknown; context?: { key: string; value: unknown }[] } | undefined;
        if (typeof action?.name !== 'string' || !ACTION_NAME.test(action.name)) return;
        const context: Record<string, unknown> = {};
        for (const entry of action.context ?? []) context[entry.key] = literal(entry.value);
        buttons.push({ name: action.name, label: textOf(b.child), primary: b.primary === true, context });
      } else if (t === 'Column' || t === 'Row' || t === 'List' || t === 'Card') {
        const children = (b.children as { explicitList?: unknown } | undefined)?.explicitList ?? (b.child ? [b.child] : []);
        if (Array.isArray(children)) children.forEach((child) => typeof child === 'string' && walk(child, depth + 1));
      }
    };
    walk(rootId);
    if (!buttons.length) return null;
    return { kind: 'confirmation', surfaceId, message: texts.filter(Boolean).join(' '), buttons };
  }

  return {
    push(message: unknown): ResolvedSurface | null {
      if (!message || typeof message !== 'object') return null;
      const m = message as A2UIWireMessage;
      if (m.surfaceUpdate && typeof m.surfaceUpdate.surfaceId === 'string' && Array.isArray(m.surfaceUpdate.components)) {
        const comps = surfaces.get(m.surfaceUpdate.surfaceId) ?? new Map<string, WireComponent>();
        for (const c of m.surfaceUpdate.components) if (c && typeof c.id === 'string' && c.component && typeof c.component === 'object') comps.set(c.id, c.component);
        surfaces.set(m.surfaceUpdate.surfaceId, comps);
      }
      if (m.deleteSurface) surfaces.delete(m.deleteSurface.surfaceId);
      if (m.beginRendering && typeof m.beginRendering.surfaceId === 'string') return resolve(m.beginRendering.surfaceId, m.beginRendering.root, m.beginRendering.catalogId);
      return null;
    },
  };
}
