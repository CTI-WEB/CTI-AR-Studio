import { store } from '@core/Store';
import { runViewCleanups } from '@core/lifecycle';
import { stopAllCameraStreams } from '@utils/arTeardown';
import { routes } from './routes';

// Carga diferida de vistas: Dashboard no descarga el código del Editor/Player
// ni componentes pesados (Lottie, compilador QR, MindAR UI) hasta que se abre
// su ruta. Cada loader devuelve la fábrica de la vista correspondiente.
const viewLoaders = {
  dashboard: () => import('@modules/dashboard/DashboardView').then((module) => module.DashboardView),
  projects: () => import('@modules/projects/ProjectsView').then((module) => module.ProjectsView),
  settings: () => import('@modules/settings/SettingsView').then((module) => module.SettingsView),
  editor: () => import('@modules/editor/EditorView').then((module) => module.EditorView),
  player: () => import('@modules/player/PlayerView').then((module) => module.PlayerView)
};

export class Router {
  constructor() {
    this.navigationId = 0;
    this.init();
  }

  init() {
    window.addEventListener('hashchange', () => this.handleRoute());
    this.handleRoute();
  }

  async handleRoute() {
    const hash = window.location.hash.slice(1) || '/dashboard';
    const path = hash.split('?')[0];
    const firstSegment = path.split('/').filter(Boolean)[0] || '';
    const route = routes.find(r => r.path === path)
      || routes.find(r => r.path === `/${firstSegment}`);
    if (!route) { window.location.hash = '/dashboard'; return; }

    const loadView = viewLoaders[route.module];
    if (!loadView) { window.location.hash = '/dashboard'; return; }

    const navigationId = ++this.navigationId;
    const wasPlayerMode = document.body.classList.contains('player-mode');

    // Liberar la vista saliente (cámara MindAR, streams, render, suscripciones)
    // antes de destruir su DOM y montar la nueva vista.
    runViewCleanups();

    document.body.classList.toggle('player-mode', route.path === '/player');

    // Al salir del Player, detener la cámara antes de destruir la escena
    if (wasPlayerMode && route.path !== '/player') {
      stopAllCameraStreams();
    }

    store.set('currentRoute', route.path);

    const container = document.getElementById('main-content');
    if (container) container.innerHTML = '';

    let viewFactory;
    try {
      viewFactory = await loadView();
    } catch (error) {
      console.error('Error cargando la vista:', route.path, error);
      return;
    }

    // Otra navegación ocurrió mientras se descargaba el chunk: ignorar esta.
    if (navigationId !== this.navigationId) return;

    const targetContainer = document.getElementById('main-content');
    if (!targetContainer) return;

    targetContainer.innerHTML = '';
    targetContainer.appendChild(viewFactory());
  }
}
export const router = new Router();
