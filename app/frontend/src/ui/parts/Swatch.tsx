import { useMemo } from 'react';
import type { Material } from '../../contract/snapshot';
import { woodCanvas } from '../../three/textures';

const cache = new Map<string, string>();

export function swatchUrl(m: Material) {
  if (m.texture_url) return m.texture_url;
  let u = cache.get(m.id);
  if (!u) {
    u = woodCanvas(m.color_hex, m.texture !== 'wood', 160).toDataURL();
    cache.set(m.id, u);
  }
  return u;
}

export function Swatch({ m, size = 'md' }: { m: Material; size?: 'sm' | 'md' }) {
  const url = useMemo(() => swatchUrl(m), [m]);
  return <i className={`swatch swatch--${size}`} style={{ backgroundImage: `url(${url})` }} aria-hidden />;
}
