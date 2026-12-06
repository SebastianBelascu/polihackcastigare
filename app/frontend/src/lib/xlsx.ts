// Cititor de foi Excel (.xlsx) pentru previzualizare, fără biblioteci: un .xlsx e un ZIP cu XML.
// Păstrează ce contează la citit: valorile formatate (numere, date, procente), celulele unite,
// fonturile, culorile, aliniatul, lățimile coloanelor, capul de tabel cu filtre și totalurile
// (formulele SUM/SUBTOTAL fără valoare salvată se calculează aici).

export interface XCell {
  text: string;
  /** valoarea numerică, pentru sortare */
  num: number | null;
  style: XStyle;
  /** colSpan/rowSpan pentru celulele unite; hidden = acoperită de o celulă unită */
  span?: [number, number];
  hidden?: boolean;
}

export interface XStyle {
  bold?: boolean;
  italic?: boolean;
  size?: number;
  color?: string;
  fill?: string;
  align?: 'left' | 'center' | 'right';
  wrap?: boolean;
  top?: string;
  bottom?: string;
}

export interface XSheet {
  name: string;
  rows: XCell[][];
  heights: (number | null)[];
  widths: number[];
  /** rândul capului de tabel (cu filtre), dacă există, și ultimul rând de date */
  header: number | null;
  lastData: number | null;
  frozenRows: number;
  gridlines: boolean;
}

// ---------------------------------------------------------------------------- ZIP

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Intrările unui ZIP, citite la cerere (doar cele de care e nevoie se decomprimă). */
export function unzip(buf: ArrayBuffer) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--)
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('Fișierul nu este o arhivă validă.');
  const entries = new Map<string, { method: number; start: number; size: number }>();
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = dv.getUint16(eocd + 10, true); n > 0; n--) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    entries.set(name, { method, start, size });
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return {
    names: [...entries.keys()],
    async text(name: string): Promise<string | null> {
      const e = entries.get(name.replace(/^\//, ''));
      if (!e) return null;
      const raw = u8.subarray(e.start, e.start + e.size);
      return dec.decode(e.method === 8 ? await inflate(raw) : raw);
    },
  };
}

// ---------------------------------------------------------------------------- Excel

const xml = (text: string) => new DOMParser().parseFromString(text, 'application/xml');
const kids = (el: Element | Document, tag: string) => [...el.getElementsByTagName(tag)];
const first = (el: Element | Document, tag: string) => el.getElementsByTagName(tag)[0] as Element | undefined;
const attr = (el: Element | undefined, name: string) => el?.getAttribute(name) ?? null;

/** „AB12” → [rând 11, coloană 27] (de la 0) */
function ref(r: string): [number, number] {
  const m = /^([A-Z]+)(\d+)$/.exec(r.replace(/\$/g, ''));
  if (!m) return [0, 0];
  let col = 0;
  for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
  return [Number(m[2]) - 1, col - 1];
}

const rgb = (el: Element | undefined) => {
  const v = attr(el, 'rgb');
  return v && v.length >= 6 ? `#${v.slice(-6)}` : undefined;
};

const BUILTIN_FMT: Record<number, string> = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
  14: 'dd.mm.yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 22: 'dd.mm.yyyy hh:mm',
};

interface Xf { fmt: string; style: XStyle }

