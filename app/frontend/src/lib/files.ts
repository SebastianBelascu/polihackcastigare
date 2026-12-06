// Ce fel de fișier e un document: după nume, după tipul MIME și, la nevoie, după primii octeți
// (un document vechi poate avea numele .csv deși serverul trimite acum .xlsx).

export type FileKind = 'pdf' | 'image' | 'xlsx' | 'csv' | 'dxf' | 'json' | 'glb' | 'text' | 'other';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const BY_EXT: Record<string, FileKind> = {
  pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  xlsx: 'xlsx', csv: 'csv', dxf: 'dxf', json: 'json', glb: 'glb', txt: 'text', md: 'text', gcode: 'text', nc: 'text',
};

const BY_MIME: [RegExp, FileKind][] = [
  [/^application\/pdf/, 'pdf'],
  [/^image\//, 'image'],
  [/spreadsheetml|ms-excel/, 'xlsx'],
  [/^text\/csv/, 'csv'],
  [/dxf/, 'dxf'],
  [/json/, 'json'],
  [/gltf-binary/, 'glb'],
  [/^text\//, 'text'],
];

/** Extensia potrivită unui tip MIME (pentru numele fișierului descărcat). */
export const EXT_OF_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/dxf': 'dxf',
  'text/csv': 'csv',
  [XLSX_MIME]: 'xlsx',
  'application/json': 'json',
  'text/plain': 'txt',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'model/gltf-binary': 'glb',
  'application/zip': 'zip',
};

export const extOf = (name: string) => (/\.([a-z0-9]{2,5})$/i.exec(name)?.[1] ?? '').toLowerCase();

/** Tipul după primii octeți: semnăturile formatelor pe care le producem. */
export function sniff(bytes: Uint8Array): FileKind | null {
  const head = new TextDecoder().decode(bytes.subarray(0, 64));
  if (head.startsWith('%PDF')) return 'pdf';
  if (head.startsWith('glTF')) return 'glb';
  if (bytes[0] === 0x89 && head.slice(1, 4) === 'PNG') return 'image';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'xlsx'; // un ZIP: la noi, doar foile Excel se deschid aici
  if (/^\s*0\s*\r?\n\s*SECTION/.test(head)) return 'dxf';
  return null;
}

const BINARY: FileKind[] = ['pdf', 'xlsx', 'glb'];

/** Tipul real: semnătura octeților, apoi tipul MIME (octet-stream nu spune nimic), apoi extensia.
 * Un format binar pe care octeții nu îl confirmă nu e acel format: un CSV vechi rămâne CSV. */
export function kindOf(name: string, mime: string | undefined, bytes?: Uint8Array): FileKind {
  const sniffed = bytes && sniff(bytes);
  if (sniffed) return sniffed;
  const byMime = mime && !/octet-stream/.test(mime) ? BY_MIME.find(([re]) => re.test(mime))?.[1] : undefined;
  const guess = byMime ?? BY_EXT[extOf(name)] ?? 'other';
  if (bytes?.length && BINARY.includes(guess)) {
    if (bytes.some((b) => b === 0)) return 'other';
    const line = new TextDecoder().decode(bytes).split(/\r?\n/, 1)[0];
    return /[;,].*[;,]/.test(line) ? 'csv' : 'text';
  }
  return guess;
}

/** Numele cu extensia potrivită conținutului real (ex. „lista.csv” care e de fapt .xlsx). */
export function nameFor(name: string, kind: FileKind, mime?: string): string {
  const want = (['xlsx', 'pdf', 'dxf', 'glb', 'csv'] as FileKind[]).includes(kind) ? kind : null;
  const have = extOf(name);
  if (want && have !== want) return `${have ? name.slice(0, -have.length - 1) : name}.${want}`;
  if (!have && mime && EXT_OF_MIME[mime.split(';')[0]]) return `${name}.${EXT_OF_MIME[mime.split(';')[0]]}`;
  return name;
}

export const KIND_LABEL: Record<FileKind, string> = {
  pdf: 'PDF', image: 'Imagine', xlsx: 'Excel', csv: 'CSV', dxf: 'DXF', json: 'JSON', glb: '3D', text: 'Text', other: 'Fișier',
};

export function sizeLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

/** CSV cu separatorul ghicit (; în Excel românesc, altfel ,) și ghilimele. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const first = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}
