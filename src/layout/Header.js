import { createElement } from '@utils/dom';
import { Icon } from '@components/Icon';
import { store } from '@core/Store';

export function Header({ onToggleSidebar = null } = {}) {
  const header = createElement('header', { classNames: ['app-shell__header'] });
  
  const left = createElement('div', { classNames: ['header__left'] });
  const menuToggle = createElement('button', {
    classNames: ['header__hamburger'],
    attributes: {
      type: 'button',
      'aria-label': 'Abrir menú de navegación',
      'aria-controls': 'app-sidebar',
      'aria-expanded': 'false'
    },
    content: '☰'
  });
  if (typeof onToggleSidebar === 'function') {
    menuToggle.addEventListener('click', onToggleSidebar);
  }
  left.appendChild(menuToggle);
  left.appendChild(createElement('h1', { classNames: ['header__title'], content: 'CTI AR Studio' }));
  header.appendChild(left);

  const right = createElement('div', { classNames: ['header__right'] });
  
  // Botón de Tema
  const currentTheme = store.get('theme');
  const themeToggle = createElement('div', {
    classNames: ['header__theme-toggle'],
    events: {
      click: () => {
        const newTheme = store.get('theme') === 'light' ? 'dark' : 'light';
        store.set('theme', newTheme);
        document.documentElement.setAttribute('data-theme', newTheme);
        localStorage.setItem('cti-ar-theme', newTheme);
        
        // Actualizar el icono visualmente
        themeToggle.innerHTML = '';
        themeToggle.appendChild(Icon(newTheme === 'dark' ? 'sun' : 'moon', { size: 'md' }));
      }
    }
  });
  
  // CORRECCIÓN: Dibujar el icono inicial correctamente
  themeToggle.appendChild(Icon(currentTheme === 'dark' ? 'sun' : 'moon', { size: 'md' }));
  right.appendChild(themeToggle);

  // Usuario
  const user = createElement('div', { classNames: ['header__user'] });
  const avatar = createElement('div', { classNames: ['header__user-avatar'], content: 'AD' });
  user.appendChild(avatar);
  
  const info = createElement('div');
  info.appendChild(createElement('div', { classNames: ['header__user-name'], content: 'Administrador' }));
  info.appendChild(createElement('div', { classNames: ['header__user-role'], content: 'Admin' }));
  user.appendChild(info);
  
  right.appendChild(user);
  header.appendChild(right);

  return header;
}