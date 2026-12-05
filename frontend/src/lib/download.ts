// Descarcă un document (din atelier sau oferta clientului) cu numele de fișier potrivit.

import type { OrderDocument } from '../contract/snapshot';
import { api } from '../api';
import { handleError } from '../state/actions';

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/dxf': 'dxf',
  'text/csv': 'csv',
  'application/json': 'json',
  'text/plain': 'txt',
};

export const fileExtension = (mime: string) => EXT[mime.split(';')[0].trim()] ?? 'bin';

/** Numele are mereu extensie, ca DXF-ul să se deschidă direct în AutoCAD și PDF-ul în cititor. */
const withExtension = (name: string, mime: string) => (/\.[a-z0-9]{2,4}$/i.test(name) ? name : `${name}.${fileExtension(mime)}`);

export async function downloadDocument(d: OrderDocument) {
  try {
    const blob = await api.download(d);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = withExtension(d.name, d.mime);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (e) {
    handleError(e, 'Documentul nu s-a descărcat.');
  }
}
