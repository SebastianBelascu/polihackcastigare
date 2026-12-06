// Catalogul de componente și accesorii (mânere, sticlă, oglinzi, aparate), încărcat o dată.

import { useEffect, useState } from 'react';
import { api } from '../api';
import type { CatalogParts } from '../contract/snapshot';

let cache: Promise<CatalogParts> | null = null;

export function loadCatalogParts(): Promise<CatalogParts> | null {
  if (!api.catalogParts) return null;
  cache ??= api.catalogParts().catch((e) => {
    cache = null; // o eroare de rețea nu rămâne în cache
    throw e;
  });
  return cache;
}

/** Catalogul activ; null cât se încarcă sau dacă backendul nu are catalog. */
export function useCatalogParts(): CatalogParts | null {
  const [parts, setParts] = useState<CatalogParts | null>(null);
  useEffect(() => {
    let alive = true;
    loadCatalogParts()?.then((p) => alive && setParts(p)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return parts;
}

/** Corpurile al căror blat se poate rotunji la capătul deschis (ca ROUNDABLE din backend). */
export const ROUNDABLE = new Set(['nightstand', 'dresser', 'desk', 'bookcase', 'tv_unit', 'kitchen']);

export const lei = (minor: number) => `${(minor / 100).toLocaleString('ro-RO', { maximumFractionDigits: 2 })} lei`;
