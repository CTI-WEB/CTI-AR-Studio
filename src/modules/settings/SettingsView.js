import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import {
  listProjects,
  saveProjectBranding,
  uploadAssetFile,
  isSupabaseConfigured
} from '@core/database';

const LOGO_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif';
const DEFAULT_LOGO_HINT = 'PNG, JPG, WebP, GIF, AVIF o SVG. Se muestra en la pantalla de bienvenida (Splash) del Player.';

/**
 * Obtiene el proyecto solicitado en la URL de Configuración.
 * Soporta #/settings/<id>, #/settings?id=<id> y ?id=<id>.
 * @returns {string|null}
 */
const getProjectIdFromSettingsUrl = () => {
  const hash = window.location.hash.slice(1);
  const [path = '', queryString = ''] = hash.split('?');
  const segments = path.split('/').filter(Boolean);

  const queryId = new URLSearchParams(queryString).get('id')
    || new URLSearchParams(window.location.search).get('id');
  if (queryId) return queryId;

  if (segments[0] === 'settings' && segments[1]) {
    try {
      return decodeURIComponent(segments[1]);
    } catch (error) {
      return segments[1];
    }
  }
  return null;
};

/**
 * Refleja el proyecto seleccionado en la URL sin disparar hashchange
 * (evita que el Router vuelva a montar la vista).
 */
const writeProjectIdToSettingsUrl = (projectId) => {
  const target = projectId
    ? `#/settings/${encodeURIComponent(String(projectId))}`
    : '#/settings';

  if (window.location.hash === target) return;
  try {
    window.history.replaceState(null, '', target);
  } catch (error) {
    // noop: la vista sigue funcionando aunque el navegador bloquee replaceState
  }
};

const isImageFile = (file) => {
  if (!file) return false;
  return String(file.type || '').toLowerCase().startsWith('image/')
    || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file.name || '');
};

const getProjectBrand = (project) => ({
  brandName: project && typeof project.brand_name === 'string' ? project.brand_name : '',
  brandLogoUrl: project && typeof project.brand_logo_url === 'string' ? project.brand_logo_url.trim() : ''
});

