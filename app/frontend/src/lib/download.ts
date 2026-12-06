// Descarcă un document (din atelier sau oferta clientului) cu numele de fișier potrivit.

import type { OrderDocument } from '../contract/snapshot';
import { api } from '../api';
import { handleError } from '../state/actions';
import { EXT_OF_MIME, kindOf, nameFor } from './files';

export const fileExtension = (mime: string) => EXT_OF_MIME[mime.split(';')[0].trim()] ?? 'bin';

export async function downloadDocument(d: OrderDocument) {
  try {
    const blob = await api.download(d);
    // extensia după conținutul real: DXF-ul se deschide direct în AutoCAD, foaia în Excel,
    // iar un document vechi rămâne .csv chiar dacă acum lista se face în .xlsx
    const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
    const kind = kindOf(d.name, blob.type || d.mime, head);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nameFor(d.name, kind, blob.type || d.mime);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (e) {
    handleError(e, 'Documentul nu s-a descărcat.');
  }
}
