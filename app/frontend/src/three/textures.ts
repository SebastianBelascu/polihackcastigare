// Materialele scenei: din catalog (culoare + tip de textură). Dacă backendul trimite
// texture_url, se folosește poza reală; altfel generăm o textură de lemn/vopsea în canvas.

import * as THREE from 'three';
import type { Material } from '../contract/snapshot';

function rand(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function shade(hex: string, k: number) {
  const c = new THREE.Color(hex);
  c.offsetHSL(0, 0, k);
  return `#${c.getHexString()}`;
}

export function woodCanvas(base: string, flat: boolean, size = 512, planks = 0) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);
  const r = rand(7);
  if (flat) {
    for (let i = 0; i < size * 18; i++) {
      g.fillStyle = `rgba(0,0,0,${r() * 0.03})`;
      g.fillRect(r() * size, r() * size, 1, 1);
    }
    return c;
  }
  const dark = shade(base, -0.12);
  const light = shade(base, 0.08);
  for (let i = 0; i < 170; i++) {
    const y0 = r() * size;
    const amp = 2 + r() * 6;
    const freq = 0.004 + r() * 0.01;
    const phase = r() * 10;
    g.strokeStyle = r() > 0.5 ? dark : light;
    g.globalAlpha = 0.08 + r() * 0.22;
    g.lineWidth = 0.6 + r() * 2.2;
    g.beginPath();
    for (let x = 0; x <= size; x += 6) {
      const y = y0 + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 3.1) * amp * 0.25;
      if (x) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
  g.globalAlpha = 1;
  if (planks) {
    g.fillStyle = 'rgba(60,40,20,.22)';
    for (let y = 0; y < size; y += size / planks) g.fillRect(0, y, size, 2);
  }
  return c;
}

const texCache = new Map<string, THREE.Texture>();
const matCache = new Map<string, THREE.MeshStandardMaterial>();

/** Albastru pastel pentru locul rezervat aparatelor (frigider, cuptor, plită...). */
export const APPLIANCE_HEX = '#A9C8E8';
const loader = new THREE.TextureLoader();

function textureFor(m: Material, vertical: boolean) {
  const key = `${m.id}:${vertical ? 'v' : 'h'}`;
  let t = texCache.get(key);
  if (!t) {
    t = m.texture_url ? loader.load(m.texture_url) : new THREE.CanvasTexture(woodCanvas(m.color_hex, m.texture !== 'wood'));
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    if (vertical) t.rotation = Math.PI / 2;
    texCache.set(key, t);
  }
  return t;
}

export type Variant = 'normal' | 'selected' | 'issue' | 'ghost';

/** Material Three.js pentru un material din catalog. Cache după id, orientarea fibrei și variantă. */
/** Piese care nu sunt din placă: aparat (mat, albastru pastel), sticlă, oglindă, feronerie. */
export function partMaterial(kind: 'appliance' | 'glass' | 'mirror' | 'hardware', variant: Variant): THREE.MeshStandardMaterial {
  const key = `part:${kind}:${variant}`;
  let mat = matCache.get(key);
  if (mat) return mat;
  if (kind === 'glass') {
    mat = new THREE.MeshPhysicalMaterial({ color: '#CFE3E8', roughness: 0.05, metalness: 0, transmission: 0.6, transparent: true, opacity: 0.38, depthWrite: false });
  } else if (kind === 'mirror') {
    mat = new THREE.MeshStandardMaterial({ color: '#E3E9EC', metalness: 1, roughness: 0.05 });
  } else if (kind === 'hardware') {
    mat = new THREE.MeshStandardMaterial({ color: '#3A3A38', metalness: 0.8, roughness: 0.3 });
  } else {
    mat = new THREE.MeshStandardMaterial({ color: APPLIANCE_HEX, roughness: 0.9, metalness: 0 });
  }
  applyVariant(mat, variant);
  matCache.set(key, mat);
  return mat;
}

function applyVariant(mat: THREE.MeshStandardMaterial, variant: Variant) {
  if (variant === 'selected') {
    mat.emissive = new THREE.Color('#23413A');
    mat.emissiveIntensity = 0.32;
  } else if (variant === 'issue') {
    mat.emissive = new THREE.Color('#B3261E');
    mat.emissiveIntensity = 0.35;
  } else if (variant === 'ghost') {
    mat.transparent = true;
    mat.opacity = 0.12;
    mat.depthWrite = false;
  }
}

export function meshMaterial(m: Material | undefined, vertical: boolean, variant: Variant): THREE.MeshStandardMaterial {
  const id = m?.id ?? 'unknown';
  const key = `${id}:${vertical}:${variant}`;
  let mat = matCache.get(key);
  if (mat) return mat;
  if (!m || m.texture === 'metal') {
    mat = new THREE.MeshStandardMaterial({ color: m?.color_hex ?? '#888', metalness: 0.6, roughness: 0.35 });
  } else {
    mat = new THREE.MeshStandardMaterial({ map: textureFor(m, vertical), roughness: m.texture === 'wood' ? 0.55 : 0.62 });
  }
  applyVariant(mat, variant);
  matCache.set(key, mat);
  return mat;
}

let floorTex: THREE.Texture | null = null;
export function parquet() {
  if (!floorTex) {
    floorTex = new THREE.CanvasTexture(woodCanvas('#CDB494', false, 1024, 8));
    floorTex.colorSpace = THREE.SRGBColorSpace;
    floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(0.5, 0.5);
  }
  return floorTex;
}
