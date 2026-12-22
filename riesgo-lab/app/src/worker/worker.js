// Web Worker del motor: recibe { id, method, args } y responde { id, ok, result } o
// { id, ok: false, error }. Mensajes de progreso: { id, progress }. Cancelación: { cancel: id }.

import { handle, transferables } from './handlers.js';

const cancelled = new Set();

self.onmessage = async (ev) => {
  const m = ev.data;
  if (!m) return;
  if (m.ping) { self.postMessage({ pong: true }); return; }
  if (m.cancel !== undefined) { cancelled.add(m.cancel); return; }
  const { id, method, args } = m;
  try {
    const result = await handle(method, args, {
      onProgress: (p) => self.postMessage({ id, progress: p }),
      shouldCancel: () => cancelled.has(id),
      tick: () => new Promise((r) => setTimeout(r, 0)),
    });
    self.postMessage({ id, ok: true, result }, transferables(result, method));
  } catch (e) {
    self.postMessage({ id, ok: false, error: { message: (e && e.message) || String(e), cancelled: !!(e && e.cancelled), code: e && e.code } });
  } finally {
    cancelled.delete(id);
  }
};
