// Cliente del motor de cálculo.
//
// El motor corre en un Web Worker (para no congelar la interfaz). Si el worker no puede
// arrancar, las mismas funciones se ejecutan en el hilo principal.
//
//   call(method, args, { onProgress, signal, transfer }) → Promise<resultado>
//
// Los métodos disponibles están en worker/handlers.js. Un error del motor rechaza con un
// Error cuyo `message` está en castellano y se puede enseñar al usuario; una llamada
// cancelada rechaza con `error.cancelled === true`.

let worker = null;
let mode = null;            // 'worker' | 'main'
let ready = null;           // promesa de arranque
let seq = 0;
const pending = new Map();  // id → { resolve, reject, onProgress }
let mainHandlers = null;
const mainCancelled = new Set();

function settle(id, fn) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  fn(p);
}

function toError(e) {
  const err = new Error((e && e.message) || 'Error en el motor de cálculo');
  if (e && e.cancelled) err.cancelled = true;
  if (e && e.code) err.code = e.code;
  return err;
}

function startWorker() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      worker = new Worker(new URL('../worker/worker.js', import.meta.url), { type: 'module' });
    } catch {
      finish(false);
      return;
    }
    const timer = setTimeout(() => finish(false), 6000);
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m && m.pong) { clearTimeout(timer); finish(true); return; }
      if (!m || m.id === undefined) return;
      if (m.progress !== undefined) { const p = pending.get(m.id); if (p && p.onProgress) p.onProgress(m.progress); return; }
      if (m.ok) settle(m.id, (p) => p.resolve(m.result));
      else settle(m.id, (p) => p.reject(toError(m.error)));
    };
    worker.onerror = (ev) => {
      if (!done) { clearTimeout(timer); finish(false); return; }
      console.error('Error en el worker del motor', ev.message || ev);
    };
    worker.postMessage({ ping: true });
  });
}

async function init() {
  const ok = typeof Worker !== 'undefined' ? await startWorker() : false;
  if (ok) { mode = 'worker'; return; }
  if (worker) { try { worker.terminate(); } catch { /* nada */ } worker = null; }
  mainHandlers = await import('../worker/handlers.js');
  mode = 'main';
}

/** Modo en el que corre el motor ('worker' o 'main'); null si aún no ha arrancado. */
export function engineMode() { return mode; }

/**
 * Llama a un método del motor.
 * @param {string} method
 * @param {object} args
 * @param {{ onProgress?: (p: { value: number, label?: string }) => void, signal?: AbortSignal, transfer?: Transferable[] }} [opts]
 */
export async function call(method, args = {}, opts = {}) {
  if (!ready) ready = init();
  await ready;
  const id = ++seq;
  if (mode === 'worker') {
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress: opts.onProgress });
      if (opts.signal) {
        if (opts.signal.aborted) { pending.delete(id); reject(toError({ cancelled: true, message: 'Cancelado' })); return; }
        opts.signal.addEventListener('abort', () => worker.postMessage({ cancel: id }), { once: true });
      }
      worker.postMessage({ id, method, args }, opts.transfer || []);
    });
  }
  // Hilo principal: mismo contrato, cediendo el control entre lotes para no bloquear.
  if (opts.signal) opts.signal.addEventListener('abort', () => mainCancelled.add(id), { once: true });
  try {
    return await mainHandlers.handle(method, args, {
      onProgress: (p) => opts.onProgress && opts.onProgress(p),
      shouldCancel: () => mainCancelled.has(id),
      tick: () => new Promise((r) => setTimeout(r, 0)),
    });
  } catch (e) {
    throw toError(e);
  } finally {
    mainCancelled.delete(id);
  }
}

/** Arranca el motor por adelantado (opcional). */
export function warmUp() {
  if (!ready) ready = init();
  return ready;
}