function parseStyles(doc: Document | null): Xf[] {
  if (!doc) return [];
  const fmts: Record<number, string> = { ...BUILTIN_FMT };
  for (const f of kids(doc, 'numFmt')) fmts[Number(attr(f, 'numFmtId'))] = attr(f, 'formatCode') ?? 'General';
  const fonts = kids(first(doc, 'fonts') ?? doc, 'font').map((f) => ({
    bold: !!first(f, 'b') && attr(first(f, 'b'), 'val') !== '0',
    italic: !!first(f, 'i') && attr(first(f, 'i'), 'val') !== '0',
    size: Number(attr(first(f, 'sz'), 'val')) || undefined,
    color: rgb(first(f, 'color')),
  }));
  const fills = kids(first(doc, 'fills') ?? doc, 'fill').map((f) => {
    const p = first(f, 'patternFill');
    return attr(p, 'patternType') === 'solid' ? rgb(first(p!, 'fgColor')) : undefined;
  });
  const edge = (b: Element | undefined, side: string) => {
    const s = b && first(b, side);
    const kind = attr(s, 'style');
    if (!kind) return undefined;
    const w = kind === 'medium' ? 2 : kind === 'thick' ? 3 : 1;
    return `${w}px ${kind === 'dashed' || kind === 'hair' ? 'dotted' : 'solid'} ${rgb(first(s!, 'color')) ?? '#9A9995'}`;
  };
  const borders = kids(first(doc, 'borders') ?? doc, 'border').map((b) => ({ top: edge(b, 'top'), bottom: edge(b, 'bottom') }));
  const xfs = first(doc, 'cellXfs');
  return (xfs ? kids(xfs, 'xf') : []).map((x) => {
    const al = first(x, 'alignment');
    const h = attr(al, 'horizontal');
    return {
      fmt: fmts[Number(attr(x, 'numFmtId') ?? 0)] ?? 'General',
      style: {
        ...fonts[Number(attr(x, 'fontId') ?? 0)],
        fill: fills[Number(attr(x, 'fillId') ?? 0)],
        ...borders[Number(attr(x, 'borderId') ?? 0)],
        align: h === 'center' || h === 'right' || h === 'left' ? h : undefined,
        wrap: attr(al, 'wrapText') === '1' || attr(al, 'wrapText') === 'true',
      },
    };
  });
}

