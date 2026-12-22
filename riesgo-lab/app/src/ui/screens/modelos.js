// Pantalla Modelos: se elige una variable y se recorre su diagnóstico, su modelo y su validación.
// El contenido de cada pestaña está en screens/modelos/<pestaña>.js y recibe { variable }.

import { html, useState } from '../../../vendor/htm-preact.js';
import { specName } from '../../engine/advisor.js';
import { isModelled, navigate, setUi, useStore } from '../store.js';
import { autoModelAll } from '../actions.js';
import { Button, Empty, Icon, Notice, Pill, Screen, Tabs, toast } from '../components.js';
import Diagnostico from './modelos/diagnostico.js';
import Modelo from './modelos/modelo.js';
import Validacion from './modelos/validacion.js';

const TABS = {
  diagnostico: { label: 'Diagnóstico', step: 'A', Comp: Diagnostico },
  modelo: { label: 'Modelo', step: 'B', Comp: Modelo },
  validacion: { label: 'Validación', step: 'C', Comp: Validacion },
};

function statusOf(v) {
  if (!v.model) return { tone: 'neutral', text: 'sin modelo', icon: 'minus' };
  if (isModelled(v)) return { tone: 'good', text: v.kind === 'historical' ? 'calibrado' : 'definido' };
  return { tone: 'warn', text: 'sin calibrar' };
}

function VariablePicker({ variables, selectedId }) {
  return html`<div class="varpick" role="tablist" aria-label="Variables del proyecto">
    ${variables.map((v) => {
      const st = statusOf(v);
      return html`<button type="button" class="varpick-item" role="tab" aria-selected=${String(v.id === selectedId)}
        onClick=${() => setUi({ variableId: v.id })}>
        <span class="varpick-name">${v.name}</span>
        <span class="varpick-meta"><code>${v.symbol}</code>${v.unit ? html` · ${v.unit}` : null}</span>
        <span class="varpick-model">${v.model ? specName(v.model) : 'Pendiente de modelizar'}</span>
        <${Pill} tone=${st.tone} icon=${st.icon}>${st.text}<//>
      </button>`;
    })}
  </div>`;
}

export default function Modelos() {
  const { variables, selectedId, tab } = useStore((s) => ({
    variables: s.project ? s.project.variables : [], selectedId: s.ui.variableId, tab: s.ui.variableTab,
  }));
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState('');
  if (!variables.length) {
    return html`<${Screen} stepId="modelo" step=${2} title="Modelos" noNotebook>
      <${Empty} title="Todavía no hay variables" text="Carga algún histórico o define una variable en la pantalla **Datos**; después vuelve aquí para elegir su modelo.">
        <${Button} variant="primary" icon="upload" onClick=${() => navigate('datos')}>Ir a Datos<//>
      <//>
    <//>`;
  }
  const variable = variables.find((v) => v.id === selectedId) || variables[0];
  const hist = variable.kind === 'historical';
  const available = hist ? ['diagnostico', 'modelo', 'validacion'] : ['modelo'];
  const active = available.includes(tab) ? tab : available[0];
  const pending = variables.filter((v) => !isModelled(v)).length;
  const runAll = async () => {
    setBusy(true);
    try {
      await autoModelAll((t) => setStep(t));
      toast('Todas las variables tienen modelo. Revisa cada una antes de seguir: la propuesta es un punto de partida.');
    } catch (e) {
      toast(e.message || 'No se ha podido completar la modelización automática.', 'critical');
    } finally {
      setBusy(false);
      setStep('');
    }
  };
  const Comp = TABS[active].Comp;
  const stepId = active === 'diagnostico' ? 'diagnostico' : active === 'validacion' ? 'validacion' : 'modelo';
  return html`<${Screen} stepId=${stepId} step=${2} title="Modelos"
    lead="Cada variable necesita un modelo de cómo se mueve. Primero miras qué dice su histórico, después decides el modelo bloque a bloque y, por último, compruebas que funciona."
    actions=${pending > 0 ? html`<${Button} icon="spark" busy=${busy} onClick=${runAll}
      title="Aplica a cada variable pendiente la propuesta del consejero y la calibra">Modelizar las ${pending} pendientes con la propuesta<//>` : null}>
    ${busy && step ? html`<${Notice} tone="info">${step}<//>` : null}
    <${VariablePicker} variables=${variables} selectedId=${variable.id} />
    ${available.length > 1 ? html`<${Tabs} ariaLabel="Pasos de la variable" value=${active}
      onChange=${(t) => setUi({ variableTab: t })}
      tabs=${available.map((id) => ({ id, label: TABS[id].label, step: TABS[id].step }))} />` : null}
    <${Comp} key=${`${variable.id}:${active}`} variable=${variable} />
    <div class="row between">
      <span class="small muted"><${Icon} name="info" size=${13} /> Los cambios se guardan solos y quedan anotados para el informe metodológico.</span>
      ${pending === 0 ? html`<${Button} variant="primary" icon="chevronRight" onClick=${() => navigate('dependencia')}>Siguiente: Dependencia<//>` : null}
    </div>
  <//>`;
}
