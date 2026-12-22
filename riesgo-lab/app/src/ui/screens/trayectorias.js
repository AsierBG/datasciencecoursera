// Pantalla provisional: se sustituye por la definitiva.
import { html } from '../../../vendor/htm-preact.js';
import { Screen, Empty } from '../components.js';

export default function Pantalla() {
  return html`<${Screen} stepId="trayectorias" noNotebook><${Empty} title="En construcción" text="Esta pantalla todavía no está lista." /><//>`;
}
