// Modelul de date comun frontend ↔ agenți.
// Toate distanțele sunt în milimetri. Planul podelei e X/Z (Y în sus, ca în Three.js),
// cu originea în primul vârf al camerei.

export type Vec2 = [number, number];

export type OpeningType = 'door' | 'window';

export interface Opening {
  id: string;
  type: OpeningType;
  wall: number; // indexul peretelui: segmentul vertices[wall] -> vertices[wall + 1]
  offset: number; // de la începutul peretelui până la marginea golului
  width: number;
  height: number;
  sill?: number; // doar ferestre: înălțimea parapetului
  swing?: 'in-left' | 'in-right'; // doar uși
}

export interface Room {
  shape: 'rect' | 'L';
  height: number;
  vertices: Vec2[]; // poligon axis-aligned, sens trigonometric
  openings: Opening[];
  confirmed: boolean; // userul a confirmat dimensiunile (agentul nu le inventează)
}

export type Rotation = 0 | 90 | 180 | 270;

export interface FurnitureModule {
  id: string;
  templateId: string;
  name: string;
  x: number; // centrul modulului pe podea
  z: number;
  w: number; // lățime (pe axa frontului)
  d: number; // adâncime
  h: number;
  rot: Rotation; // 0 = frontul spre +Z
}

export interface DesignOptions {
  material: string; // id din catalog
  color: string; // id din catalog
  handles: string;
  budget: number; // lei
}

export type Thread = 'client' | 'atelier';

export interface ChatMessage {
  id: string;
  thread: Thread;
  role: 'user' | 'agent';
  agent?: AgentName;
  text: string;
  pending?: boolean;
  surfaceId?: string; // mesajul e un formular A2UI
}

export type AgentName = 'vision' | 'design' | 'supply' | 'offer' | 'docs' | 'supplier';

export type OrderStatus =
  | 'platita'
  | 'documentatie'
  | 'asteapta-materiale'
  | 'acceptata'
  | 'productie'
  | 'livrare';

export interface Order {
  id: string;
  createdAt: number;
  client: { name: string; street: string; city: string; phone: string };
  modules: FurnitureModule[];
  options: DesignOptions;
  total: number;
  deliveryDays: number;
  status: OrderStatus;
  documents: GeneratedDoc[];
}

export interface GeneratedDoc {
  id: string;
  name: string;
  kind: 'csv' | 'gcode' | 'txt';
  content: string;
}
