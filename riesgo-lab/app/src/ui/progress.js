// Qué pasos del flujo están completos. Lo usan el raíl y la pantalla de inicio.

import { generationKey, isModelled, shockVariables } from './store.js';

export function projectProgress(s) {
  const p = s.project;
  if (!p) return { datos: false, modelos: false, dependencia: false, trayectorias: false, entregables: false };
  const fresh = !!s.runtime.generation && s.runtime.generation.key === generationKey(p);
  const shocks = shockVariables(p);
  return {
    datos: p.variables.length > 0,
    modelos: p.variables.length > 0 && p.variables.every(isModelled),
    dependencia: shocks.length < 2 || p.dependence.manual || !!p.dependence.estimated || p.dependence.mode === 'independent',
    trayectorias: fresh,
    entregables: false,
  };
}
