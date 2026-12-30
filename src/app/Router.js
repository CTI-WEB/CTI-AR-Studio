import { store } from '@core/Store';
import { runViewCleanups } from '@core/lifecycle';
import { stopAllCameraStreams } from '@utils/arTeardown';
import { ensureArLibraries } from '@utils/arLibraries';
import { initAuth } from '@services/auth';
import { routes } from './routes';

// Rutas que no exigen sesión:
//  - /login es el único acceso público a la aplicación (acceso controlado:
//    no existe registro público).
//  - /player es la experiencia AR compartida (QR/enlace público); el Player
//    debe seguir funcionando para escaneos sin iniciar sesión.
const PUBLIC_ROUTES = new Set(['/login', '/player']);
const AUTH_ROUTES = new Set(['/login']);

// Carga diferida de vistas (equivalente a React.lazy + Suspense en este stack
// sin React): Dashboard no descarga el código del Editor/Player ni componentes
// pesados (Lottie, compilador QR, MindAR UI) hasta que se abre su ruta. Cada
// loader devuelve la fábrica de la vista correspondiente.
//
// Editor y Player además esperan a que A-Frame y MindAR estén cargados antes
// de importar su chunk: sus módulos usan window.AFRAME/window.THREE al
// evaluarse (p. ej. TransformControls) y así se garantiza el orden correcto.
const viewLoaders = {
  dashboard: () => import('@modules/dashboard/DashboardView').then((module) => module.DashboardView),
  projects: () => import('@modules/projects/ProjectsView').then((module) => module.ProjectsView),
  settings: () => import('@modules/settings/SettingsView').then((module) => module.SettingsView),
  login: () => import('@components/auth/Login').then((module) => module.Login),
  editor: async () => {
    await ensureArLibraries();
    const module = await import('@modules/editor/EditorView');
    return module.EditorView;
  },
  player: async () => {
    await ensureArLibraries();
    const module = await import('@modules/player/PlayerView');
    return module.PlayerView;
  }
};

const parseLocation = () => {
  const rawHash = window.location.hash.slice(1) || '/dashboard';
  const queryIndex = rawHash.indexOf('?');
  const path = (queryIndex === -1 ? rawHash : rawHash.slice(0, queryIndex)) || '/dashboard';
  const query = queryIndex === -1 ? '' : rawHash.slice(queryIndex + 1);
  return { path, query };
};

export class Router {
  constructor() {
    this.navigationId = 0;
    this.init();
  }

  init() {
    window.addEventListener('hashchange', () => this.handleRoute());

    // Reaccionar a login/logout (incluido el cierre de sesión desde el
    // Dashboard): si el estado de sesión ya no permite la ruta actual, se
    // vuelve a resolver la ruta y el guard redirige a /login o /dashboard.
    store.subscribe('user', (user) => {
      const { path } = parseLocation();
      const firstSegment = path.split('/').filter(Boolean)[0] || '';
      const route = routes.find(r => r.path === path)
        || routes.find(r => r.path === `/${firstSegment}`);
      if (!route) return;

      if (!user && !PUBLIC_ROUTES.has(route.path)) {
        this.handleRoute();
      } else if (user && AUTH_ROUTES.has(route.path)) {
        this.handleRoute();
      }
    });

    this.handleRoute();
  }

  getRedirectTarget(query) {
    try {
      const params = new URLSearchParams(query || '');
      const redirect = params.get('redirect') || '';
      if (!redirect.startsWith('/') || redirect.startsWith('//')) return '/dashboard';
      const redirectPath = redirect.split('?')[0];
      if (AUTH_ROUTES.has(redirectPath)) return '/dashboard';
      return redirect;
    } catch (error) {
      return '/dashboard';
    }
  }

  async handleRoute() {
    const navigationId = ++this.navigationId;
    const { path, query } = parseLocation();
    const firstSegment = path.split('/').filter(Boolean)[0] || '';
    const route = routes.find(r => r.path === path)
      || routes.find(r => r.path === `/${firstSegment}`);
    if (!route) { window.location.hash = '/dashboard'; return; }

    const loadView = viewLoaders[route.module];
    if (!loadView) { window.location.hash = '/dashboard'; return; }

    // Verificar/restaurar la sesión persistida antes de decidir la ruta.
    try {
      await initAuth();
    } catch (error) {
      console.warn('[CTI-AR] No se pudo verificar la sesión:', error);
    }
    if (navigationId !== this.navigationId) return;

    const user = store.get('user');
    const isAuthRoute = AUTH_ROUTES.has(route.path);
    const isPublicRoute = PUBLIC_ROUTES.has(route.path);

    if (!user && !isPublicRoute) {
      const requested = `${path}${query ? `?${query}` : ''}`;
      const loginHash = path === '/login'
        ? '/login'
        : `/login?redirect=${encodeURIComponent(requested)}`;
      if (window.location.hash.slice(1) !== loginHash) {
        window.location.hash = loginHash;
      }
      return;
    }

    if (user && isAuthRoute) {
      const target = this.getRedirectTarget(query);
      if (window.location.hash.slice(1) !== target) {
        window.location.hash = target;
      }
      return;
    }

    const wasPlayerMode = document.body.classList.contains('player-mode');

    // Liberar la vista saliente (cámara MindAR, streams, render, suscripciones)
    // antes de destruir su DOM y montar la nueva vista.
    runViewCleanups();

    document.body.classList.toggle('auth-mode', isAuthRoute);
    document.body.classList.toggle('player-mode', route.path === '/player');

    // Al salir del Player, detener la cámara antes de destruir la escena
    if (wasPlayerMode && route.path !== '/player') {
      stopAllCameraStreams();
    }

    store.set('currentRoute', route.path);

    const container = document.getElementById('main-content');
    if (container) {
      // Fallback de Suspense: se muestra mientras se descarga el chunk de la
      // vista (y, en Editor/Player, mientras cargan A-Frame y MindAR).
      container.innerHTML = '<div class="loading">Cargando...</div>';
    }

    let viewFactory;
    try {
      viewFactory = await loadView();
    } catch (error) {
      console.error('Error cargando la vista:', route.path, error);
      if (navigationId === this.navigationId) {
        const currentContainer = document.getElementById('main-content');
        if (currentContainer) {
          currentContainer.innerHTML = '<div class="loading loading--error">No se pudo cargar la vista. Revisa tu conexión e inténtalo de nuevo.</div>';
        }
      }
      return;
    }

    // Otra navegación ocurrió mientras se descargaba el chunk: ignorar esta.
    if (navigationId !== this.navigationId) return;

    const targetContainer = document.getElementById('main-content');
    if (!targetContainer) return;

    targetContainer.innerHTML = '';
    try {
      targetContainer.appendChild(viewFactory());
    } catch (error) {
      console.error('Error inicializando la vista:', route.path, error);
      targetContainer.innerHTML = '<div class="loading loading--error">No se pudo iniciar la vista. Revisa la consola e inténtalo de nuevo.</div>';
    }
  }
}
export const router = new Router();
