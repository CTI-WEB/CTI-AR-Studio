import { createElement } from '@utils/dom';
import { Button } from '@components/Button';
import { Modal } from '@components/Modal';
import { store } from '@core/Store';
import {
  createProject,
  createProjectFromTemplate,
  deleteProjectWithAssets,
  exportProjectAsZip,
  getTemplates,
  markAsTemplate,
  updateProjectTarget,
  uploadTargetFile,
  uploadTargetReference,
  listProjectScans
} from '@core/database';
import { showToast } from '@utils/toast';
import { ensureMindarLoaded } from '@utils/arLibraries';
import {
  MINDAR_ONLINE_COMPILER_URL,
  buildMindFileName,
  compileImageFileToMind,
  isMindarCompilerAvailable,
  isSupportedTargetImage
} from '@utils/mindarTargetCompiler';

export const formatDate = (value) => {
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

export const formatScanCount = (value) => {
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

export const openShareModal = (project) => {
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

  // Carga diferida de la librería QR: solo se descarga al abrir este modal.
  import('qrcode')
    .then((module) => {
      if (!canvas.isConnected) return null;
      const QRCode = module.default || module;
      return QRCode.toCanvas(canvas, playerUrl, {
        width: 220,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#1c1c1c', light: '#fdfdfd' }
      });
    })
    .catch(error => {
      console.error('Error generando el código QR:', error);
      if (!canvas.isConnected) return;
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
export const openScansModal = (project) => {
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

const canvasToJpegBlob = (canvas, quality = 0.88) => new Promise((resolve) => {
  if (!canvas || typeof canvas.toBlob !== 'function') {
    resolve(null);
    return;
  }
  canvas.toBlob((blob) => resolve(blob || null), 'image/jpeg', quality);
});

// Modal para generar un Target AR (.mind) desde una imagen JPG/PNG.
// La compilación se hace en el navegador con window.MINDAR.IMAGE.Compiler
// (expuesto por mindar-image-aframe.prod.js), se sube a Supabase Storage
// (bucket ar-targets) y se guarda la URL en projects.target_src.
// Además se guarda la imagen normalizada como `<target>.ref.jpg` junto al
// `.mind`: el Editor la usa como plano de referencia visual del target.
export const openTargetModal = (project, options = {}) => {
  const projectId = project.id;
  const onChanged = typeof options.onChanged === 'function' ? options.onChanged : null;
  const hasOwnTarget = Boolean(project.target_src);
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

      // MindAR se carga de forma diferida solo cuando se necesita compilar.
      generateBtn.disabled = true;
      setStatus('Cargando compilador de MindAR...');
      try {
        await ensureMindarLoaded();
      } catch (error) {
        generateBtn.disabled = false;
        if (!modal) return;
        fallback.open = true;
        setStatus(
          'No se pudo cargar el compilador de MindAR (revisa tu conexión con el CDN). ' +
          'Usa el compilador online de la guía inferior y sube el .mind desde Editor → Target AR.',
          'error'
        );
        return;
      }
      if (!modal) return;

      if (!isMindarCompilerAvailable()) {
        generateBtn.disabled = false;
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

        // Guardar la imagen de referencia junto al .mind para el Editor.
        // Es opcional: si falla, el target y el Player siguen funcionando.
        try {
          const referenceBlob = result.canvas ? await canvasToJpegBlob(result.canvas) : null;
          if (referenceBlob) await uploadTargetReference(referenceBlob, targetUrl);
        } catch (referenceError) {
          console.warn('No se pudo guardar la imagen de referencia del target:', referenceError);
        }
        if (token !== runToken || !modal) return;

        project.target_src = targetUrl;
        compiling = false;
        closeModal();
        if (onChanged) await onChanged();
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
    title: hasOwnTarget ? 'Cambiar Target AR' : 'Crear Target AR',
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

/**
 * Construye la tarjeta de un proyecto con sus acciones (Editar, Compartir/QR,
 * Crear Target AR, Eliminar) y el contador de escaneos. La usan tanto el
 * Dashboard (solo recientes) como la vista Proyectos (listado completo).
 */
export function createProjectCard(project, options = {}) {
  const refresh = typeof options.onChanged === 'function' ? options.onChanged : null;
  const onDeleted = typeof options.onDeleted === 'function' ? options.onDeleted : null;
  const isTemplate = Boolean(project.is_template);

  const card = createElement('article', {
    classNames: ['card', isTemplate ? 'card--template' : '']
  });

  const body = createElement('div', { classNames: ['card__body'] });
  const heading = createElement('div', { classNames: ['card__heading'] });
  heading.appendChild(createElement('h3', {
    classNames: ['card__title'],
    content: project.name || 'Proyecto sin nombre'
  }));
  if (isTemplate) {
    heading.appendChild(createElement('span', {
      classNames: ['card__badge', 'card__badge--template'],
      attributes: {
        title: 'Plantilla reutilizable',
        'aria-label': 'Plantilla'
      },
      content: '⭐ Plantilla'
    }));
  }
  body.appendChild(heading);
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

  const hasOwnTarget = Boolean(project.target_src);
  const targetLabel = hasOwnTarget ? 'Cambiar Target' : 'Crear Target AR';
  const targetBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: targetLabel,
    className: 'card__target-btn',
    onClick: () => openTargetModal(project, { onChanged: refresh })
  });
  targetBtn.title = hasOwnTarget
    ? `Generar y reemplazar el target .mind con una imagen JPG/PNG para ${project.name || 'este proyecto'}`
    : `Generar un target .mind desde una imagen JPG/PNG para ${project.name || 'este proyecto'}`;
  targetBtn.setAttribute('aria-label', `${targetLabel} de ${project.name || 'este proyecto'}`);

  let templateBusy = false;
  const templateBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: isTemplate ? 'Quitar plantilla' : '⭐ Guardar como Plantilla',
    className: 'card__template-btn',
    onClick: async () => {
      if (templateBusy) return;
      templateBusy = true;
      const nextValue = !isTemplate;
      const defaultLabel = isTemplate ? 'Quitar plantilla' : '⭐ Guardar como Plantilla';
      templateBtn.disabled = true;
      templateBtn.textContent = nextValue ? 'Guardando...' : 'Quitando...';

      try {
        await markAsTemplate(project.id, nextValue);
        project.is_template = nextValue;
        showToast(nextValue ? 'Proyecto marcado como plantilla' : 'Plantilla eliminada');
        if (refresh) {
          await refresh();
        } else {
          templateBusy = false;
          templateBtn.disabled = false;
          templateBtn.textContent = nextValue ? 'Quitar plantilla' : '⭐ Guardar como Plantilla';
        }
      } catch (error) {
        console.error('Error actualizando la plantilla del proyecto:', error);
        templateBusy = false;
        templateBtn.disabled = false;
        templateBtn.textContent = defaultLabel;
        showToast('No se pudo actualizar la plantilla');
      }
    }
  });
  templateBtn.title = isTemplate
    ? 'Quitar la marca de plantilla de este proyecto'
    : 'Guardar este proyecto como plantilla reutilizable';
  templateBtn.setAttribute('aria-label', `${isTemplate ? 'Quitar plantilla' : 'Guardar como plantilla'}: ${project.name || 'este proyecto'}`);

  let exporting = false;
  const exportBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: '📥 Exportar',
    className: 'card__export-btn',
    onClick: async () => {
      if (exporting) return;
      exporting = true;
      exportBtn.disabled = true;
      exportBtn.textContent = 'Exportando...';
      showToast('Generando archivo...');

      try {
        await exportProjectAsZip(project.id);
        showToast('Proyecto exportado');
      } catch (error) {
        console.error('Error exportando el proyecto:', error);
        showToast('Error al exportar proyecto');
      } finally {
        exporting = false;
        exportBtn.disabled = false;
        exportBtn.textContent = '📥 Exportar';
      }
    }
  });
  exportBtn.title = `Exportar "${project.name || 'este proyecto'}" como archivo ZIP`;
  exportBtn.setAttribute('aria-label', `Exportar proyecto ${project.name || 'sin nombre'} como ZIP`);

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
        await deleteProjectWithAssets(project.id);
        if (store.get('currentProjectId') === project.id) {
          store.set('currentProjectId', null);
        }
        // Aviso inmediato (p. ej. refrescar el monitor de uso del Dashboard)
        // antes de recargar el listado de proyectos.
        if (onDeleted) {
          try {
            await onDeleted(project);
          } catch (hookError) {
            console.error('Error en el callback onDeleted:', hookError);
          }
        }
        if (refresh) await refresh();
        showToast('Proyecto, assets y target eliminados');
      } catch (error) {
        console.error('Error eliminando el proyecto:', error);
        deleteBtn.disabled = false;
        deleteBtn.textContent = 'Eliminar';
        window.alert('No se pudo eliminar el proyecto. Revisa tu conexión con Supabase.');
      }
    }
  });

  actions.append(editBtn, shareBtn, targetBtn, templateBtn, exportBtn, deleteBtn);
  card.append(body, actions);
  return card;
}

