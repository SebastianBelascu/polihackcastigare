// Implementarea reală: REST + AG-UI peste HTTP. Rutele marcate PROPUNERE în backend.ts
// sunt aici cu numele propuse; dacă backendul le alege altfel, se schimbă doar în fișierul ăsta.

import type { AgentClient, Backend } from './backend';
import { ApiError } from './backend';
import { session } from './session';
import type { AgUiEvent } from '../contract/agui';
import type { ApiErrorBody } from '../contract/snapshot';

export function httpBackend(base: string): Backend {
  async function req<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
    const isForm = body instanceof FormData;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(await session.headers()),
        ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    if (!res.ok) {
      let err: ApiErrorBody = { code: `HTTP_${res.status}`, message: res.statusText || 'Eroare de server' };
      try {
        const j = await res.json();
        // FastAPI pune detaliile în `detail`
        err = typeof j?.detail === 'object' && j.detail ? j.detail : { ...err, ...j, message: j?.message ?? j?.detail ?? err.message };
      } catch {
        /* corp gol */
      }
      throw new ApiError(res.status, err);
    }
    if (raw) return (await res.blob()) as T;
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  const enc = encodeURIComponent;

  return {
    listProjects: () => req('GET', '/projects'),
    createProject: (b) => req('POST', '/projects', b),
    getProject: (id) => req('GET', `/projects/${enc(id)}`),
    uploadAssets: (id, files) => {
      const fd = new FormData();
      files.forEach((f) => fd.append('files', f, f.name));
      return req('POST', `/projects/${enc(id)}/assets`, fd);
    },
    removeAsset: (id, assetId) => req('DELETE', `/projects/${enc(id)}/assets/${enc(assetId)}`),
    confirmRoom: (id, b) => req('POST', `/projects/${enc(id)}/room/confirm`, b),
    roomFromPlan: (f) => {
      const fd = new FormData();
      fd.append('file', f, f.name);
      return req('POST', '/room/from-plan', fd);
    },
    patchComponent: (id, cid, b) => req('PATCH', `/projects/${enc(id)}/components/${enc(cid)}`, b),
    listVersions: (id) => req('GET', `/projects/${enc(id)}/versions`),
    restoreVersion: (id, b) => req('POST', `/projects/${enc(id)}/versions/restore`, b),
    estimate: (id, b) => req('POST', `/projects/${enc(id)}/estimate`, b),
    createQuote: (id, b) => req('POST', `/projects/${enc(id)}/quotes`, b),
    getQuote: (qid) => req('GET', `/quotes/${enc(qid)}`),
    acceptQuote: (qid, b) => req('POST', `/quotes/${enc(qid)}/accept`, b),
    confirmPayment: (oid, b) => req('POST', `/orders/${enc(oid)}/payment/confirm`, b),
    getAiUsage: (id) => req('GET', `/projects/${enc(id)}/ai-usage`),
    requestAiAccess: (id, b) => req('POST', `/projects/${enc(id)}/ai-access-requests`, b),
    getOrder: (oid) => req('GET', `/orders/${enc(oid)}`),
    getOrderDocuments: (oid) => req('GET', `/orders/${enc(oid)}/documents`),
    download: (doc) => {
      const url = /^https?:/.test(doc.url) ? doc.url : `${base}${doc.url}`;
      return session.headers().then((headers) => fetch(url, { headers })).then((r) => {
        if (!r.ok) throw new ApiError(r.status, { code: `HTTP_${r.status}`, message: 'Documentul nu poate fi descărcat.' });
        return r.blob();
      });
    },
    getMaterials: () => req('GET', '/materials'),
    listOrders: () => req('GET', '/orders'),
    getInventory: () => req('GET', '/inventory'),
    decideProcurement: (oid, pid, b) => req('POST', `/orders/${enc(oid)}/procurement/${enc(pid)}/decision`, b),
    technicalReview: (oid, b) => req('POST', `/orders/${enc(oid)}/technical-review`, b),
    releaseProduction: (oid, b) => req('POST', `/orders/${enc(oid)}/release`, b),
    listAccessRequests: () => req('GET', '/ai-access-requests'),
    decideAccessRequest: (rid, b) => req('POST', `/ai-access-requests/${enc(rid)}/decision`, b),
  };
}

/** AG-UI peste SSE: POST cu RunAgentInput, răspuns text/event-stream cu evenimente JSON pe liniile `data:`. */
export function httpAgent(url: string): AgentClient {
  return {
    async *run(input, signal) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { ...(await session.headers()), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(input),
          signal,
        });
      } catch {
        yield { type: 'RUN_ERROR', message: 'Nu ajung la server. Verifică conexiunea și încearcă din nou.', code: 'OFFLINE' };
        return;
      }
      if (!res.ok || !res.body) {
        let message = `Serverul a răspuns cu ${res.status}.`;
        let code = `HTTP_${res.status}`;
        try {
          const j = await res.json();
          message = j?.message ?? j?.detail?.message ?? message;
          code = j?.code ?? j?.detail?.code ?? code;
        } catch {
          /* corp gol */
        }
        yield { type: 'RUN_ERROR', message, code };
        return;
      }
      yield* readSse(res.body);
    },
  };
}

/** Citește un stream text/event-stream și dă obiectele JSON de pe liniile `data:`. */
export async function* readSse<T = AgUiEvent>(body: NonNullable<Response['body']>): AsyncGenerator<T> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value.replace(/\r\n/g, '\n');
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        yield JSON.parse(data) as T;
      } catch {
        /* cadru invalid: îl ignorăm, snapshotul autoritativ repară starea */
      }
    }
  }
}