export function SettingsView() {
  const content = createElement('div', { classNames: ['settings-page'] });

  let projects = [];
  let selectedProjectId = null;
  let selectedLogoUrl = '';
  let loading = true;
  let loadError = '';
  let uploading = false;
  let saving = false;
  let disposed = false;
  let feedbackTimer = 0;

  // ---------------------------------------------------------------------------
  // Estructura de la tarjeta de configuración de marca
  // ---------------------------------------------------------------------------
  const card = createElement('section', {
    classNames: ['settings-card'],
    attributes: { 'aria-labelledby': 'settings-brand-title' }
  });

  const head = createElement('div', { classNames: ['settings-card__head'] });
  head.append(
    createElement('h2', {
      classNames: ['settings-card__title'],
      attributes: { id: 'settings-brand-title' },
      content: 'Identidad de Marca'
    }),
    createElement('p', {
      classNames: ['settings-card__hint'],
      content: 'Nombre y logo que se muestran en la pantalla de bienvenida de tus experiencias AR.'
    })
  );
  card.appendChild(head);

  // Selector de proyecto (la configuración de marca es por proyecto)
  const projectField = createElement('div', { classNames: ['settings-field'] });
  projectField.appendChild(createElement('label', {
    attributes: { for: 'settings-project-select' },
    content: 'Proyecto'
  }));
  const projectSelect = createElement('select', {
    classNames: ['settings-select'],
    attributes: { id: 'settings-project-select', name: 'project' }
  });
  projectField.appendChild(projectSelect);
  projectField.appendChild(createElement('p', {
    classNames: ['settings-hint'],
    content: 'Selecciona el proyecto cuya marca quieres personalizar.'
  }));
  card.appendChild(projectField);

  // Estado de carga
  const loadingState = createElement('p', {
    classNames: ['settings-state'],
    attributes: { role: 'status' },
    content: 'Cargando proyectos...'
  });
  card.appendChild(loadingState);

  // Estado vacío / error de carga
  const emptyState = createElement('div', { classNames: ['settings-empty'] });
  const emptyMessage = createElement('p', { classNames: ['settings-empty__text'] });
  const goProjectsBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Ir a Proyectos',
    onClick: () => { window.location.hash = '/projects'; }
  });
  emptyState.append(emptyMessage, goProjectsBtn);
  emptyState.hidden = true;
  card.appendChild(emptyState);

  // Campos de marca: Nombre de Marca + Logo del Splash
  const fields = createElement('div', { classNames: ['settings-fields'] });

  const brandNameField = createElement('div', { classNames: ['settings-field'] });
  brandNameField.appendChild(createElement('label', {
    attributes: { for: 'settings-brand-name' },
    content: 'Nombre de Marca'
  }));
  const brandNameInput = createElement('input', {
    classNames: ['settings-input'],
    attributes: {
      id: 'settings-brand-name',
      name: 'brandName',
      type: 'text',
      placeholder: 'CTI AR Studio',
      maxlength: '80',
      autocomplete: 'off'
    }
  });
  brandNameField.appendChild(brandNameInput);
  fields.appendChild(brandNameField);

  const brandLogoField = createElement('div', { classNames: ['settings-field', 'settings-logo-field'] });
  brandLogoField.appendChild(createElement('label', {
    attributes: { for: 'settings-brand-logo' },
    content: 'Logo del Splash'
  }));

  const logoPreviewWrap = createElement('div', { classNames: ['settings-logo-preview'] });
  const logoPreview = createElement('img', {
    classNames: ['settings-logo-image'],
    attributes: { alt: 'Vista previa del logo del Splash' }
  });
  logoPreviewWrap.appendChild(logoPreview);
  logoPreviewWrap.hidden = true;

  const logoActions = createElement('div', { classNames: ['settings-logo-actions'] });
  const logoInput = createElement('input', {
    classNames: ['settings-file'],
    attributes: {
      id: 'settings-brand-logo',
      name: 'brandLogo',
      type: 'file',
      accept: LOGO_ACCEPT,
      tabindex: '-1'
    }
  });
  const uploadLogoBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Subir logo',
    className: 'settings-logo-upload',
    onClick: () => {
      if (!uploading && !saving && selectedProjectId) logoInput.click();
    }
  });
  uploadLogoBtn.setAttribute('type', 'button');
  uploadLogoBtn.id = 'settings-logo-upload';

  const removeLogoBtn = Button({
    variant: 'ghost',
    size: 'sm',
    label: 'Quitar logo',
    className: 'settings-logo-remove',
    onClick: () => {
      if (uploading || saving) return;
      selectedLogoUrl = '';
      syncLogoPreview();
      logoHint.textContent = 'Logo quitado. Pulsa "Guardar Cambios" para aplicarlo.';
      showFeedback('');
    }
  });
  removeLogoBtn.setAttribute('type', 'button');
  removeLogoBtn.id = 'settings-logo-remove';
  removeLogoBtn.hidden = true;

  logoActions.append(uploadLogoBtn, removeLogoBtn, logoInput);

  const logoHint = createElement('p', {
    classNames: ['settings-hint'],
    attributes: { id: 'settings-logo-hint' },
    content: DEFAULT_LOGO_HINT
  });

  brandLogoField.append(logoPreviewWrap, logoActions, logoHint);
  fields.appendChild(brandLogoField);
  card.appendChild(fields);

  // Acciones: botón Guardar Cambios + feedback
  const actions = createElement('div', { classNames: ['settings-actions'] });
  actions.appendChild(createElement('p', {
    classNames: ['settings-actions__note'],
    content: 'Los cambios se guardan en este proyecto y se verán en el Splash del Player.'
  }));

  const saveBtn = Button({
    variant: 'primary',
    label: 'Guardar Cambios',
    className: 'settings-save-btn',
    onClick: () => { void handleSaveChanges(); }
  });
  saveBtn.setAttribute('type', 'button');
  saveBtn.id = 'settings-save-btn';
  actions.appendChild(saveBtn);
  card.appendChild(actions);

  const feedback = createElement('p', {
    classNames: ['settings-feedback'],
    attributes: { role: 'status', 'aria-live': 'polite' }
  });
  feedback.hidden = true;
  card.appendChild(feedback);

  content.appendChild(card);

  // ---------------------------------------------------------------------------
  // Helpers de UI
  // ---------------------------------------------------------------------------
  const showFeedback = (message, type = 'success') => {
    if (feedbackTimer) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = 0;
    }

    if (!message) {
      feedback.hidden = true;
      feedback.textContent = '';
      feedback.classList.remove('is-success', 'is-error');
      return;
    }

    feedback.textContent = message;
    feedback.hidden = false;
    feedback.classList.toggle('is-success', type === 'success');
    feedback.classList.toggle('is-error', type === 'error');

    if (type === 'success') {
      feedbackTimer = window.setTimeout(() => {
        feedbackTimer = 0;
        if (!disposed) feedback.hidden = true;
      }, 4000);
    }
  };

  const syncLogoPreview = () => {
    const url = selectedLogoUrl.trim();
    if (url) {
      if (logoPreview.getAttribute('src') !== url) logoPreview.src = url;
      logoPreview.hidden = false;
      logoPreviewWrap.hidden = false;
      removeLogoBtn.hidden = false;
    } else {
      logoPreview.removeAttribute('src');
      logoPreview.hidden = true;
      logoPreviewWrap.hidden = true;
      removeLogoBtn.hidden = true;
    }
  };

  logoPreview.addEventListener('error', () => {
    logoPreview.hidden = true;
  });

  const hasActiveProject = () => Boolean(selectedProjectId) && !loading && !loadError;

  const syncControls = () => {
    const busy = saving || uploading;
    const projectReady = hasActiveProject();

    projectSelect.disabled = loading || busy || projects.length === 0;
    brandNameInput.disabled = !projectReady || busy;
    logoInput.disabled = !projectReady || busy;
    uploadLogoBtn.disabled = !projectReady || busy;
    removeLogoBtn.disabled = !projectReady || busy;
    saveBtn.disabled = !projectReady || busy;

    uploadLogoBtn.textContent = uploading ? 'Subiendo...' : 'Subir logo';
    saveBtn.textContent = saving ? 'Guardando...' : 'Guardar Cambios';
    saveBtn.setAttribute('aria-busy', saving ? 'true' : 'false');
  };

  const renderProjectState = () => {
    loadingState.hidden = !loading;
    loadingState.textContent = 'Cargando proyectos...';

    if (loadError) {
      emptyMessage.textContent = loadError;
      emptyState.hidden = false;
      fields.hidden = true;
      actions.hidden = true;
      return;
    }

    if (!loading && projects.length === 0) {
      emptyMessage.textContent = 'Todavía no tienes proyectos. Crea uno desde el Dashboard para configurar su marca.';
      emptyState.hidden = false;
      fields.hidden = true;
      actions.hidden = true;
      return;
    }

    emptyState.hidden = true;
    fields.hidden = loading || !selectedProjectId;
    actions.hidden = loading || !selectedProjectId;
  };

  const renderProjectOptions = () => {
    projectSelect.innerHTML = '';

    if (!projects.length) {
      projectSelect.appendChild(createElement('option', {
        attributes: { value: '' },
        content: loading ? 'Cargando...' : 'Sin proyectos'
      }));
      projectSelect.value = '';
      return;
    }

    projects.forEach((project) => {
      const name = typeof project.name === 'string' && project.name.trim()
        ? project.name.trim()
        : 'Proyecto sin nombre';
      projectSelect.appendChild(createElement('option', {
        attributes: { value: String(project.id) },
        content: name
      }));
    });

    projectSelect.value = selectedProjectId ? String(selectedProjectId) : '';
  };

  const applySelectedProject = () => {
    const project = projects.find((item) => String(item.id) === String(selectedProjectId));
    const { brandName, brandLogoUrl } = getProjectBrand(project);

    brandNameInput.value = brandName;
    selectedLogoUrl = brandLogoUrl;
    logoHint.textContent = DEFAULT_LOGO_HINT;
    syncLogoPreview();

    if (selectedProjectId) {
      store.set('currentProjectId', selectedProjectId);
      store.set('brandName', brandName);
      store.set('brandLogoUrl', brandLogoUrl);
    }
  };

  // ---------------------------------------------------------------------------
  // Carga inicial
  // ---------------------------------------------------------------------------
  const loadProjects = async () => {
    loading = true;
    loadError = '';
    renderProjectState();
    renderProjectOptions();
    syncControls();

    if (!isSupabaseConfigured) {
      loading = false;
      loadError = 'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env y reinicia Vite.';
      renderProjectState();
      renderProjectOptions();
      syncControls();
      return;
    }

    try {
      const data = await listProjects();
      if (disposed) return;

      projects = Array.isArray(data) ? data : [];

      const urlProjectId = getProjectIdFromSettingsUrl();
      const storedProjectId = store.get('currentProjectId');
      const candidateIds = [urlProjectId, storedProjectId]
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map((id) => String(id));

      const matchedId = candidateIds.find((id) => projects.some((project) => String(project.id) === id));
      selectedProjectId = matchedId || (projects[0] ? String(projects[0].id) : null);

      loading = false;
      renderProjectOptions();
      renderProjectState();

      if (selectedProjectId) {
        writeProjectIdToSettingsUrl(selectedProjectId);
        applySelectedProject();
      }

      syncControls();
    } catch (error) {
      if (disposed) return;
      console.error('Error cargando los proyectos en Configuración:', error);
      loading = false;
      loadError = 'No pudimos cargar tus proyectos. Revisa tu conexión e inténtalo de nuevo.';
      renderProjectState();
      renderProjectOptions();
      syncControls();
    }
  };

  // ---------------------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------------------
  projectSelect.addEventListener('change', () => {
    if (saving || uploading) return;
    const nextId = projectSelect.value;
    if (!nextId || nextId === selectedProjectId) return;

    selectedProjectId = nextId;
    writeProjectIdToSettingsUrl(selectedProjectId);
    applySelectedProject();
    showFeedback('');
    syncControls();
  });

  brandNameInput.addEventListener('input', () => {
    if (!feedback.hidden) showFeedback('');
  });

  logoInput.addEventListener('change', async () => {
    const file = logoInput.files && logoInput.files[0];
    if (!file) return;

    if (!isImageFile(file)) {
      showFeedback('Selecciona un archivo de imagen (PNG, JPG, WebP, GIF, AVIF o SVG).', 'error');
      logoInput.value = '';
      return;
    }

    const projectId = selectedProjectId;
    if (!projectId || uploading || saving) {
      logoInput.value = '';
      return;
    }

    uploading = true;
    showFeedback('');
    logoHint.textContent = `Subiendo ${file.name}...`;
    syncControls();

    try {
      const url = await uploadAssetFile(file, projectId);
      if (disposed) return;

      if (String(selectedProjectId) !== String(projectId)) return;

      selectedLogoUrl = url;
      syncLogoPreview();
      logoHint.textContent = `Logo subido: ${file.name}. Pulsa "Guardar Cambios" para aplicarlo.`;
    } catch (error) {
      if (disposed) return;
      console.error('Error subiendo el logo del Splash:', error);
      const detail = error && error.message ? ` (${error.message})` : '';
      logoHint.textContent = DEFAULT_LOGO_HINT;
      showFeedback(`No se pudo subir el logo${detail}. Revisa Supabase → Storage.`, 'error');
    } finally {
      uploading = false;
      if (!disposed) {
        logoInput.value = '';
        syncControls();
      }
    }
  });

  async function handleSaveChanges() {
    if (saving || uploading || loading || disposed) return;

    const projectId = selectedProjectId;
    if (!projectId) {
      showFeedback('Selecciona un proyecto para guardar su configuración.', 'error');
      return;
    }

    const brandName = brandNameInput.value.trim();
    const brandLogoUrl = selectedLogoUrl.trim();

    saving = true;
    showFeedback('');
    syncControls();

    try {
      await saveProjectBranding(projectId, { brandName, brandLogoUrl });
      if (disposed) return;

      const project = projects.find((item) => String(item.id) === String(projectId));
      if (project) {
        project.brand_name = brandName || null;
        project.brand_logo_url = brandLogoUrl || null;
      }

      if (String(store.get('currentProjectId') || '') === String(projectId)) {
        store.set('brandName', brandName);
        store.set('brandLogoUrl', brandLogoUrl);
      }

      brandNameInput.value = brandName;
      selectedLogoUrl = brandLogoUrl;
      syncLogoPreview();
      showFeedback('Cambios guardados correctamente.', 'success');
    } catch (error) {
      if (disposed) return;
      console.error('Error guardando la configuración de marca:', error);
      showFeedback('No se pudieron guardar los cambios. Revisa tu conexión e inténtalo de nuevo.', 'error');
    } finally {
      saving = false;
      if (!disposed) syncControls();
    }
  }

  onViewCleanup(() => {
    disposed = true;
    if (feedbackTimer) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = 0;
    }
  });

  syncLogoPreview();
  void loadProjects();

  return View({
    title: 'Configuración',
    description: 'Personaliza la identidad de marca de tus proyectos AR.',
    content
  });
}
