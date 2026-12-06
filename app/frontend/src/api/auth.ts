// Autentificarea pe backendul real: login Supabase cu email și parolă, direct pe REST-ul Supabase Auth
// (fără SDK). Backendul verifică JWT-ul și ia rolurile din baza lui (GET /me).
// Pe mock nu se folosește.

import { config } from '../config';

interface Stored {
  access_token: string;
  refresh_token: string;
  expires_at: number; // secunde unix
  email: string;
}

const KEY = 'cota.auth';

function load(): Stored | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}

let current: Stored | null = load();
let refreshing: Promise<Stored | null> | null = null;

function save(s: Stored | null) {
  current = s;
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

/** Mesajele Supabase Auth, pe românește. */
function authError(j: Record<string, unknown>, fallback: string): Error {
  const msg = String(j?.error_description ?? j?.msg ?? j?.message ?? '');
  if (/invalid login credentials/i.test(msg)) return new Error('Email sau parolă greșită.');
  if (/email not confirmed/i.test(msg)) return new Error('Contul nu e confirmat încă. Verifică emailul.');
  if (/already registered|already exists/i.test(msg)) return new Error('Există deja un cont cu emailul ăsta. Intră în cont.');
  if (/password should be at least|weak password|password is too short/i.test(msg)) return new Error('Parola e prea scurtă: minimum 6 caractere.');
  if (/rate limit|too many/i.test(msg)) return new Error('Prea multe încercări. Mai încearcă peste câteva minute.');
  if (/signups? not allowed|signup is disabled/i.test(msg)) return new Error('Înregistrarea e oprită pe proiect. Cere un cont de la atelier.');
  if (/invalid.*email|email.*invalid/i.test(msg)) return new Error('Adresa de email nu e validă.');
  return new Error(msg || fallback);
}

function toStored(j: Record<string, any>, email?: string): Stored {
  return {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Number(j.expires_at) || Math.floor(Date.now() / 1000) + (Number(j.expires_in) || 3600),
    email: j.user?.email ?? email ?? current?.email ?? '',
  };
}

async function tokenRequest(grant: 'password' | 'refresh_token', body: Record<string, string>): Promise<Stored> {
  const res = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw authError(j, 'Autentificarea a eșuat.');
  return toStored(j, body.email);
}

/** Linkul de confirmare din email aduce sesiunea în adresă (#access_token=…). O preluăm și curățăm adresa. */
let linkError: string | null = null;
function takeSessionFromUrl() {
  if (typeof location === 'undefined' || !location.hash) return;
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('access_token') && h.get('refresh_token')) {
    let email = '';
    try {
      email = JSON.parse(atob(h.get('access_token')!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email ?? '';
    } catch {
      /* fără email în token */
    }
    save(toStored(Object.fromEntries(h), email));
  } else if (h.get('error_description') || h.get('error')) {
    const d = h.get('error_description') ?? h.get('error') ?? '';
    linkError = /expired|invalid/i.test(d) ? 'Linkul de confirmare a expirat sau a fost deja folosit. Intră în cont sau cere altul.' : d;
  } else return;
  history.replaceState(null, '', location.pathname + location.search);
}
takeSessionFromUrl();

export const auth = {
  /** Login Supabase configurat (URL + cheia publică). */
  get configured() {
    return !!(config.supabaseUrl && config.supabaseAnonKey);
  },
  /** Token static din .env: nu mai e nevoie de login. */
  get staticToken() {
    return !!config.token;
  },
  get email() {
    return current?.email ?? null;
  },
  get signedIn() {
    return !!config.token || !!current;
  },

  /** Eroarea venită dintr-un link de confirmare stricat, o singură dată. */
  takeLinkError() {
    const e = linkError;
    linkError = null;
    return e;
  },

  async signIn(email: string, password: string) {
    save(await tokenRequest('password', { email: email.trim(), password }));
  },

  /**
   * Cont nou. Dacă proiectul confirmă automat, intră direct ('signed_in');
   * altfel Supabase trimite un email de confirmare ('confirm_email').
   */
  async signUp(email: string, password: string): Promise<'signed_in' | 'confirm_email'> {
    const redirect = encodeURIComponent(location.origin + location.pathname);
    const res = await fetch(`${config.supabaseUrl}/auth/v1/signup?redirect_to=${redirect}`, {
      method: 'POST',
      headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw authError(j, 'Înregistrarea a eșuat.');
    if (j.access_token) {
      save(toStored(j, email.trim()));
      return 'signed_in';
    }
    // Supabase ascunde conturile existente: răspunde cu un user fără identități.
    if (Array.isArray(j.identities) && j.identities.length === 0) throw new Error('Există deja un cont cu emailul ăsta. Intră în cont.');
    return 'confirm_email';
  },

  signOut() {
    const token = current?.access_token;
    save(null);
    if (token && auth.configured)
      void fetch(`${config.supabaseUrl}/auth/v1/logout`, { method: 'POST', headers: { apikey: config.supabaseAnonKey, Authorization: `Bearer ${token}` } }).catch(() => undefined);
  },

  /** Tokenul curent, reîmprospătat dacă expiră în mai puțin de un minut. */
  async accessToken(): Promise<string | null> {
    if (config.token) return config.token;
    if (!current) return null;
    if (current.expires_at - 60 > Date.now() / 1000) return current.access_token;
    refreshing ??= tokenRequest('refresh_token', { refresh_token: current.refresh_token })
      .then((s) => (save(s), s))
      .catch(() => (save(null), null))
      .finally(() => (refreshing = null));
    return (await refreshing)?.access_token ?? null;
  },
};
