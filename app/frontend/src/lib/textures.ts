// Pozele texturilor de material. Pune fișierul în src/assets/textures/ cu numele codului
// din catalog (ex. pal_white.jpg, pal_oak.webp, hdf_back.png) și apare singur în mostre
// și în scena 3D. Fără poză, rămâne textura generată din culoarea materialului.

import type { Material } from '../contract/snapshot';

const files = import.meta.glob('../assets/textures/*.{jpg,jpeg,png,webp,avif}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

const byCode = new Map<string, string>();
for (const [path, url] of Object.entries(files)) {
  const name = path.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase();
  byCode.set(name, url);
}

export function textureFor(code: string | undefined | null): string | null {
  return code ? (byCode.get(code.toLowerCase()) ?? null) : null;
}

/** Completează texture_url din pozele locale, dacă backendul nu trimite unul. */
export function withTexture(m: Material): Material {
  if (m.texture_url) return m;
  const url = textureFor(m.code ?? m.id);
  return url ? { ...m, texture_url: url } : m;
}
