// Singurul loc unde se traduce ce trimite backendul ca A2UI în tipurile frontendului.
// Dacă echipa adoptă formatul oficial A2UI (surfaceUpdate / dataModelUpdate / beginRendering),
// traducerea se scrie aici; restul aplicației nu se schimbă.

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
