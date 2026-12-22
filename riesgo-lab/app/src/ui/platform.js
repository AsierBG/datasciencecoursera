// Capa de plataforma: envuelve las capacidades del artefacto de Claude y degrada con
// elegancia cuando no existen (en local no hay `window.claude`).
//
//   initPlatform()                       arranca la detección (no bloquea)
//   saveFile({ filename, data })         → { ok, via, reason? }
//   copyText(text)                       → boolean   (llamar desde un clic)
//   askClaude(input, opts)               → texto     (rechaza con { code, message, text? })
//   askClaudeJson(input, opts)           → valor JSON
//   claudeErrorMessage(e)                → frase en castellano para el usuario
//   getDb() / getUserId()                para storage.js
//   desktopInstall()                     → { state, request() } | null
//
// Reglas de la plataforma que respeta este módulo: `claude.use()` puede tardar o dar null;
// el consentimiento llega en la primera llamada; nunca se reintenta en bucle.

import { setCaps } from './store.js';

const hasClaude = typeof window !== 'undefined' && window.claude && typeof window.claude.use === 'function';

function use(name) {
  if (!hasClaude) return Promise.resolve(null);
  try {
    return Promise.resolve(window.claude.use(name)).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

let samplePromise = null;
let downloadsPromise = null;
let dbPromise = null;
let userPromise = null;
let desktopPromise = null;

/** ¿La página corre dentro de Claude (hay runtime de artefacto)? */
export function insideClaude() { return hasClaude; }

export function initPlatform() {
  samplePromise = use('sample');
  downloadsPromise = use('downloads');
  dbPromise = use('db');
  userPromise = use('user');
  desktopPromise = use('desktop');
  if (!hasClaude) {
    setCaps({ claude: false, downloads: 'local', desktop: false });
    return;
  }
  samplePromise.then((s) => setCaps({ claude: !!s }));
  downloadsPromise.then((d) => setCaps({ downloads: d ? 'claude' : false }));
  desktopPromise.then(async (d) => {
    if (!d) { setCaps({ desktop: false }); return; }
    let st = null;
    try { st = d.install && d.install.state ? await d.install.state() : null; } catch { st = null; }
    setCaps({ desktop: { installState: st, native: !!d.window } });
    // Dentro de la ventana de la app instalada: icono propio y tamaño de ventana.
    // Las opciones son siempre las mismas (cambiarlas recarga la página).
    try { if (d.app && d.app.dock) await d.app.dock.setIcon(drawAppIcon()); } catch { /* sin icono propio */ }
    try { if (d.window) await d.window.setOptions({ width: 1320, height: 880, minWidth: 380, minHeight: 560 }); } catch { /* tamaño por defecto */ }
  });
}

/** Icono de la aplicación de escritorio: un abanico de trayectorias sobre fondo petróleo. */
function drawAppIcon() {
  const n = 256;
  const c = document.createElement('canvas');
  c.width = n;
  c.height = n;
  const g = c.getContext('2d');
  g.fillStyle = '#0d4f4d';
  g.fillRect(0, 0, n, n);
  const x0 = 46;
  const y0 = 138;
  const x1 = 214;
  const fan = (up, down, color) => {
    g.beginPath();
    g.moveTo(x0, y0);
    g.quadraticCurveTo((x0 + x1) / 2, y0 - up * 0.35, x1, y0 - up);
    g.lineTo(x1, y0 + down);
    g.quadraticCurveTo((x0 + x1) / 2, y0 + down * 0.35, x0, y0);
    g.closePath();
    g.fillStyle = color;
    g.fill();
  };
  fan(92, 70, '#2f7f8a');
  fan(56, 44, '#62b3bd');
  fan(26, 20, '#b9e3e6');
  g.strokeStyle = '#ffffff';
  g.lineWidth = 7;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x0, y0);
  g.quadraticCurveTo((x0 + x1) / 2, y0 - 2, x1, y0 - 6);
  g.stroke();
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(x0, y0, 9, 0, Math.PI * 2);
  g.fill();
  return c.toDataURL('image/png');
}

export function getDb() { return dbPromise || Promise.resolve(null); }

/** Id opaco del usuario que mira la página (o null). */
export async function getUserId() {
  const user = await (userPromise || Promise.resolve(null));
  if (!user || !user.id) return null;
  try { return await user.id(); } catch { return null; }
}

/** Promesa con tope de tiempo: resuelve `fallback` si `p` no responde en `ms`. */
export function withTimeout(p, ms, fallback = null) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, ms);
    Promise.resolve(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } },
      () => { if (!done) { done = true; clearTimeout(t); resolve(fallback); } });
  });
}

// ── Descargas ────────────────────────────────────────────────────────────────

const MIME = {
  csv: 'text/csv;charset=utf-8', json: 'application/json', txt: 'text/plain;charset=utf-8', md: 'text/markdown;charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', png: 'image/png', html: 'text/html;charset=utf-8',
};

const DOWNLOAD_ERRORS = {
  declined: 'Has cancelado la descarga.',
  rate_limited: 'Hay otra descarga pendiente de confirmar. Acéptala o espera un momento.',
  too_large: 'El archivo es demasiado grande para descargarlo desde aquí. Exporta menos datos.',
  host_unavailable: 'Esta aplicación de Claude no puede guardar archivos. Abre el laboratorio en un navegador o en el ordenador.',
  rejected_extension: 'Este tipo de archivo no se puede descargar desde aquí.',
  extension_not_enabled: 'Este formato no está disponible en esta vista.',
};

/**
 * Ofrece un archivo al usuario. Llamar siempre desde un clic.
 * @param {{ filename: string, data: string|Blob|ArrayBuffer|ArrayBufferView }} file
 * @returns {Promise<{ ok: boolean, via: 'claude'|'local'|null, reason?: string }>}
 */
