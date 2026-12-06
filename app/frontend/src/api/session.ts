// Cine folosește aplicația acum.
//
// Pe mock, comutatorul Client / Atelier e doar pentru demo și pleacă în headerul X-Demo-Role.
// Pe backendul real, identitatea vine din JWT (auth.ts) și rolurile din GET /me; comutatorul
// apare doar pentru conturile de atelier. Autorizarea o face oricum backendul (FRONTEND.md §3.2).

import { config } from '../config';
import { auth } from './auth';

export type Role = 'client' | 'staff';

let role: Role = (localStorage.getItem('cota.role') as Role | null) ?? 'client';
/** Rolurile primite de la backend (GET /me). Pe mock: ambele. */
let allowed: Role[] = ['client', 'staff'];
/** Administrator (poate edita catalogul). Pe mock: da. */
let admin = config.apiKind !== 'dani';

export const session = {
  get role() {
    return role;
  },
  get allowedRoles() {
    return allowed;
  },
  get admin() {
    return admin;
  },
  setAdmin(v: boolean) {
    admin = v;
  },
  setRole(r: Role) {
    if (!allowed.includes(r)) return;
    role = r;
    localStorage.setItem('cota.role', r);
  },
  /** Setat după GET /me pe backendul real. */
  setAllowed(roles: Role[]) {
    allowed = roles.length ? roles : ['client'];
    if (!allowed.includes(role)) role = allowed.includes('staff') ? 'staff' : 'client';
  },
  async headers(): Promise<Record<string, string>> {
    const h: Record<string, string> = {};
    // headerul de demo doar pentru contractul propus; backendul lui Dani îl respinge la CORS
    if (config.apiKind !== 'dani') h['X-Demo-Role'] = role;
    const token = await auth.accessToken();
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  },
};
