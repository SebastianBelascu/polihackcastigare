// Camera în backendul simulat: confirmarea cotelor și „reconstrucția” din poze (job cu status real).

import type { RoomGeometry } from '../contract/snapshot';
import { ApiError } from '../api/backend';
import { config } from '../config';
import { save, type ProjectRow } from './db';
import { validateList } from './domain';
import { rectOutline } from '../lib/room';

export function checkGeometry(g: RoomGeometry | undefined | null): asserts g is RoomGeometry {
  const bad = (message: string) => new ApiError(422, { code: 'INVALID_ROOM', message });
  if (!g || !Array.isArray(g.outline_mm) || g.outline_mm.length < 3) throw bad('Conturul camerei lipsește.');
  const xs = g.outline_mm.map((v) => v[0]);
  const zs = g.outline_mm.map((v) => v[1]);
  const w = Math.max(...xs) - Math.min(...xs);
  const l = Math.max(...zs) - Math.min(...zs);
  if (w < 1500 || l < 1500) throw bad('Camera pare prea mică: fiecare latură trebuie să aibă cel puțin 150 cm.');
  if (w > 15000 || l > 15000) throw bad('Camera pare prea mare: verifică dacă ai scris cotele în centimetri.');
  if (g.height_mm < 2000 || g.height_mm > 4500) throw bad('Înălțimea camerei trebuie să fie între 200 și 450 cm.');
}

export function confirmRoomGeometry(p: ProjectRow, g: RoomGeometry) {
  checkGeometry(g);
  p.room = { ...p.room, geometry: structuredClone(g), measurements_status: 'confirmed' };
  if (p.furniture.length) {
    p.validation = validateList(p, p.furniture);
    p.estimate = { ...p.estimate, status: 'stale' };
  }
  save();
}

/** Simulare: după poze, estimăm o cameră dreptunghiulară cu o ușă și o fereastră. Cotele rămân neconfirmate. */
export function startReconstruction(p: ProjectRow, onChange: () => void) {
  const t = (ms: number) => ms * Math.max(config.mockSpeed, 0.05);
  p.room.reconstruction = { status: 'queued', progress: null, message: 'În așteptare' };
  save();
  onChange();
  setTimeout(() => {
    p.room.reconstruction = { status: 'running', progress: 0.15, message: 'Caut pereții și colțurile' };
    save();
    onChange();
  }, t(700));
  setTimeout(() => {
    p.room.reconstruction = { status: 'running', progress: 0.6, message: 'Măsor ușa și fereastra' };
    save();
    onChange();
  }, t(1800));
  setTimeout(() => {
    const photos = p.room.assets?.filter((a) => a.kind === 'photo').length ?? 0;
    p.room.reconstruction = { status: 'ready', progress: 1, message: `Estimare din ${photos} ${photos === 1 ? 'poză' : 'poze'}. Verifică și corectează cotele.` };
    if (p.room.measurements_status !== 'confirmed') {
      p.room.geometry = {
        outline_mm: rectOutline(3600, 4200),
        height_mm: 2600,
        openings: [
          { id: 'door_room', type: 'door', wall_index: 2, offset_mm: 400, width_mm: 900, height_mm: 2100 },
          { id: 'window_1', type: 'window', wall_index: 3, offset_mm: 1400, width_mm: 1300, height_mm: 1400, sill_mm: 900 },
        ],
      };
      p.room.measurements_status = 'unconfirmed';
    }
    save();
    onChange();
  }, t(3200));
}
