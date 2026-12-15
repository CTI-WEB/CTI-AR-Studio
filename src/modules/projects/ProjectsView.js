import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { store } from '@core/Store';

export function ProjectsView() {
  const content = createElement('div');
  
  // Contenedor para la lista
  const listContainer = createElement('div', { 
    classNames: ['projects-list'],
    attributes: { style: 'display: flex; flex-direction: column; gap: 1rem; margin-top: 2rem;' }
  });

  // Función para renderizar la lista
  const renderList = () => {
    listContainer.innerHTML = ''; // Limpiar lista actual
    const projects = store.get('projects');

    if (projects.length === 0) {
      listContainer.innerHTML = '<p style="color: var(--text-tertiary); text-align: center;">No hay proyectos creados aún.</p>';
      return;
    }

    projects.forEach(project => {
      const card = createElement('div');
      card.style.cssText = `
        background: var(--bg-secondary);
        padding: 1.5rem;
        border-radius: var(--radius-lg);
        border: 1px solid var(--border-primary);
        display: flex;
        justify-content: space-between;
        align-items: center;
      `;
      
      card.innerHTML = `
        <div>
          <h3 style="font-weight: 600; color: var(--text-primary);">${project.name}</h3>
          <span style="font-size: 0.875rem; color: var(--text-tertiary);">Creado: ${project.date}</span>
        </div>
        <div style="display: flex; gap: 0.5rem;">
          <button class="btn btn--outline btn--sm">Editar</button>
          <button class="btn btn--ghost btn--sm" style="color: var(--color-error);">Eliminar</button>
        </div>
      `;
      listContainer.appendChild(card);
    });
  };

  // Renderizar inicial
  renderList();

  // Suscribirse a cambios para actualizar la lista automáticamente
  store.subscribe('projects', renderList);

  content.appendChild(listContainer);

  return View({
    title: 'Mis Proyectos',
    description: 'Administra y edita tus experiencias WebAR',
    content
  });
}