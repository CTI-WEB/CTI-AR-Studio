import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import { listProjects, isSupabaseConfigured } from '@core/database';
import { createProjectCard, openCreateProjectModal } from './projectCards';

const PROJECTS_PER_PAGE = 12;

export function ProjectsView() {
  const content = createElement('div');

  const summary = createElement('p', {
    classNames: ['projects-page__summary'],
    attributes: { 'aria-live': 'polite' }
  });
  const grid = createElement('div', { classNames: ['grid', 'grid--cards', 'grid--projects'] });
  const pagination = createElement('nav', {
    classNames: ['projects-pagination'],
    attributes: { 'aria-label': 'Paginación de proyectos' }
  });

  content.append(summary, grid, pagination);

  let projects = [];
  let currentPage = 1;
  let disposed = false;

  onViewCleanup(() => { disposed = true; });

  const renderState = (message, type) => {
    grid.innerHTML = '';
    grid.appendChild(createElement('div', {
      classNames: ['state-message', `state-message--${type}`],
      content: message
    }));
  };

  const renderPagination = (totalPages) => {
    pagination.innerHTML = '';
    if (totalPages <= 1) return;

    const prevBtn = Button({
      variant: 'outline',
      size: 'sm',
      label: 'Anterior',
      onClick: () => {
        if (currentPage <= 1) return;
        currentPage -= 1;
        renderPage();
        grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    prevBtn.disabled = currentPage === 1;

    const info = createElement('span', {
      classNames: ['projects-pagination__info'],
      content: `Página ${currentPage} de ${totalPages}`
    });

    const nextBtn = Button({
      variant: 'outline',
      size: 'sm',
      label: 'Siguiente',
      onClick: () => {
        if (currentPage >= totalPages) return;
        currentPage += 1;
        renderPage();
        grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    nextBtn.disabled = currentPage === totalPages;

    pagination.append(prevBtn, info, nextBtn);
  };

  const renderPage = () => {
    const total = projects.length;
    if (!total) {
      summary.textContent = '';
      pagination.innerHTML = '';
      renderState('Todavía no tienes proyectos. Crea uno con el botón "Nuevo Proyecto".', 'empty');
      return;
    }

    const totalPages = Math.max(1, Math.ceil(total / PROJECTS_PER_PAGE));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const start = (currentPage - 1) * PROJECTS_PER_PAGE;
    const pageProjects = projects.slice(start, start + PROJECTS_PER_PAGE);

    grid.innerHTML = '';
    pageProjects.forEach(project => {
      grid.appendChild(createProjectCard(project, { onChanged: loadProjects }));
    });

    summary.textContent = `Mostrando ${start + 1}–${start + pageProjects.length} de ${total} ${total === 1 ? 'proyecto' : 'proyectos'}`;
    renderPagination(totalPages);
  };

  const loadProjects = async () => {
    if (disposed) return;
    renderState('Cargando proyectos...', 'loading');
    summary.textContent = '';
    pagination.innerHTML = '';

    try {
      const data = await listProjects();
      if (disposed) return;
      projects = Array.isArray(data) ? data : [];

      // Mantener el store sincronizado (estadísticas del Dashboard, etc.)
      store.set('projects', projects.map(project => ({
        id: project.id,
        name: project.name,
        date: project.created_at ? project.created_at.split('T')[0] : ''
      })));

      renderPage();
    } catch (error) {
      if (disposed) return;
      console.error('Error cargando proyectos desde Supabase:', error);
      projects = [];
      store.set('projects', []);
      summary.textContent = '';
      pagination.innerHTML = '';
      renderState(
        isSupabaseConfigured
          ? 'No pudimos cargar tus proyectos. Revisa tu conexión e inténtalo de nuevo.'
          : 'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env y reinicia Vite.',
        'error'
      );
    }
  };

  loadProjects();

  return View({
    title: 'Mis Proyectos',
    description: 'Todos tus proyectos WebAR: edita, comparte, crea targets y revisa sus escaneos.',
    content,
    actions: [Button({
      variant: 'primary',
      label: 'Nuevo Proyecto',
      onClick: () => openCreateProjectModal({
        onCreated: async () => {
          currentPage = 1;
          await loadProjects();
        }
      })
    })]
  });
}