export async function saveFile({ filename, data }) {
  const dl = await withTimeout(downloadsPromise || Promise.resolve(null), 4000, null);
  if (dl && dl.save) {
    try {
      await dl.save({ filename, data });
      return { ok: true, via: 'claude' };
    } catch (e) {
      const code = e && e.code;
      return { ok: false, via: 'claude', code, reason: DOWNLOAD_ERRORS[code] || 'No se ha podido guardar el archivo en esta vista.' };
    }
  }
  if (hasClaude) {
    return { ok: false, via: null, code: 'unavailable', reason: 'Las descargas no están disponibles en esta vista. Abre el laboratorio desde Claude en el navegador.' };
  }
  // Fuera de Claude (desarrollo local, copia en un servidor propio): descarga normal.
  try {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const blob = data instanceof Blob ? data : new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, via: 'local' };
  } catch (e) {
    return { ok: false, via: null, reason: 'El navegador ha bloqueado la descarga.' };
  }
}

/** Copia texto al portapapeles (solo funciona dentro de un manejador de clic). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ── Claude ───────────────────────────────────────────────────────────────────

const CLAUDE_ERRORS = {
  not_granted: 'No has dado permiso a esta página para usar Claude. Puedes seguir trabajando sin el asistente; si cambias de idea, recarga la página y acepta el permiso cuando te lo vuelva a pedir.',
  sampling_disabled: 'Claude no está disponible para esta cuenta.',
  not_declared: 'Esta versión de la página no tiene activado el asistente.',
  capability_disabled: 'El asistente no está disponible en esta vista.',
  capability_removed: 'El asistente no está disponible en esta vista.',
  rate_limited: 'Has alcanzado un límite de uso de Claude. Vuelve a intentarlo dentro de un rato.',
  session_expired: 'La sesión ha caducado. Vuelve a iniciar sesión en Claude y recarga.',
  refused: 'Claude no ha querido responder a esa petición. Prueba a plantearla de otra forma.',
  empty_completion: 'Claude no ha devuelto texto. Prueba con una pregunta más concreta.',
  invalid_json: 'La respuesta de Claude no ha llegado en el formato esperado. Vuelve a intentarlo.',
  prompt_too_large: 'La pregunta lleva demasiado contexto. Prueba con menos datos.',
  upstream_error: 'Ha fallado la conexión con Claude. Vuelve a intentarlo.',
  unavailable: 'El asistente solo funciona al abrir el laboratorio dentro de Claude.',
  cancelled: '',
};

const HIDE_CODES = new Set(['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed']);

export function claudeErrorMessage(e) {
  const code = e && e.code;
  if (code && code in CLAUDE_ERRORS) return CLAUDE_ERRORS[code];
  return CLAUDE_ERRORS.upstream_error;
}

async function getSample() {
  const s = await withTimeout(samplePromise || Promise.resolve(null), 15000, null);
  if (!s) throw { code: 'unavailable', message: 'sample capability not available' };
  return s;
}

function buildOptions({ onText, signal, tier, tools, cache }) {
  const o = { cache: cache ?? false };
  if (onText) o.onText = ({ text }) => onText(text);
  if (signal) o.signal = signal;
  if (tier) o.modelTier = tier;
  if (tools && tools.length) { o.tools = tools; delete o.cache; }
  return o;
}

function onFail(e) {
  if (e && HIDE_CODES.has(e.code)) setCaps({ claude: false });
  throw e && e.code ? e : { code: 'upstream_error', message: String(e) };
}

/**
 * Pregunta a Claude. `input`: texto o lista de turnos [{ role, content }] que acaba en 'user'.
 * opts: { onText(textoCompleto), signal, tier: 'default'|'complex', tools }.
 * Devuelve el texto completo; rechaza con { code, message, text? }.
 */
export async function askClaude(input, opts = {}) {
  const sample = await getSample();
  try {
    const r = await sample(input, buildOptions(opts));
    return r.text;
  } catch (e) {
    return onFail(e);
  }
}

/** Como askClaude pero devuelve el valor JSON de la respuesta. */
export async function askClaudeJson(input, opts = {}) {
  const sample = await getSample();
  try {
    if (typeof sample.json === 'function') return await sample.json(input, buildOptions(opts));
    const r = await sample(input, buildOptions(opts));
    return parseLooseJson(r.text);
  } catch (e) {
    return onFail(e);
  }
}

/** ¿Puede esta vista ejecutar funciones de la página desde Claude? */
export async function claudeToolsAvailable() {
  try {
    const sample = await getSample();
    const lim = await sample.limits();
    return !!(lim && lim.tools);
  } catch {
    return false;
  }
}

function parseLooseJson(text) {
  const t = String(text).trim();
  try { return JSON.parse(t); } catch { /* sigue */ }
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch { /* sigue */ } }
  const a = Math.min(...['{', '['].map((c) => { const i = t.indexOf(c); return i < 0 ? Infinity : i; }));
  const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (Number.isFinite(a) && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* sigue */ } }
  throw { code: 'invalid_json', message: 'no JSON in reply', text: t };
}

// ── Aplicación de escritorio ─────────────────────────────────────────────────

/** Estado de instalación como app de escritorio, o null si no aplica en esta vista. */
export async function desktopInstall() {
  const d = await withTimeout(desktopPromise || Promise.resolve(null), 4000, null);
  if (!d || !d.install) return null;
  let state = null;
  try { state = await d.install.state(); } catch { state = null; }
  return {
    state,
    native: !!d.fs,
    request: () => d.install.request(),
    open: d.install.open ? () => d.install.open() : null,
  };
}
