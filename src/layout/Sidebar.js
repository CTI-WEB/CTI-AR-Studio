import { createElement } from '@utils/dom';
import { Icon } from '@components/Icon';
import { store } from '@core/Store';
import { routes } from '@app/routes';
export function Sidebar() {
  const sidebar = createElement('aside', {
    classNames: ['app-shell__sidebar'],
    attributes: {
      id: 'app-sidebar',
      'aria-label': 'Navegación principal'
    }
  });
  const header = createElement('div', { classNames: ['sidebar__header'] });
  header.appendChild(createElement('img', {
    classNames: ['sidebar__logo'],
    attributes: { src: '/logo.png', alt: 'CTI AR Studio' }
  }));
  header.appendChild(createElement('span', { classNames: ['sidebar__title'], content: 'CTI AR Studio' }));
  sidebar.appendChild(header);
  const nav = createElement('nav', { classNames: ['sidebar__nav'] });
  const items = [];
  routes.forEach(route => {
    if (route.hidden) return;
    const item = createElement('div', {
      classNames: ['sidebar__nav-item'],
      events: { click: () => { window.location.hash = route.path; } }
    });
    if (store.get('currentRoute') === route.path) item.classList.add('is-active');
    const icon = Icon(route.icon, { size: 'md' });
    icon.classList.add('sidebar__nav-icon');
    item.appendChild(icon);
    item.appendChild(createElement('span', { classNames: ['sidebar__nav-label'], content: route.label }));
    nav.appendChild(item);
    items.push({ el: item, path: route.path });
  });
  store.subscribe('currentRoute', (newRoute) => {
    items.forEach(({ el, path }) => el.classList.toggle('is-active', path === newRoute));
  });
  sidebar.appendChild(nav);
  return sidebar;
}