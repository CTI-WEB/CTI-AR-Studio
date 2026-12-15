import { createElement } from '@utils/dom';
import { View } from '@components/View';
export function AssetsView() {
  const content = createElement('div');
  content.innerHTML = '<div style="text-align: center; padding: 4rem; color: var(--text-tertiary);">Módulo de Recursos - Próximamente</div>';
  return View({ title: 'Recursos', description: 'En desarrollo', content });
}