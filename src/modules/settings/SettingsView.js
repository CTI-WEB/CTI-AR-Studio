import { createElement } from '@utils/dom';
import { View } from '@components/View';
export function SettingsView() {
  const content = createElement('div');
  content.innerHTML = '<div style="text-align: center; padding: 4rem; color: var(--text-tertiary);">Módulo de Configuración - Próximamente</div>';
  return View({ title: 'Configuración', description: 'En desarrollo', content });
}