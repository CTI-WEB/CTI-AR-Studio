import { createElement } from '@utils/dom';
import { View } from '@components/View';
export function TemplatesView() {
  const content = createElement('div');
  content.innerHTML = '<div style="text-align: center; padding: 4rem; color: var(--text-tertiary);">Módulo de Plantillas - Próximamente</div>';
  return View({ title: 'Plantillas', description: 'En desarrollo', content });
}