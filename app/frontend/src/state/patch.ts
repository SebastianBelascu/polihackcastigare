// JSON Patch (RFC 6902), subsetul add / replace / remove, pentru STATE_DELTA.
// Dacă un patch nu se aplică pe baza curentă, aruncă: apelantul reîncarcă snapshotul autoritativ.

import type { JsonPatchOp } from '../contract/agui';

const unescape = (s: string) => s.replace(/~1/g, '/').replace(/~0/g, '~');

export function applyPatch<T>(doc: T, ops: JsonPatchOp[]): T {
  const root = structuredClone(doc) as unknown as Record<string, unknown>;
  for (const op of ops) {
    if (!op.path.startsWith('/')) throw new Error(`cale invalidă: ${op.path}`);
    const keys = op.path.slice(1).split('/').map(unescape);
    const last = keys.pop()!;
    let target: unknown = root;
    for (const k of keys) {
      if (target === null || typeof target !== 'object') throw new Error(`cale inexistentă: ${op.path}`);
      target = (target as Record<string, unknown>)[k];
    }
    if (target === null || typeof target !== 'object') throw new Error(`cale inexistentă: ${op.path}`);
    if (Array.isArray(target)) {
      const i = last === '-' ? target.length : Number(last);
      if (!Number.isInteger(i) || i < 0 || i > target.length) throw new Error(`index invalid: ${op.path}`);
      if (op.op === 'remove') target.splice(i, 1);
      else if (op.op === 'add') target.splice(i, 0, op.value);
      else target[i] = op.value;
    } else {
      const obj = target as Record<string, unknown>;
      if (op.op === 'remove') delete obj[last];
      else if (op.op === 'replace' && !(last in obj)) throw new Error(`replace pe cheie lipsă: ${op.path}`);
      else obj[last] = op.value;
    }
  }
  return root as unknown as T;
}
