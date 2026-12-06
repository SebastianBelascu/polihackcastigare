// Mărunțișuri comune tab-urilor de back office.

import type { NamedBlob, OrderStage } from '../../contract/snapshot';
import { handleError } from '../../state/actions';

export const STAGE: Record<OrderStage, { label: string; pill: string }> = {
  to_confirm: { label: 'De confirmat', pill: 'pill-warn' },
  in_work: { label: 'Confirmată, în lucru', pill: 'pill-ok' },
  production: { label: 'În producție', pill: 'pill-ok' },
  rejected: { label: 'Refuzată', pill: 'pill-error' },
};

export const roDate = (iso: string | null | undefined, withTime = false) =>
  iso ? new Date(iso).toLocaleString('ro-RO', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }) : '—';

export const sheets = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1).replace('.', ',')} ${n === 1 ? 'placă' : 'plăci'}`;

/** Salvează un fișier primit de la server cu numele lui. */
export async function save(get: () => Promise<NamedBlob>, fallback = 'Fișierul nu s-a descărcat.') {
  try {
    const { name, blob } = await get();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (e) {
    handleError(e, fallback);
  }
}
