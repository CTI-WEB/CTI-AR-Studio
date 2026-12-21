import { store } from '@core/Store';
import { runViewCleanups } from '@core/lifecycle';
import { stopAllCameraStreams } from '@utils/arTeardown';
import { routes } from './routes';
import { DashboardView } from '@modules/dashboard/DashboardView';
import { ProjectsView } from '@modules/projects/ProjectsView';
import { TemplatesView } from '@modules/templates/TemplatesView';
import { AssetsView } from '@modules/assets/AssetsView';
import { PublicationsView } from '@modules/publications/PublicationsView';
import { SettingsView } from '@modules/settings/SettingsView';
import { EditorView } from '@modules/editor/EditorView';
import { TestVideoView } from '@modules/test/TestVideoView';
import { PlayerView } from '@modules/player/PlayerView';
const views = { dashboard: DashboardView, projects: ProjectsView, templates: TemplatesView, assets: AssetsView, publications: PublicationsView, settings: SettingsView, editor: EditorView, player: PlayerView, test: TestVideoView };
export class Router {
  constructor() { this.init(); }
  init() {
    window.addEventListener('hashchange', () => this.handleRoute());
    this.handleRoute();
  }
  handleRoute() {
    const hash = window.location.hash.slice(1) || '/dashboard';
    const path = hash.split('?')[0];
    const firstSegment = path.split('/').filter(Boolean)[0] || '';
    const route = routes.find(r => r.path === path)
      || routes.find(r => r.path === `/${firstSegment}`);
    if (!route) { window.location.hash = '/dashboard'; return; }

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
    if (container) {
      container.innerHTML = '';
      container.appendChild(views[route.module]());
    }
  }
}
export const router = new Router();