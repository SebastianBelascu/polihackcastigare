// Ce poate face backendul conectat. UI-ul ascunde ce nu e suportat, în loc să arate butoane care dau eroare.
// Mock-ul și contractul complet au tot; backendul lui Dani are doar ce are rută azi
// (context/BACKEND-DANI-vs-FRONTEND.md). Când apare o rută, se pornește din .env.local.

import { config } from '../config';

export interface Capabilities {
  /** Tragerea corpului în scenă (PATCH cu position_mm). */
  move: boolean;
  /** „Rotește 90°” (PATCH cu rotation_rad). */
  rotate: boolean;
  /** Cameră în L (contur poligonal); altfel doar dreptunghi. */
  roomShapes: boolean;
  /** Uși și ferestre în cameră. */
  openings: boolean;
  /** Reconstrucția camerei din poze. */
  reconstruction: boolean;
  /** Stocul de plăci și aprovizionarea propusă de agent. */
  inventory: boolean;
  /** Butonul de plată simulată. */
  demoPayment: boolean;
  /** Prețul se recalculează singur după fiecare modificare (în backendul real, estimarea consumă AI). */
  autoEstimate: boolean;
  /** Costurile interne și marja în atelier. */
  internalCosts: boolean;
}

const all: Capabilities = {
  move: true,
  rotate: true,
  roomShapes: true,
  openings: true,
  reconstruction: true,
  inventory: true,
  demoPayment: true,
  autoEstimate: true,
  internalCosts: true,
};

// Backendul dani validează camere poligonale, uși/ferestre și rotirea pe verticală.
const dani: Capabilities = {
  move: true,
  rotate: true,
  roomShapes: true,
  openings: true,
  reconstruction: false,
  inventory: false,
  demoPayment: config.capFlags.demoPayment,
  autoEstimate: false,
  internalCosts: false,
};

export const capabilities: Capabilities = config.apiKind === 'dani' ? dani : all;
