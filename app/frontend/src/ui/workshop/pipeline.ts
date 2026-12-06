// Unde e o comandă în atelier, cât mai are până la termen și ce o ține pe loc.
// Totul se calculează din comanda primită de la server; nimic nu se salvează aici.

import type { Order, OrderStatus } from '../../contract/snapshot';
import { useEffect, useState } from 'react';
import { api } from '../../api';

export type Lane = 'confirm' | 'payment' | 'tech' | 'ready' | 'production' | 'done' | 'rejected';

export const LANES: { id: Lane; label: string; hint: string }[] = [
  { id: 'confirm', label: 'De confirmat', hint: 'Clientul a acceptat oferta; firma confirmă termenul.' },
  { id: 'payment', label: 'Avans', hint: 'Așteaptă avansul clientului.' },
  { id: 'tech', label: 'Documentație', hint: 'Liste, debitare și verificarea tehnică.' },
  { id: 'ready', label: 'Gata de producție', hint: 'Aprobată tehnic; se pornește când sunt plăcile.' },
  { id: 'production', label: 'În producție', hint: 'În hală.' },
  { id: 'done', label: 'Livrate', hint: 'Predate clientului.' },
];

export const STATUS: Record<OrderStatus, string> = {
  awaiting_payment: 'Așteaptă avansul',
  paid: 'Plătită',
  documentation: 'Documentație în lucru',
  technical_review: 'De verificat',
  approved: 'Aprobată',
  in_production: 'În producție',
  delivered: 'Livrată',
  rejected: 'Refuzată de firmă',
};

export function laneOf(o: Order): Lane {
  if (o.status === 'rejected' || o.company_review?.decision === 'rejected') return 'rejected';
  if (o.status === 'delivered') return 'done';
  if (o.status === 'in_production' || o.production_authorized) return 'production';
  if (api.reviewOrder && !o.company_review) return 'confirm';
  if (o.status === 'awaiting_payment') return 'payment';
  if (o.status === 'approved') return 'ready';
  return 'tech';
}

/** UUID-urile backendului real sunt lungi: primele 8 caractere ajung pentru identificare. */
export const shortId = (id: string) => (id.length > 12 ? id.slice(0, 8) : id);

export const clientName = (o: Order) => o.client.company_name || o.client.name || 'Client';

const DAY = 86_400_000;

/** Zile până la termenul promis (negativ = întârziat); null dacă nu e promis un termen. */
export function daysLeft(o: Order, now = Date.now()): number | null {
  const d = o.company_review?.delivery_date;
  if (!d) return null;
  const end = new Date(`${d}T23:59:59`).getTime();
  return Math.ceil((end - now) / DAY) - 1;
}

export type DueTone = 'late' | 'soon' | 'ok' | 'none';

export function due(o: Order, now = Date.now()): { tone: DueTone; label: string; days: number | null } {
  const lane = laneOf(o);
  const days = daysLeft(o, now);
  if (days == null || lane === 'done' || lane === 'rejected') return { tone: 'none', label: '', days };
  if (days < 0) return { tone: 'late', label: `întârziată ${-days} ${-days === 1 ? 'zi' : 'zile'}`, days };
  if (days === 0) return { tone: 'late', label: 'termen azi', days };
  if (days <= 3) return { tone: 'soon', label: days === 1 ? 'termen mâine' : `termen în ${days} zile`, days };
  return { tone: 'ok', label: `termen ${new Date(o.company_review!.delivery_date!).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short' })}`, days };
}

export const openBlockers = (o: Order) => o.documentation.blockers.filter((b) => b.severity === 'blocking' && !b.resolved).length;
export const missingSheets = (o: Order) => o.materials.reduce((s, m) => s + Math.max(0, m.missing), 0);

/** Ce ține comanda pe loc, scurt, pentru card. */
export function flags(o: Order): { label: string; tone: 'warn' | 'error' }[] {
  const lane = laneOf(o);
  if (lane === 'done' || lane === 'rejected' || lane === 'production') return [];
  const out: { label: string; tone: 'warn' | 'error' }[] = [];
  const b = openBlockers(o);
  if (b) out.push({ label: `${b} ${b === 1 ? 'blocaj' : 'blocaje'}`, tone: 'error' });
  const m = missingSheets(o);
  if (m) out.push({ label: `lipsesc ${m} ${m === 1 ? 'placă' : 'plăci'}`, tone: 'warn' });
  if (o.procurement?.status === 'proposed') out.push({ label: 'aprovizionare de aprobat', tone: 'warn' });
  return out;
}

/** Pasul următor, în cuvintele atelierului. */
export function nextStep(o: Order): string {
  switch (laneOf(o)) {
    case 'confirm':
      return 'Confirmă termenul';
    case 'payment':
      return 'Înregistrează avansul';
    case 'tech':
      if (openBlockers(o)) return 'Verifică blocajele';
      if (o.status === 'technical_review') return 'Aprobă tehnic';
      return 'Se generează documentația';
    case 'ready':
      if (missingSheets(o)) return 'Comandă plăcile lipsă';
      if (o.payment.status !== 'confirmed') return 'Așteaptă avansul';
      return 'Pornește producția';
    case 'production':
      return 'În lucru';
    default:
      return '';
  }
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Caută în număr, titlu, client, oraș, telefon, email; fără diacritice. */
export function matches(o: Order, q: string) {
  if (!q.trim()) return true;
  const hay = fold([o.id, o.title, o.client.name, o.client.company_name, o.client.cui, o.client.city, o.client.phone, o.client.email].filter(Boolean).join(' '));
  return fold(q)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export { fold };

/** Ora curentă, reîmprospătată pe minut: termenele se recalculează fără reîncărcare. */
export function useNow(ms = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
