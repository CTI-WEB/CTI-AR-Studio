import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import {
  listProjects,
  getStorageUsage,
  getProjectCount,
  isSupabaseConfigured
} from '@core/database';
import {
  createProjectCard,
  openCreateProjectModal
} from '@modules/projects/projectCards';

// El Dashboard es un resumen: solo muestra los proyectos más recientes.
// El listado completo (con paginación) vive en la vista Proyectos.
const RECENT_PROJECTS_LIMIT = 6;

// Límite del plan gratuito de Supabase para Storage y umbrales de color.
const STORAGE_FREE_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GB
const STORAGE_WARN_RATIO = 0.5;
const STORAGE_DANGER_RATIO = 0.8;

/**
 * Formatea una cantidad de bytes en una unidad legible (B, KB, MB, GB...).
 * Ej.: 471859200 -> "450 MB".
 */
const formatStorageSize = (bytes) => {
  const value = Math.max(0, Number(bytes) || 0);
  if (value === 0) return '0 MB';
  if (value < 1024) return `${Math.round(value)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unitIndex = -1;

  do {
    size /= 1024;
    unitIndex += 1;
  } while (size >= 1024 && unitIndex < units.length - 1);

  const decimals = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  const formatted = Number(size.toFixed(decimals)).toLocaleString('es-ES', {
    maximumFractionDigits: decimals
  });
  return `${formatted} ${units[unitIndex]}`;
};

// Verde (<50%), amarillo (50-80%), rojo (>80%).
const getStorageLevel = (ratio) => {
  if (ratio > STORAGE_DANGER_RATIO) return 'danger';
  if (ratio >= STORAGE_WARN_RATIO) return 'warn';
  return 'ok';
};

export function DashboardView() {
  const content = createElement('div', { classNames: ['dashboard'] });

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
  const welcome = createElement('div', { classNames: ['dashboard-welcome'] });
  welcome.append(
    createElement('h2', {
      classNames: ['dashboard-welcome__title'],
      content: 'Bienvenido a CTI AR Studio'
    }),
    createElement('p', {
      classNames: ['dashboard-welcome__text'],
      content: 'Gestiona tus experiencias WebAR.'
    })
  );
  content.appendChild(welcome);

  // -------------------------------------------------------------------------
  // Monitor de uso de recursos (Storage + proyectos)
  // Se consulta una sola vez al cargar el Dashboard.
  // -------------------------------------------------------------------------
  const usageSection = createElement('section', {
    classNames: ['usage-monitor'],
    attributes: { 'aria-labelledby': 'usage-monitor-title' }
  });

  const usageHeading = createElement('div');
  usageHeading.append(
    createElement('h2', {
      classNames: ['usage-monitor__title'],
      attributes: { id: 'usage-monitor-title' },
      content: 'Uso de Recursos'
    }),
    createElement('p', {
      classNames: ['usage-monitor__subtitle'],
      content: 'Estado del Sistema · Plan gratuito de Supabase'
    })
  );
  const usageHeader = createElement('div', { classNames: ['usage-monitor__header'] });
  usageHeader.append(
    usageHeading,
    createElement('span', {
      classNames: ['usage-monitor__badge'],
      content: 'Límite Free · 1 GB'
    })
  );

  const usageGrid = createElement('div', { classNames: ['usage-monitor__grid'] });

  // Indicador 1: almacenamiento usado en los buckets de Supabase Storage
  const storageCard = createElement('article', {
    classNames: ['usage-card', 'usage-card--storage'],
    attributes: { 'aria-label': 'Almacenamiento' }
  });
  const storageHead = createElement('div', { classNames: ['usage-card__head'] });
  const storagePercentEl = createElement('span', {
    classNames: ['usage-card__percent'],
    content: '—'
  });
  storageHead.append(
    createElement('span', {
      classNames: ['usage-card__label'],
      content: 'Almacenamiento'
    }),
    storagePercentEl
  );
  const storageValueEl = createElement('p', {
    classNames: ['usage-card__value'],
    content: 'Calculando uso...'
  });
  const storageProgress = createElement('div', {
    classNames: ['usage-progress'],
    attributes: {
      role: 'progressbar',
      'aria-label': 'Uso de almacenamiento de Supabase',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
      'aria-valuetext': 'Calculando uso de almacenamiento'
    }
  });
  const storageProgressFill = createElement('div', {
    classNames: ['usage-progress__fill']
  });
  storageProgress.appendChild(storageProgressFill);
  const storageHint = createElement('p', {
    classNames: ['usage-card__hint'],
    content: 'Consultando buckets ar-assets y ar-targets...'
  });
  storageCard.append(storageHead, storageValueEl, storageProgress, storageHint);

  // Indicador 2: cantidad de proyectos en la base de datos
  const databaseCard = createElement('article', {
    classNames: ['usage-card', 'usage-card--database'],
    attributes: { 'aria-label': 'Base de Datos' }
  });
  const databaseHead = createElement('div', { classNames: ['usage-card__head'] });
  databaseHead.appendChild(createElement('span', {
    classNames: ['usage-card__label'],
    content: 'Base de Datos'
  }));
  const databaseValueEl = createElement('p', {
    classNames: ['usage-card__value'],
    content: 'Cargando...'
  });
  const databaseHint = createElement('p', {
    classNames: ['usage-card__hint'],
    content: 'Consultando proyectos en Supabase...'
  });
  databaseCard.append(databaseHead, databaseValueEl, databaseHint);

  usageGrid.append(storageCard, databaseCard);
  usageSection.append(usageHeader, usageGrid);
  content.appendChild(usageSection);

  const renderStorageUsage = (bytes) => {
    const used = Math.max(0, Number(bytes) || 0);
    const ratio = used / STORAGE_FREE_LIMIT_BYTES;
    const clampedPercent = Math.min(100, Math.max(0, ratio * 100));
    // Redondeo hacia arriba para no subestimar el uso (y que >80 % nunca
    // se muestre como "80 %").
    const percentLabel = `${Math.ceil(ratio * 100)}%`;
    const level = getStorageLevel(ratio);

    storageCard.classList.remove('is-error');
    storageCard.dataset.level = level;
    storageProgressFill.style.width = `${clampedPercent.toFixed(2)}%`;
    storagePercentEl.textContent = percentLabel;
    storageValueEl.textContent = `${formatStorageSize(used)} usados de 1 GB`;

    const remaining = STORAGE_FREE_LIMIT_BYTES - used;
    storageHint.textContent = remaining >= 0
      ? `Quedan ${formatStorageSize(remaining)} disponibles en el plan gratuito.`
      : `Límite gratuito superado por ${formatStorageSize(-remaining)}.`;

    storageProgress.setAttribute('aria-valuenow', String(Math.ceil(clampedPercent)));
    storageProgress.setAttribute('aria-valuetext', `${storageValueEl.textContent} (${percentLabel})`);
  };

  const renderStorageError = (error) => {
    console.error('Error consultando el almacenamiento de Supabase:', error);
    storageCard.classList.add('is-error');
    delete storageCard.dataset.level;
    storageProgressFill.style.width = '0%';
    storagePercentEl.textContent = '—';
    storageValueEl.textContent = 'Almacenamiento no disponible';
    storageHint.textContent = 'No se pudo consultar Supabase Storage.';
    storageProgress.setAttribute('aria-valuenow', '0');
    storageProgress.setAttribute('aria-valuetext', 'Almacenamiento no disponible');
  };

  const renderProjectCount = (count) => {
    const total = Math.max(0, Math.floor(Number(count) || 0));
    databaseCard.classList.remove('is-error');
    databaseValueEl.textContent = total === 1
      ? '1 proyecto creado'
      : `${total.toLocaleString('es-ES')} proyectos creados`;
    databaseHint.textContent = 'Proyectos almacenados en la tabla projects de Supabase.';
  };

  const renderProjectCountError = (error) => {
    console.error('Error consultando el contador de proyectos:', error);
    databaseCard.classList.add('is-error');
    databaseValueEl.textContent = 'Contador no disponible';
    databaseHint.textContent = 'No se pudo consultar la tabla projects.';
  };

  const loadSystemUsage = async () => {
    const [storageResult, countResult] = await Promise.allSettled([
      getStorageUsage(),
      getProjectCount()
    ]);

    if (disposed) return;

    if (storageResult.status === 'fulfilled') renderStorageUsage(storageResult.value);
    else renderStorageError(storageResult.reason);

    if (countResult.status === 'fulfilled') renderProjectCount(countResult.value);
    else renderProjectCountError(countResult.reason);
  };

  // Sección inferior del Dashboard: estadísticas + proyectos recientes.
  // En móvil ocupa su propia fila dentro del grid de `.dashboard`.
  const projectsSection = createElement('section', {
    classNames: ['dashboard-projects'],
    attributes: { 'aria-labelledby': 'dashboard-projects-title' }
  });

  // Grid de Estadísticas
  const statsGrid = createElement('div', { classNames: ['grid', 'dashboard-stats'] });

  const statsData = [
    { l: 'Proyectos Activos', ref: projectCountEl, modifier: 'primary' },
    { l: 'Targets AR propios', ref: ownTargetsCountEl, modifier: 'secondary' },
    { l: 'Escaneos acumulados', ref: scansCountEl, modifier: 'info' }
  ];

  statsData.forEach(({ l, ref, modifier }) => {
    const card = createElement('div', { classNames: ['stat-card'] });
    const labelEl = createElement('div', {
      classNames: ['stat-card__label'],
      content: l
    });
    ref.classList.add('stat-card__value', `stat-card__value--${modifier}`);

    card.append(labelEl, ref);
    statsGrid.appendChild(card);
  });
  renderStats();
  projectsSection.appendChild(statsGrid);

  // Sección de proyectos recientes
  const projectsHeader = createElement('div', { classNames: ['projects-section__header'] });
  projectsHeader.appendChild(createElement('h2', {
    classNames: ['projects-section__title'],
    attributes: { id: 'dashboard-projects-title' },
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
  projectsSection.appendChild(projectsHeader);

  const projectsGrid = createElement('div', { classNames: ['grid', 'grid--cards'] });
  projectsSection.appendChild(projectsGrid);
  content.appendChild(projectsSection);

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

  // Cargar los proyectos al entrar en la vista y, en paralelo, el monitor
  // de recursos. El monitor solo se consulta una vez por carga del Dashboard.
  loadSystemUsage();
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
