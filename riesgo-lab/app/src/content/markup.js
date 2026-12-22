// Utilidades del "texto enriquecido" de los contenidos. Sin DOM: sirve igual en el
// navegador y en Node (tests).
//
// Marcado admitido (lo pinta RichText en ui/components.js):
//   · párrafos separados por una línea en blanco
//   · **negrita** y *cursiva*
//   · listas: bloques en los que TODAS las líneas empiezan por "- " (una línea por elemento)
//   · matemáticas en línea $…$ (sin saltos de línea) y destacadas $$…$$, en TeX de KaTeX
//   · enlaces al glosario [[id]] o [[id|texto visible]]
// Nada más: ni encabezados, ni HTML, ni tablas, ni imágenes.
//
// Los campos `formula` y `symbol` NO llevan delimitadores: son TeX puro (la interfaz
// pinta `formula` destacada y `symbol` en línea).

/** Quita la sangría del código fuente y fija el espacio duro delante de % y €. */
export const clean = (s) => s
  .replace(/^[ \t]+/gm, '')
  .replace(/[ \t]+$/gm, '')
  .replace(/(\d) (?=[%€])/g, '$1\u00A0')
  .trim();

/** Plantilla etiquetada: conserva las barras invertidas del TeX y limpia la sangría. */
export const tx = (strings, ...values) => clean(String.raw(strings, ...values));

/** Aplica `clean` a todas las cadenas de una estructura (objetos y listas anidados). */
export const deep = (v) => {
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return v.map(deep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
  return v;
};

/** Minúsculas y sin tildes ni diéresis (la ñ se conserva como n): para buscar. */
export const normalize = (s) => String(s ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();

/**
 * Fragmentos matemáticos de un texto enriquecido.
 * @returns {{ tex: string, display: boolean }[]}
 */
export function mathFragments(text) {
  const out = [];
  const src = String(text ?? '');
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1] !== undefined) out.push({ tex: m[1].trim(), display: true });
    else out.push({ tex: m[2], display: false });
  }
  return out;
}

/** Ids de glosario enlazados con [[id]] o [[id|texto]] en un texto, por orden y sin repetir. */
export function termLinks(text) {
  const out = [];
  const re = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let m;
  while ((m = re.exec(String(text ?? '')))) {
    const id = m[1].trim();
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Texto llano: sin marcas, con los enlaces sustituidos por su texto visible y sin fórmulas. */
export function plainText(text) {
  return String(text ?? '')
    .replace(/\$\$[\s\S]+?\$\$/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]|]+)\]\]/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/^\s*-\s+/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}