const isDateFmt = (f: string) => /(^|[^"\\])(d{1,4}|m{1,4}|y{2,4}|h{1,2})/i.test(f.replace(/"[^"]*"/g, '')) && !/0/.test(f.replace(/"[^"]*"/g, ''));

/** Un număr afișat ca în Excel, cu separatorii românești. */
export function formatNumber(v: number, fmt: string): string {
  const code = fmt.split(';')[0];
  if (code === 'General' || code === '@') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(10))).replace('.', ',');
  if (isDateFmt(code)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
    const withTime = /h/i.test(code);
    return d.toLocaleString('ro-RO', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric', ...(withTime && { hour: '2-digit', minute: '2-digit' }) });
  }
  const decimals = (/\.([0#]+)/.exec(code)?.[1].length) ?? 0;
  const pct = code.includes('%');
  const text = (pct ? v * 100 : v).toLocaleString('ro-RO', {
    minimumFractionDigits: /\.0/.test(code) ? decimals : 0,
    maximumFractionDigits: decimals,
    useGrouping: code.includes(','),
  });
  const suffix = /"([^"]*)"\s*$/.exec(code)?.[1];
  return `${text}${pct ? '%' : ''}${suffix ? ` ${suffix.trim()}` : ''}`;
}

export async function readXlsx(buf: ArrayBuffer): Promise<XSheet[]> {
  const zip = unzip(buf);
  const wbText = await zip.text('xl/workbook.xml');
  if (!wbText) throw new Error('Nu este o foaie Excel (.xlsx).');
  const wb = xml(wbText);
  const relsText = await zip.text('xl/_rels/workbook.xml.rels');
  const rels = new Map(relsText ? kids(xml(relsText), 'Relationship').map((r) => [attr(r, 'Id')!, attr(r, 'Target')!]) : []);
  const sharedText = await zip.text('xl/sharedStrings.xml');
  const shared = sharedText ? kids(xml(sharedText), 'si').map((si) => kids(si, 't').map((t) => t.textContent ?? '').join('')) : [];
  const stylesText = await zip.text('xl/styles.xml');
  const xfs = parseStyles(stylesText ? xml(stylesText) : null);

  const sheets: XSheet[] = [];
  for (const s of kids(wb, 'sheet')) {
    if (attr(s, 'state') === 'hidden') continue;
    const target = rels.get(attr(s, 'r:id') ?? '') ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const text = await zip.text(path);
    if (!text) continue;
    sheets.push(readSheet(xml(text), attr(s, 'name') ?? 'Foaie', shared, xfs));
  }
  return sheets;
}

function readSheet(doc: Document, name: string, shared: string[], xfs: Xf[]): XSheet {
  const grid = new Map<string, XCell & { formula?: string; fmt: string }>();
  const heights: (number | null)[] = [];
  let maxRow = -1;
  let maxCol = -1;
  for (const row of kids(doc, 'row')) {
    const r = Number(attr(row, 'r')) - 1;
    const ht = attr(row, 'ht');
    if (ht) heights[r] = (Number(ht) * 4) / 3;
    for (const c of kids(row, 'c')) {
      const [ri, ci] = ref(attr(c, 'r') ?? 'A1');
      const t = attr(c, 't');
      const raw = first(c, 'v')?.textContent ?? null;
      const xf = xfs[Number(attr(c, 's') ?? 0)] ?? { fmt: 'General', style: {} };
      let text = '';
      let num: number | null = null;
      if (t === 's') text = shared[Number(raw)] ?? '';
      else if (t === 'inlineStr') text = kids(c, 't').map((x) => x.textContent ?? '').join('');
      else if (t === 'str' || t === 'e') text = raw ?? '';
      else if (t === 'b') text = raw === '1' ? 'DA' : 'NU';
      else if (raw != null && raw !== '') {
        num = Number(raw);
        text = formatNumber(num, xf.fmt);
      }
      const formula = first(c, 'f')?.textContent ?? undefined;
      // openpyxl scrie formula cu <v/> gol: atunci valoarea o calculăm noi
      grid.set(`${ri}:${ci}`, { text, num, style: xf.style, formula: raw == null || raw === '' ? formula : undefined, fmt: xf.fmt });
      maxRow = Math.max(maxRow, ri);
      maxCol = Math.max(maxCol, ci);
    }
  }

  // formulele fără valoare salvată (openpyxl nu le calculează): SUM și SUBTOTAL pe o zonă
  for (const cell of grid.values()) {
    if (!cell.formula) continue;
    const f = cell.formula.replace(/^=/, '').trim();
    const m = /^(?:SUM\(|SUBTOTAL\(\s*(?:9|109)\s*,)\s*([A-Z]+\$?\d+):([A-Z]+\$?\d+)\s*\)$/i.exec(f);
    if (!m) {
      cell.text = `=${f}`;
      continue;
    }
    const [r0, c0] = ref(m[1]);
    const [r1, c1] = ref(m[2]);
    let sum = 0;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) sum += grid.get(`${r}:${c}`)?.num ?? 0;
    cell.num = sum;
    cell.text = formatNumber(sum, cell.fmt);
  }

  const rows: XCell[][] = [];
  for (let r = 0; r <= maxRow; r++) {
    const line: XCell[] = [];
    for (let c = 0; c <= maxCol; c++) line.push(grid.get(`${r}:${c}`) ?? { text: '', num: null, style: {} });
    rows.push(line);
  }
  for (const mc of kids(doc, 'mergeCell')) {
    const [a, b] = (attr(mc, 'ref') ?? '').split(':');
    if (!a || !b) continue;
    const [r0, c0] = ref(a);
    const [r1, c1] = ref(b);
    if (!rows[r0]?.[c0]) continue;
    rows[r0][c0].span = [c1 - c0 + 1, r1 - r0 + 1];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if ((r !== r0 || c !== c0) && rows[r]?.[c]) rows[r][c].hidden = true;
  }

  const widths: number[] = [];
  for (const col of kids(doc, 'col')) {
    const w = Number(attr(col, 'width')) || 8.43;
    for (let c = Number(attr(col, 'min')) - 1; c < Number(attr(col, 'max')) && c <= maxCol; c++) widths[c] = w;
  }
  const px = Array.from({ length: maxCol + 1 }, (_, c) => Math.round((widths[c] ?? 8.43) * 7.4 + 5));

  // ca în Excel: un text care nu încape se întinde peste celulele goale din dreapta lui
  for (const line of rows)
    for (let c = 0; c < line.length; c++) {
      const cell = line[c];
      if (cell.hidden || cell.span || cell.num != null || cell.style.wrap || !cell.text) continue;
      const need = cell.text.length * 7 * ((cell.style.size ?? 11) / 11) + 14;
      let width = px[c];
      let end = c;
      while (width < need && end + 1 < line.length && !line[end + 1].text && !line[end + 1].hidden && !line[end + 1].span) width += px[++end];
      if (end === c) continue;
      cell.span = [end - c + 1, 1];
      for (let k = c + 1; k <= end; k++) line[k].hidden = true;
    }
  const filter = attr(first(doc, 'autoFilter'), 'ref');
  const [fa, fb] = filter ? filter.split(':') : [];
  const pane = first(doc, 'pane');
  const view = first(doc, 'sheetView');
  return {
    name,
    rows,
    heights,
    widths: px,
    header: fa ? ref(fa)[0] : null,
    lastData: fb ? ref(fb)[0] : null,
    frozenRows: attr(pane, 'state') === 'frozen' ? Number(attr(pane, 'ySplit') ?? 0) : 0,
    gridlines: attr(view, 'showGridLines') !== '0',
  };
}