/**
 * Modal para crear un proyecto nuevo vacío o a partir de una plantilla.
 * Reutilizado por Dashboard y Proyectos.
 */
export function openCreateProjectModal(options = {}) {
  const onCreated = typeof options.onCreated === 'function' ? options.onCreated : null;
  const providedTemplates = Array.isArray(options.templates) ? options.templates : null;
  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  let modal;
  let closed = false;

  const closeModal = () => {
    closed = true;
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
  };

  const wrapper = createElement('div', { classNames: ['project-create-modal'] });

  const inputId = `project-create-name-${idSuffix}`;
  const input = createElement('input', {
    classNames: ['target-create-modal__input'],
    attributes: {
      id: inputId,
      type: 'text',
      placeholder: 'Nombre del proyecto',
      autocomplete: 'off'
    }
  });
  const nameField = createElement('div', { classNames: ['project-create-modal__field'] });
  nameField.append(
    createElement('label', {
      classNames: ['project-create-modal__label'],
      attributes: { for: inputId },
      content: 'Nombre del proyecto'
    }),
    input
  );

  const selectId = `project-create-template-${idSuffix}`;
  const templateSelect = createElement('select', {
    classNames: ['project-create-modal__select'],
    attributes: { id: selectId }
  });
  const templateHint = createElement('p', {
    classNames: ['project-create-modal__hint'],
    attributes: { 'aria-live': 'polite' }
  });
  const templateField = createElement('div', { classNames: ['project-create-modal__field'] });
  templateField.append(
    createElement('label', {
      classNames: ['project-create-modal__label'],
      attributes: { for: selectId },
      content: 'Plantilla base'
    }),
    templateSelect,
    templateHint
  );

  wrapper.append(nameField, templateField);

  const populateTemplates = (list) => {
    const templates = Array.isArray(list) ? list : [];
    templateSelect.innerHTML = '';

    templateSelect.appendChild(createElement('option', {
      attributes: { value: '' },
      content: 'Proyecto en blanco'
    }));

    templates.forEach((template) => {
      if (!template || !template.id) return;
      templateSelect.appendChild(createElement('option', {
        attributes: { value: template.id },
        content: `⭐ ${template.name || 'Plantilla sin nombre'}`
      }));
    });

    templateSelect.disabled = false;
    templateHint.textContent = templates.length
      ? 'Elige una plantilla para clonar su escena y su marca, o empieza en blanco.'
      : 'No hay plantillas guardadas. Puedes crear un proyecto en blanco.';
  };

  if (providedTemplates) {
    populateTemplates(providedTemplates);
  } else {
    templateSelect.disabled = true;
    templateSelect.appendChild(createElement('option', {
      attributes: { value: '' },
      content: 'Cargando plantillas...'
    }));
    templateHint.textContent = 'Cargando plantillas disponibles...';

    getTemplates()
      .then((list) => {
        if (closed) return;
        populateTemplates(list);
      })
      .catch((error) => {
        if (closed) return;
        console.error('Error cargando las plantillas:', error);
        populateTemplates([]);
        templateHint.textContent = 'No se pudieron cargar las plantillas. Puedes crear un proyecto en blanco.';
      });
  }

  const createBtn = Button({
    variant: 'primary',
    label: 'Crear',
    onClick: async () => {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }

      const templateId = templateSelect.value;
      createBtn.disabled = true;
      createBtn.textContent = 'Creando...';

      try {
        if (templateId) {
          await createProjectFromTemplate(templateId, name);
        } else {
          await createProject(name, []);
        }
        closeModal();
        // Refrescar el listado sin recargar la página
        if (onCreated) await onCreated();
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
    content: wrapper,
    actions: [
      Button({ variant: 'outline', label: 'Cancelar', onClick: closeModal }),
      createBtn
    ],
    onClose: closeModal
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      createBtn.click();
    }
  });

  document.body.appendChild(modal);
  input.focus();
}
