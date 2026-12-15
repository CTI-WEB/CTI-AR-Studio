import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { Modal } from '@components/Modal';
import { store } from '@core/Store';

export function DashboardView() {
  const content = createElement('div');
  
  // Referencias a los elementos que vamos a actualizar dinámicamente
  const projectCountEl = createElement('span'); 
  const pubCountEl = createElement('span');

  // Función para renderizar las estadísticas
  const renderStats = () => {
    const projects = store.get('projects');
    projectCountEl.textContent = projects.length;
    // Simulamos que cada proyecto tiene 4 publicaciones promedio
    pubCountEl.textContent = projects.length * 4; 
  };

  // Bienvenida
  const welcome = createElement('div');
  welcome.innerHTML = '<h2 style="font-size: 1.5rem; font-weight: 600;">Bienvenido a CTI AR Studio</h2><p style="color: var(--text-secondary); margin-top: 0.5rem;">Gestiona tus experiencias WebAR.</p>';
  content.appendChild(welcome);

  // Grid de Estadísticas
  const statsGrid = createElement('div');
  statsGrid.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1.5rem; margin-top: 2rem;';
  
  const statsData = [
    { l: 'Proyectos Activos', ref: projectCountEl, c: 'var(--color-primary)' },
    { l: 'Publicaciones WebAR', ref: pubCountEl, c: 'var(--color-secondary)' },
    { l: 'Plantillas', v: '5', c: 'var(--color-tech-blue)' },
    { l: 'Recursos', v: '48', c: 'var(--color-accent)' }
  ];

  statsData.forEach(s => {
    const card = createElement('div');
    card.style.cssText = 'background: var(--bg-secondary); padding: 1.5rem; border-radius: 0.75rem; border: 1px solid var(--border-primary);';
    
    const valueEl = s.ref ? s.ref : createElement('span');
    if (!s.ref) valueEl.textContent = s.v;
    else renderStats(); // Renderizar valor inicial

    card.innerHTML = `<div style="font-size: 0.875rem; color: var(--text-tertiary);">${s.l}</div>`;
    card.appendChild(valueEl);
    // Aplicar estilo al valor
    valueEl.style.cssText = `font-size: 2rem; font-weight: bold; color: ${s.c}; display: block; margin-top: 0.5rem;`;
    
    statsGrid.appendChild(card);
  });
  content.appendChild(statsGrid);

  // Suscribirse a cambios en 'projects' para actualizar la UI automáticamente
  store.subscribe('projects', () => {
    renderStats();
  });

  // Lógica del Modal
  const openModal = () => {
    const input = createElement('input');
    input.setAttribute('type', 'text');
    input.setAttribute('placeholder', 'Nombre del proyecto');
    input.style.cssText = 'width: 100%; padding: 0.75rem; border: 1px solid var(--border-primary); border-radius: 0.375rem; margin-bottom: 1rem; background: var(--bg-primary); color: var(--text-primary);';

    const modal = Modal({
      title: 'Nuevo Proyecto',
      content: input,
      actions: [
        Button({ variant: 'outline', label: 'Cancelar', onClick: () => document.body.removeChild(modal) }),
        Button({ variant: 'primary', label: 'Crear', onClick: () => {
          if (input.value.trim()) {
            // Guardar en el Store
            store.addProject({
              id: Date.now(),
              name: input.value,
              date: new Date().toISOString().split('T')[0]
            });
            document.body.removeChild(modal);
          }
        }})
      ],
      onClose: () => document.body.removeChild(modal)
    });
    document.body.appendChild(modal);
    input.focus();
  };

  return View({
    title: 'Dashboard',
    description: 'Resumen de tu actividad',
    content: content,
    actions: [Button({ variant: 'primary', label: 'Nuevo Proyecto', onClick: openModal })]
  });
}