// Cine folosește aplicația acum. Comutatorul Client / Atelier e doar pentru demo:
// autorizarea reală o face backendul (FRONTEND.md §3.2), frontendul doar ascunde ce nu e permis.

import { config } from '../config';

export type Role = 'client' | 'staff';

let role: Role = (localStorage.getItem('cota.role') as Role | null) ?? 'client';

export const session = {
  get role() {
    return role;
  },
  setRole(r: Role) {
    role = r;
    localStorage.setItem('cota.role', r);
  },
  headers(): Record<string, string> {
    const h: Record<string, string> = { 'X-Demo-Role': role };
    if (config.token) h.Authorization = `Bearer ${config.token}`;
    return h;
  },
};
