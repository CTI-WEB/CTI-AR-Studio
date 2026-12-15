import { createElement } from '@utils/dom';
export function Main() {
  const main = createElement('main', { classNames: ['app-shell__main'] });
  main.appendChild(createElement('div', { classNames: ['main__content'], attributes: { id: 'main-content' } }));
  return main;
}