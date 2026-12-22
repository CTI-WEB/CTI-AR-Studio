import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { Modal } from '@components/Modal';
import { store } from '@core/Store';
import QRCode from 'qrcode';
import {
  listProjects,
  createProject,
  deleteProject,
  updateProjectTarget,
  uploadTargetFile,
  listProjectScans,
  isSupabaseConfigured
} from '@core/database';
import {
  MINDAR_ONLINE_COMPILER_URL,
  buildMindFileName,
  compileImageFileToMind,
  isMindarCompilerAvailable,
  isSupportedTargetImage
} from '@utils/mindarTargetCompiler';

const formatDate = (value) => {
  if (!value) return 'Fecha desconocida';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
  return date.toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
};

const formatScanDateTime = (value) => {
  if (!value) return 'Fecha desconocida';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
  return date.toLocaleString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const formatScanCount = (value) => {
  const count = Math.max(0, Number(value) || 0);
  return `${count.toLocaleString('es-ES')} ${count === 1 ? 'escaneo' : 'escaneos'}`;
};

const normalizeScanCountry = (value) => {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
};

const buildPlayerUrl = (projectId) => {
  // Mantiene el subpath si la app se publica en una carpeta (p. ej. /ar/),
  // pero en localhost genera exactamente origin + /#/player/<id>.
  const path = window.location.pathname.replace(/\/index\.html?$/i, '/');
  const basePath = path.endsWith('/') ? path : `${path}/`;
  return `${window.location.origin}${basePath}#/player/${encodeURIComponent(String(projectId))}`;
};

const isLocalDevHost = () => {
  const host = String(window.location.hostname || '').toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
  if (host.endsWith('.localhost') || host.endsWith('.local')) return true;
  return /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
};

const getTunnelCommand = () => {
  // `npm run tunnel` ejecuta `ngrok http 3000`. Si Vite corre en otro puerto,
  // se muestra el comando ngrok directo con ese puerto.
  const port = window.location.port || '3000';
  return port === '3000' ? 'npm run tunnel' : `ngrok http ${port}`;
};

const copyToClipboard = async (text) => {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', '');
  helper.style.cssText = 'position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none;';
  document.body.appendChild(helper);
  helper.select();
  const copied = document.execCommand('copy');
  helper.remove();
  if (!copied) throw new Error('El navegador no permitió copiar al portapapeles');
};

const flashCopied = (button, defaultLabel) => {
  button.textContent = '¡Copiado!';
  window.setTimeout(() => {
    button.textContent = defaultLabel;
  }, 1800);
};

const appendTunnelHint = (parent) => {
  if (!isLocalDevHost()) return;

  const command = getTunnelCommand();
  const tunnel = createElement('div', { classNames: ['qr-modal__tunnel'] });

  tunnel.appendChild(createElement('p', {
    classNames: ['qr-modal__tunnel-title'],
    content: '¿Probar en un celular real?'
  }));
  tunnel.appendChild(createElement('p', {
    classNames: ['qr-modal__tunnel-text'],
    content: 'Estás en localhost: el móvil no puede abrir esta URL y la cámara necesita HTTPS. Ejecuta el túnel de ngrok en otra terminal, abre este Dashboard desde la URL https://…ngrok-free.app (pulsa «Visit Site» si ngrok lo pide) y vuelve a generar el QR para que apunte al túnel.'
  }));
  tunnel.appendChild(createElement('p', {
    classNames: ['qr-modal__tunnel-text', 'qr-modal__tunnel-note'],
    content: 'Solo la primera vez: ngrok config add-authtoken <TU_TOKEN> con tu token gratuito de dashboard.ngrok.com.'
  }));

  const commandRow = createElement('div', { classNames: ['qr-modal__command-row'] });
  commandRow.appendChild(createElement('code', {
    classNames: ['qr-modal__command'],
    content: command
  }));

  const copyCommandBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Copiar comando',
    onClick: async () => {
      try {
        await copyToClipboard(command);
        flashCopied(copyCommandBtn, 'Copiar comando');
      } catch (error) {
        console.error('No se pudo copiar el comando del túnel:', error);
      }
    }
  });
  commandRow.appendChild(copyCommandBtn);
  tunnel.appendChild(commandRow);
  parent.appendChild(tunnel);
};

