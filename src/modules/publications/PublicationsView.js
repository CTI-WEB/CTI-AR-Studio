import { createElement } from '@utils/dom';
import { View } from '@components/View';
export function PublicationsView() {
  const content = createElement('div');
  content.innerHTML = '<div style="text-align: center; padding: 4rem; color: var(--text-tertiary);">Módulo de Publicaciones - Próximamente</div>';
  return View({ title: 'Publicaciones', description: 'En desarrollo', content });
}