export const routes = [
  { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', module: 'dashboard' },
  { path: '/projects', label: 'Proyectos', icon: 'folder', module: 'projects' },
  { path: '/editor', label: 'Editor AR', icon: 'layout', module: 'editor' },
  { path: '/settings', label: 'Configuración', icon: 'settings', module: 'settings' },
  { path: '/player', label: 'Player AR', icon: 'play', module: 'player', hidden: true },
  { path: '/login', label: 'Iniciar sesión', icon: 'user', module: 'login', hidden: true }
];
