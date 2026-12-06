// "Baza de date" a atelierului, simulată. Când există backend, vine din API.

export interface FurnitureTemplate {
  id: string;
  name: string;
  keywords: string[]; // după ce recunoaște agentul de design cererea
  w: number;
  d: number;
  h: number;
  doors: number; // uși / sertare pe front, pentru feronerie
  drawers: number;
  shelves: number;
  minW: number;
  maxW: number;
}

export const TEMPLATES: FurnitureTemplate[] = [
  { id: 'dulap-110', name: 'Dulap 110×220', keywords: ['dulap', 'sifonier', 'garderob'], w: 1100, d: 600, h: 2200, doors: 2, drawers: 0, shelves: 4, minW: 800, maxW: 1600 },
  { id: 'dulap-150', name: 'Dulap 150×200', keywords: ['dulap mare', 'sifonier mare', 'dressing'], w: 1500, d: 600, h: 2000, doors: 3, drawers: 2, shelves: 4, minW: 1200, maxW: 2400 },
  { id: 'birou', name: 'Birou', keywords: ['birou', 'masa de lucru', 'masă de lucru'], w: 1400, d: 700, h: 750, doors: 0, drawers: 3, shelves: 0, minW: 1000, maxW: 1800 },
  { id: 'pat', name: 'Pat dublu', keywords: ['pat'], w: 1600, d: 2050, h: 450, doors: 0, drawers: 2, shelves: 0, minW: 900, maxW: 1800 },
  { id: 'comoda', name: 'Comodă', keywords: ['comod', 'sertare'], w: 1000, d: 450, h: 850, doors: 0, drawers: 4, shelves: 0, minW: 600, maxW: 1600 },
  { id: 'biblioteca', name: 'Bibliotecă', keywords: ['bibliotec', 'raft', 'etajer'], w: 900, d: 350, h: 2000, doors: 0, drawers: 0, shelves: 5, minW: 600, maxW: 1400 },
  { id: 'noptiera', name: 'Noptieră', keywords: ['noptier'], w: 500, d: 400, h: 500, doors: 0, drawers: 2, shelves: 0, minW: 400, maxW: 700 },
];

export interface Material {
  id: string;
  name: string;
  pricePerM2: number; // lei
  stockM2: number;
  leadDays: number; // termen de la furnizor când nu e pe stoc
  colors: { id: string; name: string; hex: string }[];
}

export const MATERIALS: Material[] = [
  {
    id: 'pal', name: 'PAL melaminat 18 mm', pricePerM2: 95, stockM2: 40, leadDays: 4,
    colors: [
      { id: 'alb', name: 'Alb mat', hex: '#ECECE7' },
      { id: 'stejar-sonoma', name: 'Stejar Sonoma', hex: '#C49A62' },
      { id: 'antracit', name: 'Antracit', hex: '#45484C' },
    ],
  },
  {
    id: 'mdf', name: 'MDF vopsit 18 mm', pricePerM2: 210, stockM2: 6, leadDays: 6,
    colors: [
      { id: 'alb-lucios', name: 'Alb lucios', hex: '#F6F6F2' },
      { id: 'salvie', name: 'Verde salvie', hex: '#9AAA8E' },
      { id: 'bleumarin', name: 'Bleumarin', hex: '#2E3A55' },
    ],
  },
  {
    id: 'stejar', name: 'Stejar masiv 20 mm', pricePerM2: 620, stockM2: 3, leadDays: 12,
    colors: [
      { id: 'natur', name: 'Natur uleiat', hex: '#B8864B' },
      { id: 'afumat', name: 'Afumat', hex: '#7A5A3A' },
    ],
  },
];

export const HANDLES = [
  { id: 'push', name: 'Fără mâner (push)', price: 28 },
  { id: 'bara', name: 'Mâner bară inox', price: 22 },
  { id: 'profil', name: 'Profil aluminiu', price: 35 },
];

// Cerințele de business ale firmei, din DB (de pe whiteboard).
export const BUSINESS_RULES = {
  margin: 0.25, // marja de profit așteptată
  maxDiscount: 0.1, // discount maxim acceptat
  labourPerPanel: 18, // lei / piesă debitată + cant
  edgeBandingPerM: 4.5, // lei / metru de cant
  hingePrice: 9,
  slidePrice: 42,
  transportBase: 250,
  transportPerM3: 60,
  workshopDays: 7, // zile de producție
};

export const HARDWARE_STOCK = { balamale: 120, glisiere: 14, manere: 60 };

export function materialById(id: string) {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS[0];
}

export function colorHex(materialId: string, colorId: string) {
  const m = materialById(materialId);
  return (m.colors.find((c) => c.id === colorId) ?? m.colors[0]).hex;
}

export function templateById(id: string) {
  return TEMPLATES.find((t) => t.id === id);
}