export function DashboardView() {
  const content = createElement('div');

  let projects = [];

  // Referencias a los elementos que vamos a actualizar dinámicamente
  const projectCountEl = createElement('span');
  const pubCountEl = createElement('span');

  // Función para renderizar las estadísticas
  const renderStats = () => {
    const storedProjects = store.get('projects') || [];
    projectCountEl.textContent = storedProjects.length;
    // Simulamos que cada proyecto tiene 4 publicaciones promedio
    pubCountEl.textContent = storedProjects.length * 4;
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
    { l: 'Publicaciones WebAR', ref: pubCountEl, c: 'var(--color-secondary)' },
    { l: 'Plantillas', v: '5', c: 'var(--color-tech-blue)' },
    { l: 'Recursos', v: '48', c: 'var(--color-accent)' }
  ];

  statsData.forEach(s => {
    const card = createElement('div');
    card.style.cssText = 'background: var(--bg-secondary); padding: 1.5rem; border-radius: 0.75rem; border: 1px solid var(--border-primary);';

    const valueEl = s.ref ? s.ref : createElement('span');
    if (!s.ref) valueEl.textContent = s.v;

    card.innerHTML = `<div style="font-size: 0.875rem; color: var(--text-tertiary);">${s.l}</div>`;
    card.appendChild(valueEl);
    // Aplicar estilo al valor
    valueEl.style.cssText = `font-size: 2rem; font-weight: bold; color: ${s.c}; display: block; margin-top: 0.5rem;`;

    statsGrid.appendChild(card);
  });
  renderStats();
  content.appendChild(statsGrid);

  // Sección de proyectos
  const projectsHeader = createElement('div', { classNames: ['projects-section__header'] });
  projectsHeader.appendChild(createElement('h2', {
    classNames: ['projects-section__title'],
    content: 'Mis Proyectos'
  }));
  projectsHeader.appendChild(createElement('span', {
    classNames: ['projects-section__hint'],
    content: 'Los más recientes primero'
  }));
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

  const openShareModal = (project) => {
    const playerUrl = buildPlayerUrl(project.id);

    let modal;

    const closeModal = () => {
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
    };

    const wrapper = createElement('div', { classNames: ['qr-modal'] });

    const canvas = createElement('canvas', {
      classNames: ['qr-modal__canvas'],
      attributes: {
        width: 220,
        height: 220,
        role: 'img',
        'aria-label': `Código QR para ${project.name || 'el proyecto'}`
      }
    });
    wrapper.appendChild(canvas);

    wrapper.appendChild(createElement('p', {
      classNames: ['qr-modal__hint'],
      content: 'Escanea este código con tu móvil para abrir la experiencia AR.'
    }));

    const urlInputId = `qr-player-url-${project.id}`;
    wrapper.appendChild(createElement('label', {
      classNames: ['qr-modal__url-label'],
      attributes: { for: urlInputId },
      content: 'URL del Player'
    }));

    const urlInput = createElement('input', {
      classNames: ['qr-modal__url'],
      attributes: {
        id: urlInputId,
        type: 'text',
        readonly: 'readonly',
        value: playerUrl,
        'aria-label': 'URL del Player para copiar manualmente'
      }
    });

    const copyBtn = Button({
      variant: 'outline',
      size: 'sm',
      label: 'Copiar URL',
      onClick: async () => {
        try {
          await copyToClipboard(playerUrl);
          flashCopied(copyBtn, 'Copiar URL');
        } catch (error) {
          console.error('No se pudo copiar la URL:', error);
          urlInput.focus();
          urlInput.select();
        }
      }
    });

    const urlRow = createElement('div', { classNames: ['qr-modal__url-row'] });
    urlRow.append(urlInput, copyBtn);
    wrapper.appendChild(urlRow);

    appendTunnelHint(wrapper);

    modal = Modal({
      title: 'Compartir proyecto',
      content: wrapper,
      actions: [
        Button({ variant: 'primary', label: 'Cerrar', onClick: closeModal })
      ],
      onClose: closeModal
    });

    document.body.appendChild(modal);

    QRCode.toCanvas(canvas, playerUrl, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#004046', light: '#FFFFFF' }
    }).catch(error => {
      console.error('Error generando el código QR:', error);
      wrapper.replaceChild(
        createElement('p', {
          classNames: ['qr-modal__hint', 'qr-modal__hint--error'],
          content: 'No se pudo generar el código QR. Copia la URL manualmente.'
        }),
        canvas
      );
    });
  };

  // Modal con los últimos 10 escaneos de un proyecto (tabla project_analytics).
  const openScansModal = (project) => {
    const scans = Math.max(0, Number(project.scan_count) || 0);
    let closed = false;
    let modal = null;

    const closeModal = () => {
      closed = true;
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
    };

    const wrapper = createElement('div', { classNames: ['scan-history-modal'] });

    const summary = createElement('p', { classNames: ['scan-history-modal__summary'] });
    summary.append(
      document.createTextNode('Total acumulado: '),
      createElement('strong', { content: formatScanCount(scans) }),
      document.createTextNode(` en "${project.name || 'este proyecto'}". Aquí tienes los últimos 10 escaneos.`)
    );
    wrapper.appendChild(summary);

    const body = createElement('div', { classNames: ['scan-history-modal__body'] });
    body.appendChild(createElement('p', {
      classNames: ['scan-history-modal__status'],
      attributes: { 'aria-live': 'polite' },
      content: 'Cargando últimos escaneos...'
    }));
    wrapper.appendChild(body);

    modal = Modal({
      title: 'Últimos escaneos',
      content: wrapper,
      actions: [
        Button({ variant: 'primary', label: 'Cerrar', onClick: closeModal })
      ],
      onClose: closeModal
    });
    document.body.appendChild(modal);

    listProjectScans(project.id, 10)
      .then((rows) => {
        if (closed) return;
        body.innerHTML = '';

        if (!rows.length) {
          body.appendChild(createElement('p', {
            classNames: ['scan-history-modal__status'],
            content: scans > 0
              ? 'No hay registros detallados todavía. Los nuevos escaneos aparecerán aquí.'
              : 'Todavía no hay escaneos registrados para este proyecto. Comparte su QR o enlace para empezar a medir.'
          }));
          return;
        }

        const list = createElement('ol', { classNames: ['scan-history-modal__list'] });
        rows.forEach((row) => {
          const item = createElement('li', { classNames: ['scan-history-modal__item'] });
          item.appendChild(createElement('span', {
            classNames: ['scan-history-modal__date'],
            content: formatScanDateTime(row.scanned_at)
          }));

          const country = normalizeScanCountry(row.country_code);
          if (country) {
            item.appendChild(createElement('span', {
              classNames: ['scan-history-modal__country'],
              attributes: { title: `País detectado: ${country}` },
              content: country
            }));
          }
          list.appendChild(item);
        });
        body.appendChild(list);
      })
      .catch((error) => {
        if (closed) return;
        console.error('Error cargando los escaneos del proyecto:', error);
        body.innerHTML = '';
        body.appendChild(createElement('p', {
          classNames: ['scan-history-modal__status', 'scan-history-modal__status--error'],
          content: 'No se pudieron cargar los escaneos. Ejecuta supabase/add_analytics.sql en Supabase y revisa tu conexión.'
        }));
      });
  };

  // Modal para generar un Target AR (.mind) desde una imagen JPG/PNG.
  // La compilación se hace en el navegador con window.MINDAR.IMAGE.Compiler
  // (expuesto por mindar-image-aframe.prod.js), se sube a Supabase Storage
  // (bucket ar-targets) y se guarda la URL en projects.target_src.
  const openTargetModal = (project) => {
    const projectId = project.id;
    let modal = null;
    let compiling = false;
    let selectedFile = null;
    let previewUrl = '';
    // Cambia cada vez que se cierra el modal: cualquier compilación o subida
    // en curso de una sesión anterior se descarta al terminar (no escribe en BD).
    let runToken = 0;

    const releasePreview = () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = '';
      }
    };

    const closeModal = () => {
      runToken += 1;
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
      releasePreview();
    };

    const wrapper = createElement('div', { classNames: ['target-modal', 'target-create-modal'] });

    wrapper.appendChild(createElement('p', {
      classNames: ['target-create-modal__intro'],
      content: `Sube una imagen JPG o PNG con mucho detalle (logotipo, tarjeta, póster…) para crear el target que usará el Player de "${project.name || 'este proyecto'}" al enfocar la cámara.`
    }));

    const previewWrap = createElement('div', {
      classNames: ['target-create-modal__preview', 'is-empty']
    });
    const previewPlaceholder = createElement('span', {
      classNames: ['target-create-modal__placeholder'],
      content: 'Vista previa de la imagen'
    });
    const previewImg = createElement('img', {
      classNames: ['target-create-modal__image'],
      attributes: { alt: 'Vista previa de la imagen seleccionada' }
    });
    previewWrap.append(previewImg, previewPlaceholder);
    wrapper.appendChild(previewWrap);

    const fileInput = createElement('input', {
      classNames: ['inspector-file', 'target-create-modal__file'],
      attributes: {
        type: 'file',
        accept: 'image/jpeg,image/png,.jpg,.jpeg,.png'
      }
    });

    const selectBtn = Button({
      variant: 'outline',
      size: 'sm',
      label: 'Seleccionar imagen (JPG / PNG)',
      className: 'target-create-modal__select',
      onClick: () => {
        if (!compiling) fileInput.click();
      }
    });

    const fileNameText = createElement('p', {
      classNames: ['target-create-modal__filename'],
      content: 'Ninguna imagen seleccionada.'
    });

    wrapper.append(selectBtn, fileInput, fileNameText);

    const progress = createElement('div', {
      classNames: ['target-create-modal__progress'],
      attributes: {
        role: 'progressbar',
        'aria-label': 'Progreso de generación del Target AR',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0'
      }
    });
    const progressFill = createElement('div', {
      classNames: ['target-create-modal__progress-fill']
    });
    progress.appendChild(progressFill);
    progress.style.display = 'none';
    wrapper.appendChild(progress);

    const statusText = createElement('p', {
      classNames: ['target-modal__status', 'target-create-modal__status'],
      content: 'Selecciona una imagen para empezar.'
    });
    wrapper.appendChild(statusText);

    const setStatus = (message, type = '') => {
      statusText.textContent = message;
      statusText.classList.toggle('target-modal__hint--warning', type === 'error');
      statusText.classList.toggle('is-success', type === 'success');
    };

    const setProgress = (percent, message) => {
      const value = Math.max(0, Math.min(100, Number(percent) || 0));
      progressFill.style.width = `${value}%`;
      progress.setAttribute('aria-valuenow', String(Math.round(value)));
      if (message) setStatus(message);
    };

    // Guía de respaldo si el compilador en cliente no está disponible o falla
    const fallback = createElement('details', { classNames: ['target-create-modal__fallback'] });
    fallback.appendChild(createElement('summary', {
      content: '¿No se genera en el navegador? Compílalo fuera'
    }));
    const fallbackText = createElement('p');
    fallbackText.append(
      document.createTextNode('También puedes usar el '),
      createElement('a', {
        attributes: {
          href: MINDAR_ONLINE_COMPILER_URL,
          target: '_blank',
          rel: 'noopener noreferrer'
        },
        content: 'compilador online de MindAR'
      }),
      document.createTextNode(', descargar el archivo .mind y subirlo desde el Editor del proyecto → botón «Target AR».')
    );
    fallback.appendChild(fallbackText);
    wrapper.appendChild(fallback);

    fileInput.addEventListener('change', () => {
      if (compiling) return;
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;

      if (!isSupportedTargetImage(file)) {
        setStatus('Formato no válido. Selecciona una imagen JPG o PNG.', 'error');
        fileInput.value = '';
        return;
      }

      selectedFile = file;
      releasePreview();
      previewUrl = URL.createObjectURL(file);
      previewImg.src = previewUrl;
      previewWrap.classList.remove('is-empty');
      fileNameText.textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB`;
      generateBtn.disabled = false;
      setStatus(`Imagen lista: ${file.name}. Pulsa «Generar Target AR».`);
    });

    const generateBtn = Button({
      variant: 'primary',
      label: 'Generar Target AR',
      onClick: async () => {
        if (compiling || !selectedFile) return;

        if (!isMindarCompilerAvailable()) {
          fallback.open = true;
          setStatus(
            'El compilador de MindAR no está disponible en esta página (revisa tu conexión con el CDN). ' +
            'Usa el compilador online de la guía inferior y sube el .mind desde Editor → Target AR.',
            'error'
          );
          return;
        }

        compiling = true;
        const token = ++runToken;
        generateBtn.disabled = true;
        generateBtn.textContent = 'Generando...';
        selectBtn.disabled = true;
        fileInput.disabled = true;
        progress.style.display = 'block';
        setProgress(0, 'Preparando la imagen...');

        try {
          const result = await compileImageFileToMind(selectedFile, {
            onProgress: (percent) => {
              const phase = percent < 50
                ? 'Analizando puntos característicos'
                : 'Calculando datos de seguimiento';
              setProgress(percent, `${phase}... ${Math.round(percent)}%`);
            }
          });

          // Si el usuario cerró el modal mientras compilaba, no subir nada.
          if (token !== runToken || !modal) return;

          setProgress(100, 'Subiendo el target a Supabase...');

          const targetFile = new File(
            [result.bytes],
            buildMindFileName(project.name, projectId),
            { type: 'application/octet-stream' }
          );
          const targetUrl = await uploadTargetFile(targetFile, projectId);
          if (token !== runToken || !modal) return;
          await updateProjectTarget(projectId, targetUrl);
          if (token !== runToken || !modal) return;

          project.target_src = targetUrl;
          compiling = false;
          closeModal();
          await loadProjects();
        } catch (error) {
          // Modal ya cerrado: la sesión fue cancelada; no tocar el DOM desmontado.
          if (token !== runToken || !modal) return;
          console.error('Error creando el Target AR:', error);
          compiling = false;
          generateBtn.disabled = !selectedFile;
          generateBtn.textContent = 'Generar Target AR';
          selectBtn.disabled = false;
          fileInput.disabled = false;
          progress.style.display = 'none';

          const detail = error && error.message ? error.message : '';
          const isCompilerIssue = error && error.name === 'MindarTargetCompilerError';
          if (isCompilerIssue) fallback.open = true;
          setStatus(
            `${detail || 'No se pudo generar el Target AR.'} ` +
            (isCompilerIssue
              ? 'Puedes compilarlo con el compilador online de la guía inferior y subir el .mind desde Editor → Target AR.'
              : 'Revisa tu conexión y que el bucket "ar-targets" exista en Supabase.'),
            'error'
          );
        }
      }
    });
    generateBtn.disabled = true;

    modal = Modal({
      title: 'Crear Target AR',
      content: wrapper,
      actions: [
        Button({
          variant: 'outline',
          label: 'Cancelar',
          onClick: closeModal
        }),
        generateBtn
      ],
      onClose: closeModal
    });

    document.body.appendChild(modal);
  };

  const renderProjects = () => {
    projectsGrid.innerHTML = '';

    if (!projects.length) {
      renderState('Todavía no tienes proyectos. Crea uno con el botón "Nuevo Proyecto".', 'empty');
      return;
    }

    projects.forEach(project => {
      const card = createElement('article', { classNames: ['card'] });

      const body = createElement('div', { classNames: ['card__body'] });
      body.appendChild(createElement('h3', {
        classNames: ['card__title'],
        content: project.name || 'Proyecto sin nombre'
      }));
      body.appendChild(createElement('p', {
        classNames: ['card__meta'],
        content: `Creado: ${formatDate(project.created_at)} · ${project.target_src ? 'Target propio' : 'Target de ejemplo'}`
      }));

      const scanCount = Math.max(0, Number(project.scan_count) || 0);
      const scanLabel = formatScanCount(scanCount);
      const scansBtn = createElement('button', {
        classNames: ['card__scans'],
        attributes: {
          type: 'button',
          'aria-label': `Ver últimos escaneos de ${project.name || 'este proyecto'}: ${scanLabel}`,
          title: 'Ver los últimos 10 escaneos'
        }
      });
      scansBtn.append(
        createElement('span', {
          classNames: ['card__scans-icon'],
          attributes: { 'aria-hidden': 'true' },
          content: '👁️'
        }),
        document.createTextNode(' '),
        createElement('span', {
          classNames: ['card__scans-label'],
          content: scanLabel
        })
      );
      scansBtn.addEventListener('click', () => openScansModal(project));
      body.appendChild(scansBtn);

      const actions = createElement('div', { classNames: ['card__actions'] });

      const editBtn = Button({
        variant: 'outline',
        size: 'sm',
        label: 'Editar',
        onClick: () => {
          store.set('currentProjectId', project.id);
          window.location.hash = `/editor/${project.id}`;
        }
      });

      const shareBtn = Button({
        variant: 'outline',
        size: 'sm',
        label: 'Compartir / QR',
        onClick: () => openShareModal(project)
      });
      shareBtn.title = `Generar QR y enlace del Player de ${project.name || 'este proyecto'}`;
      shareBtn.setAttribute('aria-label', `Compartir o generar QR de ${project.name || 'este proyecto'}`);

      const targetBtn = Button({
        variant: 'outline',
        size: 'sm',
        label: 'Crear Target AR',
        className: 'card__target-btn',
        onClick: () => openTargetModal(project)
      });
      targetBtn.title = `Generar un target .mind desde una imagen JPG/PNG para ${project.name || 'este proyecto'}`;
      targetBtn.setAttribute('aria-label', `Crear Target AR de ${project.name || 'este proyecto'}`);

      const deleteBtn = Button({
        variant: 'ghost',
        size: 'sm',
        label: 'Eliminar',
        className: 'btn--danger',
        onClick: async () => {
          const confirmed = window.confirm(
            `¿Eliminar el proyecto "${project.name || 'sin nombre'}"? Esta acción no se puede deshacer.`
          );
          if (!confirmed) return;

          deleteBtn.disabled = true;
          deleteBtn.textContent = 'Eliminando...';

          try {
            await deleteProject(project.id);
            if (store.get('currentProjectId') === project.id) {
              store.set('currentProjectId', null);
            }
            await loadProjects();
          } catch (error) {
            console.error('Error eliminando el proyecto:', error);
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Eliminar';
            window.alert('No se pudo eliminar el proyecto. Revisa tu conexión con Supabase.');
          }
        }
      });

      actions.append(editBtn, shareBtn, targetBtn, deleteBtn);
      card.append(body, actions);
      projectsGrid.appendChild(card);
    });
  };

  const loadProjects = async () => {
    renderState('Cargando proyectos...', 'loading');

    try {
      const data = await listProjects();
      projects = Array.isArray(data) ? data : [];

      // Sincronizar el store para que las estadísticas y otras vistas queden al día
      store.set('projects', projects.map(project => ({
        id: project.id,
        name: project.name,
        date: project.created_at ? project.created_at.split('T')[0] : ''
      })));

      renderProjects();
    } catch (error) {
      console.error('Error cargando proyectos desde Supabase:', error);
      projects = [];
      store.set('projects', []);
      renderStats();
      renderState(
        isSupabaseConfigured
          ? 'No pudimos cargar tus proyectos. Revisa tu conexión e inténtalo de nuevo.'
          : 'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env y reinicia Vite.',
        'error'
      );
    }
  };

  // Actualizar estadísticas cuando cambie la lista de proyectos
  store.subscribe('projects', renderStats);

  // Lógica del Modal de creación
  const openModal = () => {
    const input = createElement('input');
    input.setAttribute('type', 'text');
    input.setAttribute('placeholder', 'Nombre del proyecto');
    input.style.cssText = 'width: 100%; padding: 0.75rem; border: 1px solid var(--border-primary); border-radius: 0.375rem; margin-bottom: 1rem; background: var(--bg-primary); color: var(--text-primary);';

    let modal;

    const closeModal = () => {
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
    };

    const createBtn = Button({
      variant: 'primary',
      label: 'Crear',
      onClick: async () => {
        const name = input.value.trim();
        if (!name) return;

        createBtn.disabled = true;
        createBtn.textContent = 'Creando...';

        try {
          await createProject(name, []);
          closeModal();
          // Refrescar el listado sin recargar la página
          await loadProjects();
        } catch (error) {
          console.error('Error creando el proyecto en Supabase:', error);
          window.alert('No se pudo crear el proyecto. Revisa tu conexión y tu configuración de Supabase.');
          createBtn.disabled = false;
          createBtn.textContent = 'Crear';
        }
      }
    });

    modal = Modal({
      title: 'Nuevo Proyecto',
      content: input,
      actions: [
        Button({ variant: 'outline', label: 'Cancelar', onClick: closeModal }),
        createBtn
      ],
      onClose: closeModal
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') createBtn.click();
    });

    document.body.appendChild(modal);
    input.focus();
  };

  // Cargar los proyectos al entrar en la vista
  loadProjects();

  return View({
    title: 'Dashboard',
    description: 'Resumen de tu actividad',
    content: content,
    actions: [Button({ variant: 'primary', label: 'Nuevo Proyecto', onClick: openModal })]
  });
}
