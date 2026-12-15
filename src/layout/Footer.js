import { createElement } from '@utils/dom';
export function Footer() {
  const footer = createElement('footer', { classNames: ['app-shell__footer'] });
  footer.appendChild(createElement('p', { content: '© 2026 CTI - Centro Técnico Informático. Todos los derechos reservados.' }));
  return footer;
}