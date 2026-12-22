import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import { listProjects, isSupabaseConfigured } from '@core/database';
import {
  createProjectCard,
  openCreateProjectModal
} from '@modules/projects/projectCards';

// El Dashboard es un resumen: solo muestra los proyectos más recientes.
// El listado completo (con paginación) vive en la vista Proyectos.
const RECENT_PROJECTS_LIMIT = 6;

export function DashboardView() {
  const content = createElement('div');

  let projects = [];
  let disposed = false;

  // Referencias a los elementos que vamos a actualizar dinámicamente
  const projectCountEl = createElement('span');
  const ownTargetsCountEl = createElement('span');
  const scansCountEl = createElement('span');

  // Estadísticas reales calculadas desde los proyectos cargados
  const renderStats = () => {
    const total = projects.length;
    const withOwnTarget = projects.filter(project => Boolean(project.target_src)).length;
    const totalScans = projects.reduce(
      (sum, project) => sum + Math.max(0, Number(project.scan_count) || 0),
      0
    );

    projectCountEl.textContent = total.toLocaleString('es-ES');
    ownTargetsCountEl.textContent = withOwnTarget.toLocaleString('es-ES');
    scansCountEl.textContent = totalScans.toLocaleString('es-ES');
  };

  // Bienvenida
  const welcome = createElement('div');
  welcome.innerHTML = '<h2 style="font-size: 1.5rem; font-weight: 600;">Bienvenido a CTI AR Studio</h2><p style="color: var(--text-secondary); margin-top: 0.5rem;">Gestiona tus experiencias WebAR.</p>';
  content.appendChild(welcome);

  // Grid de Estadísticas
  const statsGrid = createElement('div', { classNames: ['grid'] });
  statsGrid.style.cssText = 'grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1.5rem; margin-top: 2rem;';

  const statsData = [
    { l: 'Proyectos Activos', ref: projectCountEl, c: 'var(--color-primary)' },
    { l: 'Targets AR propios', ref: ownTargetsCountEl, c: 'var(--color-secondary)' },
    { l: 'Escaneos acumulados', ref: scansCountEl, c: 'var(--color-tech-blue)' }
  ];

  statsData.forEach(s => {
    const card = createElement('div');
    card.style.cssText = 'background: var(--bg-secondary); padding: 1.5rem; border-radius: 0.75rem; border: 1px solid var(--border-primary);';

    const valueEl = s.ref;
    const labelEl = createElement('div', {
      content: s.l,
      attributes: { style: 'font-size: 0.875rem; color: var(--text-tertiary);' }
    });
    // Aplicar estilo al valor
    valueEl.style.cssText = `font-size: 2rem; font-weight: bold; color: ${s.c}; display: block; margin-top: 0.5rem;`;

    card.append(labelEl, valueEl);
    statsGrid.appendChild(card);
  });
  renderStats();
  content.appendChild(statsGrid);

  // Sección de proyectos recientes
  const projectsHeader = createElement('div', { classNames: ['projects-section__header'] });
  projectsHeader.appendChild(createElement('h2', {
    classNames: ['projects-section__title'],
    content: 'Mis Proyectos'
  }));

  const projectsTools = createElement('div', { classNames: ['projects-section__tools'] });
  const projectsHint = createElement('span', {
    classNames: ['projects-section__hint'],
    content: 'Los más recientes primero'
  });
  const viewAllBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Ver todos los proyectos',
    onClick: () => { window.location.hash = '/projects'; }
  });
  viewAllBtn.title = 'Ir al listado completo de proyectos';
  projectsTools.append(projectsHint, viewAllBtn);
  projectsHeader.appendChild(projectsTools);
  content.appendChild(projectsHeader);

  const projectsGrid = createElement('div', { classNames: ['grid', 'grid--cards'] });
  content.appendChild(projectsGrid);

  const renderState = (message, type) => {
    projectsGrid.innerHTML = '';
    projectsGrid.appendChild(createElement('div', {
      classNames: ['state-message', `state-message--${type}`],
      content: message
    }));
  };

  const renderProjects = () => {
    projectsGrid.innerHTML = '';

    if (!projects.length) {
      projectsHint.textContent = 'Sin proyectos todavía';
      viewAllBtn.textContent = 'Ver todos los proyectos';
      renderState('Todavía no tienes proyectos. Crea uno con el botón "Nuevo Proyecto".', 'empty');
      return;
    }

    const recent = projects.slice(0, RECENT_PROJECTS_LIMIT);
    projectsHint.textContent = projects.length > RECENT_PROJECTS_LIMIT
      ? `Mostrando los ${recent.length} más recientes de ${projects.length}`
      : `${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'} · más recientes primero`;
    viewAllBtn.textContent = `Ver todos los proyectos (${projects.length})`;

    recent.forEach(project => {
      projectsGrid.appendChild(createProjectCard(project, { onChanged: loadProjects }));
    });
  };

  const loadProjects = async () => {
    if (disposed) return;
    renderState('Cargando proyectos...', 'loading');

    try {
      const data = await listProjects();
      if (disposed) return;
      projects = Array.isArray(data) ? data : [];

      // Sincronizar el store con el listado cargado
      store.set('projects', projects.map(project => ({
        id: project.id,
        name: project.name,
        date: project.created_at ? project.created_at.split('T')[0] : ''
      })));

      renderStats();
      renderProjects();
    } catch (error) {
      if (disposed) return;
      console.error('Error cargando proyectos desde Supabase:', error);
      projects = [];
      store.set('projects', []);
      renderStats();
      projectsHint.textContent = 'Error al cargar';
      renderState(
        isSupabaseConfigured
          ? 'No pudimos cargar tus proyectos. Revisa tu conexión e inténtalo de nuevo.'
          : 'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env y reinicia Vite.',
        'error'
      );
    }
  };

  onViewCleanup(() => {
    disposed = true;
  });

  // Cargar los proyectos al entrar en la vista
  loadProjects();

  return View({
    title: 'Dashboard',
    description: 'Resumen de tu actividad',
    content: content,
    actions: [Button({
      variant: 'primary',
      label: 'Nuevo Proyecto',
      onClick: () => openCreateProjectModal({ onCreated: loadProjects })
    })]
  });
}
