import { store } from '@core/Store';
import { routes } from './routes';
import { DashboardView } from '@modules/dashboard/DashboardView';
import { ProjectsView } from '@modules/projects/ProjectsView';
import { TemplatesView } from '@modules/templates/TemplatesView';
import { AssetsView } from '@modules/assets/AssetsView';
import { PublicationsView } from '@modules/publications/PublicationsView';
import { SettingsView } from '@modules/settings/SettingsView';
   import { EditorView } from '@modules/editor/EditorView';
const views = { dashboard: DashboardView, projects: ProjectsView, templates: TemplatesView, assets: AssetsView, publications: PublicationsView, settings: SettingsView, editor: EditorView  };
export class Router {
  constructor() { this.init(); }
  init() {
    window.addEventListener('hashchange', () => this.handleRoute());
    this.handleRoute();
  }
  handleRoute() {
    const hash = window.location.hash.slice(1) || '/dashboard';
    const route = routes.find(r => r.path === hash);
    if (!route) { window.location.hash = '/dashboard'; return; }
    store.set('currentRoute', hash);
    const container = document.getElementById('main-content');
    if (container) {
      container.innerHTML = '';
      container.appendChild(views[route.module]());
    }
  }
}
export const router = new Router();