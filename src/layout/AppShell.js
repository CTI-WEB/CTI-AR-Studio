import { createElement } from '@utils/dom';
import { store } from '@core/Store';
import { Header } from './Header';
import { Sidebar } from './Sidebar';
import { Main } from './Main';
import { Footer } from './Footer';

const MOBILE_MENU_QUERY = '(max-width: 768px)';

export function AppShell() {
  const shell = createElement('div', { classNames: ['app-shell'] });
  const mobileQuery = window.matchMedia(MOBILE_MENU_QUERY);
  let sidebarOpen = false;
  let header = null;

  const sidebar = Sidebar();
  const backdrop = createElement('div', {
    classNames: ['app-shell__backdrop'],
    attributes: { 'aria-hidden': 'true' }
  });

  const syncHamburger = () => {
    const button = header && header.querySelector('.header__hamburger');
    if (!button) return;
    button.setAttribute('aria-expanded', sidebarOpen ? 'true' : 'false');
    button.setAttribute(
      'aria-label',
      sidebarOpen ? 'Cerrar menú de navegación' : 'Abrir menú de navegación'
    );
  };

  const setSidebarOpen = (open, { restoreFocus = false } = {}) => {
    const next = Boolean(open) && mobileQuery.matches;
    if (next !== sidebarOpen) {
      sidebarOpen = next;
      shell.classList.toggle('is-sidebar-open', sidebarOpen);
      document.body.classList.toggle('sidebar-open', sidebarOpen);
    }
    syncHamburger();

    if (restoreFocus && !sidebarOpen && header) {
      const button = header.querySelector('.header__hamburger');
      if (button) button.focus();
    }
  };

  header = Header({
    onToggleSidebar: () => setSidebarOpen(!sidebarOpen)
  });

  shell.append(sidebar, header, Main(), Footer(), backdrop);

  // Cerrar el menú móvil al tocar fuera, pulsar Escape, elegir una ruta o
  // volver al layout de escritorio.
  backdrop.addEventListener('click', () => setSidebarOpen(false, { restoreFocus: true }));
  sidebar.addEventListener('click', (event) => {
    const target = event.target instanceof Element
      ? event.target.closest('.sidebar__nav-item')
      : null;
    if (target) setSidebarOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebarOpen) {
      setSidebarOpen(false, { restoreFocus: true });
    }
  });

  const handleBreakpointChange = (event) => {
    if (!event.matches) setSidebarOpen(false);
  };
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', handleBreakpointChange);
  } else if (typeof mobileQuery.addListener === 'function') {
    mobileQuery.addListener(handleBreakpointChange);
  }

  store.subscribe('currentRoute', () => setSidebarOpen(false));

  return shell;
}
