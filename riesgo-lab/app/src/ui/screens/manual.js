// Pantalla Manual: el manual de uso (manual/index.html, publicado junto a la aplicación)
// dentro de la propia aplicación. Se abre desde el carril y desde el cuaderno de cada paso,
// que lleva directamente a su apartado (ui.manualSection).

import { html, useEffect, useRef } from '../../../vendor/htm-preact.js';
import { useStore } from '../store.js';

const SECTIONS = new Set([
  'en-cinco-minutos', 'que-hace', 'la-pantalla', 'datos', 'modelos', 'dependencia', 'trayectorias', 'entregables',
  'claude', 'proyectos', 'casos', 'limites', 'problemas', 'referencia',
]);

export default function Manual() {
  const section = useStore((s) => s.ui.manualSection || '');
  const frame = useRef(null);
  const shown = useRef(section);
  const src = useRef(`./manual/index.html${SECTIONS.has(section) ? `#${section}` : ''}`);

  // El manual sigue el tema de la aplicación y sabe que está dentro de ella.
  const dress = () => {
    try {
      const doc = frame.current && frame.current.contentDocument;
      if (!doc) return;
      const theme = document.documentElement.getAttribute('data-theme');
      if (theme) doc.documentElement.setAttribute('data-theme', theme);
      else doc.documentElement.removeAttribute('data-theme');
      doc.documentElement.setAttribute('data-embedded', '');
    } catch { /* si el navegador no lo permite, el manual sigue el tema del sistema */ }
  };
  useEffect(() => {
    const mo = new MutationObserver(dress);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  // Si se pide otro apartado con el manual ya abierto, se desplaza hasta él.
  useEffect(() => {
    if (section === shown.current) return;
    shown.current = section;
    try {
      const doc = frame.current.contentDocument;
      const target = SECTIONS.has(section) ? doc.getElementById(section) : null;
      if (target) target.scrollIntoView();
      else doc.defaultView.scrollTo(0, 0);
    } catch { /* nada */ }
  }, [section]);

  return html`<div class="manual-view">
    <iframe ref=${frame} class="manual-frame" title="Manual de uso del laboratorio" src=${src.current} onLoad=${dress}></iframe>
  </div>`;
}
