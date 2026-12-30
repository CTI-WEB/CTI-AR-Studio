import { createElement } from '@utils/dom';
import { Icon } from '@components/Icon';
import { store } from '@core/Store';
import { signOut } from '@services/auth';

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

  // -------------------------------------------------------------------------
  // Menú desplegable del usuario autenticado (email de Supabase Auth)
  // -------------------------------------------------------------------------
  const userMenu = createElement('div', { classNames: ['header__user-menu'] });
  const userButton = createElement('button', {
    classNames: ['header__user'],
    attributes: {
      type: 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false'
    }
  });

  const avatar = createElement('span', { classNames: ['header__user-avatar'], content: '?' });
  const info = createElement('span', { classNames: ['header__user-info'] });
  const userName = createElement('span', { classNames: ['header__user-name'], content: 'Invitado' });
  const userRole = createElement('span', { classNames: ['header__user-role'], content: 'Sin sesión' });
  info.append(userName, userRole);
  userButton.append(avatar, info);

  const dropdown = createElement('div', {
    classNames: ['header__user-dropdown'],
    attributes: { role: 'menu', 'aria-label': 'Menú de usuario' }
  });
  dropdown.hidden = true;

  const dropdownEmail = createElement('div', {
    classNames: ['header__user-dropdown-email'],
    attributes: { role: 'presentation' }
  });
  const divider = createElement('div', {
    classNames: ['header__user-dropdown-divider'],
    attributes: { role: 'separator' }
  });
  const logoutButton = createElement('button', {
    classNames: ['header__user-dropdown-logout'],
    attributes: { type: 'button', role: 'menuitem' },
    content: 'Cerrar Sesión'
  });
  dropdown.append(dropdownEmail, divider, logoutButton);
  userMenu.append(userButton, dropdown);

  const renderUser = (currentUser) => {
    const email = currentUser && typeof currentUser.email === 'string'
      ? currentUser.email
      : '';
    if (!email) {
      avatar.textContent = '?';
      userName.textContent = 'Invitado';
      userRole.textContent = 'Sin sesión';
      dropdownEmail.textContent = 'Sin sesión iniciada';
      userButton.title = 'Sin sesión iniciada';
      return;
    }

    const localPart = email.split('@')[0] || email;
    const initials = localPart
      .split(/[._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part.charAt(0).toUpperCase())
      .join('') || email.charAt(0).toUpperCase();
    avatar.textContent = initials;
    userName.textContent = email;
    userRole.textContent = 'Sesión activa';
    dropdownEmail.textContent = email;
    userButton.title = email;
  };

  let isOpen = false;

  const setOpen = (open, { focusButton = false } = {}) => {
    isOpen = Boolean(open);
    dropdown.hidden = !isOpen;
    userButton.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    userButton.classList.toggle('is-open', isOpen);
    if (focusButton && isOpen) userButton.focus();
  };

  userButton.addEventListener('click', (event) => {
    event.stopPropagation();
    setOpen(!isOpen);
  });

  document.addEventListener('click', (event) => {
    if (!isOpen) return;
    if (!userMenu.contains(event.target)) setOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen) {
      setOpen(false);
      userButton.focus();
    }
  });

  let signingOut = false;
  logoutButton.addEventListener('click', async () => {
    if (signingOut) return;
    signingOut = true;
    setOpen(false);
    logoutButton.disabled = true;
    logoutButton.textContent = 'Cerrando sesión...';
    try {
      const { error } = await signOut();
      if (error) {
        console.warn('[CTI-AR] Error cerrando sesión en Supabase:', error);
      }
    } catch (error) {
      console.warn('[CTI-AR] Error cerrando sesión:', error);
    } finally {
      signingOut = false;
      logoutButton.disabled = false;
      logoutButton.textContent = 'Cerrar Sesión';
    }
    // El Router también reacciona al cambio de usuario; esta navegación
    // garantiza la salida incluso si el evento remoto tarda en llegar.
    window.location.hash = '/login';
  });

  renderUser(store.get('user'));
  store.subscribe('user', (currentUser) => {
    renderUser(currentUser);
    if (!currentUser) setOpen(false);
  });

  right.appendChild(userMenu);
  header.appendChild(right);

  return header;
}
