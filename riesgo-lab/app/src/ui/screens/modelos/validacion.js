// Pestaña provisional: se sustituye por la definitiva.
import { html } from '../../../../vendor/htm-preact.js';
import { Empty } from '../../components.js';

export default function Pestana({ variable }) {
  return html`<${Empty} title="En construcción" text=${`La pestaña de ${variable ? variable.name : 'la variable'} todavía no está lista.`} />`;
}
