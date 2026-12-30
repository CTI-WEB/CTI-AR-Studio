import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { Modal } from '@components/Modal';
import { ElementInspector } from './ElementInspector';
import {
  editorActions,
  getProjectIdFromUrl,
  saveProjectNow,
  clampTargetReferenceOpacity
} from './store/editorStore';
import { store } from '@core/Store';
import { onViewCleanup } from '@core/lifecycle';
import { getProject, uploadTargetFile, updateProjectTarget } from '@core/database';
import { applyMediaTextureTransform, applyTextAppearance } from '@utils/arTexture';
import { buildMindarImageAttribute, isMobileDevice } from '@utils/mindarConfig';
import { getTargetReferenceUrl } from '@utils/mindarTargetCompiler';
import { teardownARScene, guardMindarResize } from '@utils/arTeardown';
import { ensureTransformControlsComponent, DEFAULT_GIZMO_SIZE } from '@utils/aframeTransformControls';
import { ensureTextRaycastable } from '@utils/aframeTextRaycast';
import {
  createAnimationRig,
  applyNativeAnimation,
  applyCssEffect,
  applyCssEffectNativeAnimation,
  hasNativeCssEffect,
  applyModelAnimation,
  cleanupAnimationTree
} from '@utils/arAnimations';
import { ensureArLibraries } from '@utils/arLibraries';

const DEFAULT_TARGET_SRC = 'https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.mind';
const DEFAULT_TARGET_IMAGE_SRC = 'https://cdn.jsdelivr.net/gh/hiukim/mind-ar-js@1.2.5/examples/image-tracking/assets/card-example/card.png';

// Ancho base (en unidades de escena) del plano guía del target. El alto se
// calcula con la proporción real de la imagen para no deformarla.
const TARGET_REFERENCE_BASE_WIDTH = 1;
const TARGET_REFERENCE_PLACEHOLDER_BASE_OPACITY = 0.35;

// Distancia de la cámara en Modo Preview (los elementos viven en z≈0)
const PREVIEW_CAMERA_POSITION = '0 0 2';

// UX móvil del Editor (< 768px)
const EDITOR_MOBILE_QUERY = '(max-width: 768px)';
const MOBILE_GIZMO_FACTOR = 1.5;
// Densidad máxima de píxeles del canvas WebGL del Editor: 1.5 en móvil
// (evita sombrear 3x píxeles sin pérdida perceptible de nitidez) y 2 en escritorio.
const MOBILE_MAX_PIXEL_RATIO = 1.5;
const DESKTOP_MAX_PIXEL_RATIO = 2;
const PREVIEW_CAMERA_FOV = 60;
const PREVIEW_CAMERA_FOV_MIN = 25;
const PREVIEW_CAMERA_FOV_MAX = 95;
const KEYBOARD_OPEN_THRESHOLD_PX = 140;

export function EditorView() {
  const mainContainer = createElement('div', {
    classNames: ['editor-layout']
  });

  const canvasArea = createElement('div', {
    classNames: ['editor-canvas']
  });

  const sceneWrapper = createElement('div', { attributes: { id: 'ar-scene-container', style: 'width: 100%; height: 100%;' } });
  canvasArea.appendChild(sceneWrapper);

  const previewBadge = createElement('div', {
    classNames: ['preview-badge'],
    content: 'Modo Preview · edición libre sin target',
    attributes: { style: 'display: none;' }
  });
  canvasArea.appendChild(previewBadge);

  let sceneEl = null;
  let sceneReady = false;
  let isPreview = Boolean(store.get('isPreviewMode'));
  let disposed = false;
  let currentTargetSrc = DEFAULT_TARGET_SRC;
  let currentProject = null;

  const mobileQuery = window.matchMedia(EDITOR_MOBILE_QUERY);
  let inspectorPanel = null;
  let centerCameraBtn = null;
  let editingProperty = false;
  let keyboardIsOpen = false;
  let listOnlyMode = false;
  let manualListMode = false;
  // Panel de propiedades colapsable en móvil: oculto por defecto para
  // maximizar el área 3D.
  let propertiesOpen = !mobileQuery.matches;
  let propertiesUserToggled = false;
  let addMenuOpen = false;
  let pinchState = null;
  // Bloqueo manual de cámara (botón 🔒): persistente hasta que el usuario lo
  // desactiva. Convive con el bloqueo temporal (selección / gizmo).
  let manualCameraLocked = false;
  // Estado de los controles de cámara antes del bloqueo inteligente
  // (look-controls + wasd-controls). Se conserva para restaurarlos al soltar.
  let lockedCameraControls = null;
  let viewportRefreshRaf = 0;
  let viewportRefreshTimer = 0;
  let saveToastTimer = 0;
  let savingProject = false;
  let saveBtn = null;
  let saveToast = null;

  const getEditorPixelRatio = () => {
    const dpr = Number(window.devicePixelRatio) || 1;
    const cap = isMobileDevice() ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO;
    return Math.min(dpr, cap);
  };

  /**
   * Limita el devicePixelRatio del renderer WebGL del Editor. A-Frame lo
   * reinicia al tamaño de pantalla en cada resize; se reaplica tras cargar
   * la escena, en renderstart y en cada cambio de viewport.
   */
  const applyEditorPixelRatioCap = () => {
    if (disposed || !sceneEl || !sceneEl.renderer) return;
    const renderer = sceneEl.renderer;
    if (typeof renderer.setPixelRatio !== 'function' || typeof renderer.getPixelRatio !== 'function') return;
    const targetRatio = getEditorPixelRatio();
    if (Math.abs(renderer.getPixelRatio() - targetRatio) > 0.001) {
      renderer.setPixelRatio(targetRatio);
    }
  };

  // Plano 2D de referencia del target (solo guía visual en Modo Preview)
  let targetRefRoot = null;
  let targetRefPlaceholder = null;
  let targetRefImage = null;
  let targetRefFrame = null;
  let targetRefFallback = null;
  let targetRefCaption = null;
  let targetRefToken = 0;

  const getSystem = () => (
    sceneEl && sceneEl.systems ? sceneEl.systems['mindar-image-system'] : null
  );

  // ---------------------------------------------------------------------------
  // Cámara MindAR: pausar/reanudar sin destruir el stream
  // ---------------------------------------------------------------------------
  const pauseTracking = () => {
    const system = getSystem();
    if (!system || !system.video) return;

    try { system.video.pause(); } catch (error) { /* noop */ }

    // system.pause() falla si el controller aún no está creado
    if (system.controller) {
      try { system.pause(); } catch (error) { /* noop */ }
    }
  };

  const resumeTracking = () => {
    const system = getSystem();
    if (!system) return;

    if (system.video && system.controller) {
      try { system.unpause(); } catch (error) { /* noop */ }
      return;
    }

    // La cámara nunca se arrancó (p. ej. el editor se abrió en Preview)
    if (!system.video) {
      try { system.start(); } catch (error) { /* noop */ }
    }
  };

  // ---------------------------------------------------------------------------
  // Modo Preview: espacio global sin target físico
  // ---------------------------------------------------------------------------
  const addPreviewLine = (root, start, end, color, opacity) => {
    const line = document.createElement('a-entity');
    line.setAttribute('line', `start: ${start}; end: ${end}; color: ${color}; opacity: ${opacity}`);
    root.appendChild(line);
  };

  /**
   * Suelo con cuadrícula + ejes XYZ en (0,0,0) para editar sin target.
   * Solo son visibles cuando #preview-root está visible.
   */
  const buildPreviewHelpers = (root) => {
    if (!root) return;

    const floor = document.createElement('a-plane');
    floor.setAttribute('position', '0 -1 0');
    floor.setAttribute('rotation', '-90 0 0');
    floor.setAttribute('width', '12');
    floor.setAttribute('height', '12');
    floor.setAttribute('color', '#151b24');
    floor.setAttribute('opacity', '0.92');
    root.appendChild(floor);

    for (let i = -6; i <= 6; i += 1) {
      addPreviewLine(root, `${i} -0.99 -6`, `${i} -0.99 6`, '#2c3a4d', 0.55);
      addPreviewLine(root, `-6 -0.99 ${i}`, `6 -0.99 ${i}`, '#2c3a4d', 0.55);
    }

    // Ejes XYZ en el origen
    addPreviewLine(root, '0 0 0', '1.5 0 0', '#ff5a5f', 0.95); // X
    addPreviewLine(root, '0 0 0', '0 1.5 0', '#4cd964', 0.95); // Y
    addPreviewLine(root, '0 0 0', '0 0 1.5', '#4a90e2', 0.95); // Z

    const origin = document.createElement('a-sphere');
    origin.setAttribute('position', '0 0 0');
    origin.setAttribute('radius', '0.035');
    origin.setAttribute('color', '#ffffff');
    root.appendChild(origin);
  };

  // ---------------------------------------------------------------------------
  // Referencia visual del Target (plano 2D inamovible en Modo Preview)
  // ---------------------------------------------------------------------------
  const setRefVisible = (node, visible) => {
    if (!node) return;
    node.setAttribute('visible', visible);
    if (node.object3D) node.object3D.visible = visible;
  };

  const makeRefText = (value, y, width, color) => {
    const text = document.createElement('a-entity');
    text.setAttribute('position', `0 ${y} 0.004`);
    text.setAttribute('text', {
      value,
      align: 'center',
      color,
      width,
      baseline: 'center',
      side: 'double'
    });
    return text;
  };

  const getTargetReferenceOpacity = () => clampTargetReferenceOpacity(store.get('targetReferenceOpacity'));

  const renderTargetReferenceFrame = (width, height) => {
    if (!targetRefFrame) return;

    while (targetRefFrame.firstChild) targetRefFrame.removeChild(targetRefFrame.firstChild);

    const halfWidth = width / 2;
    const halfHeight = height / 2;
    const z = 0.003;
    const corners = [
      [-halfWidth, -halfHeight],
      [halfWidth, -halfHeight],
      [halfWidth, halfHeight],
      [-halfWidth, halfHeight]
    ];

    corners.forEach((corner, index) => {
      const next = corners[(index + 1) % corners.length];
      const line = document.createElement('a-entity');
      line.setAttribute('line', `start: ${corner[0]} ${corner[1]} ${z}; end: ${next[0]} ${next[1]} ${z}; color: #4cc9f0; opacity: 0.9`);
      targetRefFrame.appendChild(line);
    });

    if (targetRefCaption) {
      targetRefCaption.setAttribute('position', `0 ${(-halfHeight - 0.11).toFixed(3)} ${z}`);
    }
  };

  // Aplica la opacidad elegida en el Inspector sin recargar la imagen.
  const applyTargetReferenceOpacity = () => {
    if (!targetRefPlaceholder || !targetRefImage) return;
    const opacity = getTargetReferenceOpacity();

    targetRefImage.setAttribute('material', 'transparent', true);
    targetRefImage.setAttribute('material', 'opacity', opacity);
    targetRefPlaceholder.setAttribute('material', 'transparent', true);
    targetRefPlaceholder.setAttribute('material', 'opacity', TARGET_REFERENCE_PLACEHOLDER_BASE_OPACITY * opacity);
  };

  const showTargetReferenceFallback = () => {
    if (!targetRefPlaceholder || !targetRefImage) return;

    // Sin imagen de referencia disponible: cuadrado base de 1 x 1 unidades.
    targetRefPlaceholder.setAttribute('width', TARGET_REFERENCE_BASE_WIDTH);
    targetRefPlaceholder.setAttribute('height', TARGET_REFERENCE_BASE_WIDTH);
    setRefVisible(targetRefPlaceholder, true);
    setRefVisible(targetRefImage, false);
    setRefVisible(targetRefFallback, true);
    applyTargetReferenceOpacity();
    renderTargetReferenceFrame(TARGET_REFERENCE_BASE_WIDTH, TARGET_REFERENCE_BASE_WIDTH);
  };

  const showTargetReferenceImage = (url, width, height) => {
    if (!targetRefPlaceholder || !targetRefImage) return;

    // width/height salen del aspect ratio real de la imagen (sin deformar).
    targetRefImage.setAttribute('width', width);
    targetRefImage.setAttribute('height', height);
    targetRefImage.setAttribute('position', '0 0 0');
    targetRefImage.setAttribute('material', {
      shader: 'flat',
      src: url,
      color: '#ffffff',
      opacity: getTargetReferenceOpacity(),
      transparent: true,
      alphaTest: 0.5,
      side: 'double'
    });
    setRefVisible(targetRefPlaceholder, false);
    setRefVisible(targetRefImage, true);
    setRefVisible(targetRefFallback, false);
    renderTargetReferenceFrame(width, height);
  };

  const getCurrentTargetImageUrl = () => {
    if (!currentTargetSrc || currentTargetSrc === DEFAULT_TARGET_SRC) return DEFAULT_TARGET_IMAGE_SRC;
    return getTargetReferenceUrl(currentTargetSrc);
  };

  const updateTargetReference = () => {
    if (!targetRefRoot) return;

    const token = ++targetRefToken;
    const url = getCurrentTargetImageUrl();

    if (!url) {
      showTargetReferenceFallback();
      return;
    }

    // Image() temporal para conocer las dimensiones reales del recurso.
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (disposed || token !== targetRefToken) return;

      const naturalWidth = img.naturalWidth;
      const naturalHeight = img.naturalHeight;
      if (!naturalWidth || !naturalHeight) {
        showTargetReferenceFallback();
        return;
      }

      // Ancho base fijo de 1 unidad y alto proporcional al aspect ratio.
      const aspect = naturalWidth / naturalHeight;
      const width = TARGET_REFERENCE_BASE_WIDTH;
      const height = width / aspect;

      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        showTargetReferenceFallback();
        return;
      }
      showTargetReferenceImage(url, width, height);
    };
    img.onerror = () => {
      if (disposed || token !== targetRefToken) return;
      showTargetReferenceFallback();
    };
    img.src = url;
  };

  const applyTargetReferenceVisibility = () => {
    if (!targetRefRoot) return;
    setRefVisible(targetRefRoot, store.get('showTargetReference') !== false);
  };

  /**
   * Crea el plano guía dentro de #preview-root (fuera de #target-root):
   *  - sin clase .editable: el raycaster del cursor no lo intersecta,
   *  - fuera de la lista de elementos y sin ID seleccionable: el gizmo no
   *    puede adjuntarse a él,
   *  - visible solo en Modo Preview y si el checkbox está activo.
   */
  const setupTargetReference = (previewRoot) => {
    if (!previewRoot) return;

    const initialOpacity = getTargetReferenceOpacity();

    const root = document.createElement('a-entity');
    root.id = 'target-reference-root';
    root.setAttribute('position', '0 0 0');

    const placeholder = document.createElement('a-plane');
    placeholder.id = 'target-reference-placeholder';
    placeholder.setAttribute('position', '0 0 0');
    placeholder.setAttribute('width', TARGET_REFERENCE_BASE_WIDTH);
    placeholder.setAttribute('height', TARGET_REFERENCE_BASE_WIDTH);
    placeholder.setAttribute('material', {
      shader: 'flat',
      color: '#0f172a',
      opacity: TARGET_REFERENCE_PLACEHOLDER_BASE_OPACITY * initialOpacity,
      transparent: true,
      side: 'double'
    });

    const image = document.createElement('a-plane');
    image.id = 'target-reference-image';
    image.setAttribute('position', '0 0 0');
    image.setAttribute('visible', false);
    image.setAttribute('width', TARGET_REFERENCE_BASE_WIDTH);
    image.setAttribute('height', TARGET_REFERENCE_BASE_WIDTH);
    image.setAttribute('material', {
      shader: 'flat',
      color: '#ffffff',
      opacity: initialOpacity,
      transparent: true,
      side: 'double'
    });

    const frame = document.createElement('a-entity');
    frame.id = 'target-reference-frame';

    const fallback = document.createElement('a-entity');
    fallback.id = 'target-reference-fallback';
    fallback.append(
      makeRefText('Imagen de referencia no disponible', 0.1, 0.94, '#e2e8f0'),
      makeRefText('Crea el Target AR desde una imagen', -0.1, 0.86, '#94a3b8')
    );

    const caption = makeRefText('Referencia del Target · guía visual', -0.61, 1.45, '#7dd3fc');

    root.append(placeholder, image, frame, fallback, caption);
    previewRoot.appendChild(root);

    targetRefRoot = root;
    targetRefPlaceholder = placeholder;
    targetRefImage = image;
    targetRefFrame = frame;
    targetRefFallback = fallback;
    targetRefCaption = caption;

    applyTargetReferenceVisibility();
    updateTargetReference();
  };

  const clearTargetReference = () => {
    targetRefToken += 1;
    targetRefRoot = null;
    targetRefPlaceholder = null;
    targetRefImage = null;
    targetRefFrame = null;
    targetRefFallback = null;
    targetRefCaption = null;
  };

  /**
   * Fuerza el ancla #target-root a la identidad mientras dura el Preview.
   * MindAR podría emitir una última actualización de tracking después de
   * pausar; al reafirmar la matriz en el microtask siguiente nos aseguramos
   * de que los elementos permanezcan en el origen global.
   */
  const pinPreviewAnchor = () => {
    if (!isPreview) return;
    const targetRoot = sceneWrapper.querySelector('#target-root');
    const anchor = targetRoot && targetRoot.object3D;
    if (!anchor) return;

    anchor.visible = true;
    anchor.matrixAutoUpdate = false;
    anchor.matrix.identity();
    anchor.matrixWorldNeedsUpdate = true;
  };

  /**
   * Aplica el estado de Preview a la escena ya creada:
   *  - mantiene los elementos bajo #target-root (el ancla de MindAR) pero
   *    fuerza su matriz a la identidad para que vivan en el origen global.
   *    NO se reparentan entidades en el DOM: mover un elemento A-Frame
   *    dispara disconnectedCallback y destruye sus componentes (material,
   *    geometría, texturas).
   *  - muestra el suelo/ejes de #preview-root y oculta ese contenedor en AR,
   *  - habilita look-controls y recoloca la cámara,
   *  - pausa/reanuda el tracking.
   */
  const applyPreviewMode = (force = false) => {
    const previewRoot = sceneWrapper.querySelector('#preview-root');
    const targetRoot = sceneWrapper.querySelector('#target-root');
    if (!previewRoot || !targetRoot) return;

    const wantPreview = Boolean(store.get('isPreviewMode'));

    if (force || wantPreview !== isPreview) {
      isPreview = wantPreview;
    }

    if (sceneEl) {
      // El componente transform-controls consulta esta bandera para no
      // reactivar look-controls si se sale de Preview mientras se arrastra.
      sceneEl.__ctiPreviewMode = isPreview;
    }

    // Al salir de Preview el bloqueo temporal deja de tener sentido: la
    // cámara AR debe quedar completamente desactivada. El bloqueo manual (🔒)
    // se conserva para cuando se vuelva a Modo Preview.
    if (!isPreview) {
      lockedCameraControls = null;
    }

    if (sceneEl) {
      const cameraBlocked = Boolean(
        isPreview && (manualCameraLocked || lockedCameraControls)
      );
      sceneEl.__ctiCameraLocked = cameraBlocked;
      sceneEl.__ctiCameraLockReason = cameraBlocked
        ? ((lockedCameraControls && lockedCameraControls.reason) || 'manual')
        : null;
    }

    if (isPreview) {
      pinPreviewAnchor();
    } else if (targetRoot.object3D) {
      // MindAR vuelve a gobernar visible/matriz al detectar el target
      targetRoot.object3D.visible = false;
    }

    previewRoot.setAttribute('visible', isPreview);
    if (previewRoot.object3D) previewRoot.object3D.visible = isPreview;

    sceneWrapper.classList.toggle('is-preview', isPreview);
    document.body.classList.toggle('ar-preview-mode', isPreview);
    previewBadge.style.display = isPreview ? 'inline-flex' : 'none';

    const camera = sceneEl && sceneEl.querySelector('a-camera');
    if (camera) {
      if (isPreview) {
        // look-controls y wasd-controls: ambos mueven la cámara. Se desactivan
        // con el bloqueo manual (🔒) y con el bloqueo temporal (selección o
        // arrastre del gizmo) para que el fondo quede estático.
        applyPreviewCameraControls();
        camera.setAttribute('position', PREVIEW_CAMERA_POSITION);
        camera.setAttribute('rotation', '0 0 0');
        // MindAR deja un near/far derivado de la cámara real que recorta los
        // objetos a 2 unidades. En Preview usamos un plano de corte propio.
        camera.setAttribute('camera', { near: 0.01, far: 1000, fov: 60 });
      } else {
        camera.setAttribute('look-controls', {
          enabled: false,
          mouseEnabled: false,
          touchEnabled: false
        });
        camera.setAttribute('wasd-controls', { enabled: false });
        camera.setAttribute('position', '0 0 0');
        camera.setAttribute('rotation', '0 0 0');

        const system = getSystem();
        const trackingActive = Boolean(system && system.video && system.controller);

        if (trackingActive) {
          // Restaurar la proyección que calcula MindAR para el tracking
          try { system._resize(); } catch (error) { /* noop */ }
        } else {
          // Valores por defecto de A-Frame hasta que arranque MindAR
          camera.setAttribute('camera', { near: 0.005, far: 10000, fov: 80 });
        }
      }
    }

    if (!sceneReady) return;

    if (isPreview) pauseTracking();
    else resumeTracking();
  };

  // ---------------------------------------------------------------------------
  // Renderizado del canvas tras cerrar menús flotantes / modales
  // ---------------------------------------------------------------------------
  /**
   * Fuerza a A-Frame a recalcular el tamaño del canvas y a renderizar la
   * escena. Sin esto, al cerrar un menú flotante (Añadir, Lista/Propiedades,
   * Target AR…) el canvas puede quedar con dimensiones obsoletas o congelado
   * hasta el siguiente gesto sobre la escena.
   */
  const renderSceneViewportNow = () => {
    if (disposed || !sceneEl) return;

    try {
      if (typeof sceneEl.resize === 'function') sceneEl.resize();

      const renderer = sceneEl.renderer;
      const canvas = sceneEl.canvas || (renderer && renderer.domElement);
      if (!renderer || !canvas) return;

      const host = canvas.parentElement;
      const width = Math.round(
        (host && (host.clientWidth || host.offsetWidth))
        || canvas.clientWidth
        || 0
      );
      const height = Math.round(
        (host && (host.clientHeight || host.offsetHeight))
        || canvas.clientHeight
        || 0
      );

      applyEditorPixelRatioCap();

      if (width > 0 && height > 0) {
        const pixelRatio = typeof renderer.getPixelRatio === 'function'
          ? renderer.getPixelRatio()
          : getEditorPixelRatio();
        const expectedWidth = Math.round(width * pixelRatio);
        const expectedHeight = Math.round(height * pixelRatio);

        if (canvas.width !== expectedWidth || canvas.height !== expectedHeight) {
          renderer.setSize(width, height, false);
        }

        const camera = sceneEl.camera;
        if (camera) {
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
        }
      }

      const camera = sceneEl.camera;
      const sceneObject = sceneEl.object3D;
      if (camera && sceneObject) {
        renderer.render(sceneObject, camera);
      }
    } catch (error) {
      // La escena puede estar inicializándose o cerrándose: no bloquear la UI.
    }
  };

  const refreshSceneViewport = () => {
    if (disposed || !sceneEl) return;

    // Render inmediato + dos frames siguientes (por si el cierre del menú
    // cambia estilos/layout en el mismo tick) + un respaldo temporizado.
    renderSceneViewportNow();
    if (viewportRefreshRaf) {
      window.cancelAnimationFrame(viewportRefreshRaf);
      viewportRefreshRaf = 0;
    }
    viewportRefreshRaf = window.requestAnimationFrame(() => {
      viewportRefreshRaf = window.requestAnimationFrame(() => {
        viewportRefreshRaf = 0;
        renderSceneViewportNow();
      });
    });
    if (viewportRefreshTimer) window.clearTimeout(viewportRefreshTimer);
    viewportRefreshTimer = window.setTimeout(() => {
      viewportRefreshTimer = 0;
      renderSceneViewportNow();
    }, 140);
  };

  // ---------------------------------------------------------------------------
  // Modal de Target AR (.mind)
  // ---------------------------------------------------------------------------
  const openTargetModal = () => {
    const projectId = store.get('currentProjectId') || getProjectIdFromUrl();

    let modal;

    const closeModal = () => {
      if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
      refreshSceneViewport();
    };

    const wrapper = createElement('div', { classNames: ['target-modal'] });

    const statusText = createElement('p', {
      classNames: ['target-modal__status'],
      content: currentTargetSrc === DEFAULT_TARGET_SRC
        ? 'Usando el target de ejemplo (card.mind).'
        : 'Usando un target personalizado de este proyecto.'
    });
    wrapper.appendChild(statusText);

    wrapper.appendChild(createElement('a', {
      classNames: ['target-modal__link'],
      attributes: {
        href: currentTargetSrc,
        target: '_blank',
        rel: 'noopener noreferrer'
      },
      content: currentTargetSrc
    }));

    const fileInput = createElement('input', {
      classNames: ['target-modal__file'],
      attributes: {
        type: 'file',
        accept: '.mind,application/octet-stream'
      }
    });
    wrapper.appendChild(fileInput);

    wrapper.appendChild(createElement('p', {
      classNames: ['target-modal__hint'],
      content: 'Sube el archivo .mind generado con MindAR Image Targets Compiler. Se guardará en Supabase Storage y se usará en el Player.'
    }));

    if (!projectId) {
      wrapper.appendChild(createElement('p', {
        classNames: ['target-modal__hint', 'target-modal__hint--warning'],
        content: 'Abre un proyecto desde el Dashboard para poder guardar un target propio.'
      }));
    }

    const uploadBtn = Button({
      variant: 'primary',
      label: 'Subir target',
      onClick: async () => {
        const file = fileInput.files && fileInput.files[0];

        if (!projectId) {
          window.alert('Abre un proyecto desde el Dashboard para asociar el target.');
          return;
        }
        if (!file) {
          window.alert('Selecciona un archivo .mind.');
          return;
        }

        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo...';

        try {
          const targetUrl = await uploadTargetFile(file, projectId);
          await updateProjectTarget(projectId, targetUrl);

          currentTargetSrc = targetUrl;
          if (currentProject) currentProject.target_src = targetUrl;

          closeModal();
          restartScene(targetUrl);
          console.log('Target MindAR actualizado:', targetUrl);
        } catch (error) {
          console.error('Error subiendo el target MindAR:', error);
          window.alert('No se pudo subir el target. Revisa el bucket "ar-targets" y tus políticas de Storage.');
          uploadBtn.disabled = false;
          uploadBtn.textContent = 'Subir target';
        }
      }
    });
    wrapper.appendChild(uploadBtn);

    const resetBtn = Button({
      variant: 'outline',
      label: 'Usar target de ejemplo',
      onClick: async () => {
        if (!projectId) return;

        resetBtn.disabled = true;

        try {
          await updateProjectTarget(projectId, null);
          currentTargetSrc = DEFAULT_TARGET_SRC;
          if (currentProject) currentProject.target_src = null;

          closeModal();
          restartScene(DEFAULT_TARGET_SRC);
        } catch (error) {
          console.error('Error restableciendo el target MindAR:', error);
          window.alert('No se pudo restablecer el target. Inténtalo de nuevo.');
          resetBtn.disabled = false;
        }
      }
    });

    if (!projectId) {
      uploadBtn.disabled = true;
      resetBtn.disabled = true;
    }
    wrapper.appendChild(resetBtn);

    modal = Modal({
      title: 'Target AR (MindAR)',
      content: wrapper,
      actions: [
        Button({ variant: 'outline', label: 'Cerrar', onClick: closeModal })
      ],
      onClose: closeModal
    });

    document.body.appendChild(modal);
  };

  // ---------------------------------------------------------------------------
  // Toolbar
  // ---------------------------------------------------------------------------
  const toolbar = createElement('div', {
    classNames: ['editor-toolbar']
  });
  const toolbarActions = createElement('div', {
    classNames: ['editor-toolbar__actions']
  });
  toolbar.appendChild(toolbarActions);

  toolbarActions.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Cubo', className: 'editor-add-action', onClick: () => editorActions.addElement('box') }));
  toolbarActions.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Texto', className: 'editor-add-action', onClick: () => editorActions.addElement('text') }));
  toolbarActions.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Imagen', className: 'editor-add-action', onClick: () => editorActions.addElement('image') }));
  toolbarActions.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Video', className: 'editor-add-action', onClick: () => editorActions.addElement('video') }));
  toolbarActions.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Lottie', className: 'editor-add-action', onClick: () => editorActions.addElement('lottie') }));
  const modelBtn = Button({ variant: 'primary', size: 'sm', label: '+ Modelo 3D', className: 'editor-add-action', onClick: () => editorActions.addElement('model-3d') });
  modelBtn.title = 'Añade un modelo 3D (.glb/.gltf); súbelo desde el Inspector';
  toolbarActions.appendChild(modelBtn);

  // Acceso rápido al Lottie local public/heart.json (escala 0.5 para que no sea demasiado grande)
  const heartButton = Button({
    variant: 'primary',
    size: 'sm',
    label: 'Añadir Corazón',
    className: 'editor-add-action',
    onClick: () => editorActions.addElement('lottie', {
      src: '/heart.json',
      width: 1,
      height: 1,
      scale: { x: 0.5, y: 0.5, z: 0.5 }
    })
  });
  heartButton.title = 'Añade un Lottie con /heart.json a escala 0.5';
  toolbarActions.appendChild(heartButton);

  const previewBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Modo Preview',
    onClick: () => editorActions.togglePreviewMode()
  });
  toolbar.appendChild(previewBtn);

  const renderPreviewButton = (active) => {
    previewBtn.textContent = active ? 'Salir de Preview' : 'Modo Preview';
    previewBtn.classList.toggle('btn--primary', active);
    previewBtn.classList.toggle('btn--outline', !active);
    previewBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    previewBtn.title = active
      ? 'Volver al seguimiento del target físico'
      : 'Editar sin apuntar al target físico (espacio libre)';
  };
  renderPreviewButton(Boolean(store.get('isPreviewMode')));
  toolbarActions.appendChild(previewBtn);

  // Toast temporal para confirmar el guardado manual.
  saveToast = createElement('div', {
    classNames: ['editor-save-toast'],
    attributes: { role: 'status', 'aria-live': 'polite' }
  });
  saveToast.hidden = true;
  canvasArea.appendChild(saveToast);

  const showSaveToast = (message, isError = false) => {
    if (disposed || !saveToast) return;
    saveToast.textContent = message;
    saveToast.classList.toggle('is-error', Boolean(isError));
    saveToast.hidden = false;
    if (saveToastTimer) window.clearTimeout(saveToastTimer);
    saveToastTimer = window.setTimeout(() => {
      saveToastTimer = 0;
      if (saveToast) saveToast.hidden = true;
    }, 2400);
  };

  const handleSaveProject = async () => {
    if (savingProject || disposed) return;
    savingProject = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.setAttribute('aria-busy', 'true');
    }
    try {
      await saveProjectNow();
      if (disposed) return;
      showSaveToast('Proyecto guardado');
    } catch (error) {
      console.error('Error guardando el proyecto:', error);
      if (disposed) return;
      showSaveToast('No se pudo guardar el proyecto', true);
    } finally {
      savingProject = false;
      if (!disposed && saveBtn) {
        saveBtn.disabled = false;
        saveBtn.removeAttribute('aria-busy');
      }
    }
  };

  // Guardado manual: botón junto a "Salir de Preview" en la barra superior.
  saveBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: '💾 Guardar',
    className: 'editor-save-btn',
    onClick: () => { void handleSaveProject(); }
  });
  saveBtn.setAttribute('type', 'button');
  saveBtn.title = 'Guardar los cambios del proyecto';
  toolbarActions.appendChild(saveBtn);

  const targetBtn = Button({ variant: 'outline', size: 'sm', label: 'Target AR', onClick: openTargetModal });
  targetBtn.disabled = true;
  toolbarActions.appendChild(targetBtn);

  canvasArea.appendChild(toolbar);

  // ---------------------------------------------------------------------------
  // Panel flotante de herramientas del gizmo (solo visible en Modo Preview)
  // ---------------------------------------------------------------------------
  const gizmoPanel = createElement('div', {
    classNames: ['gizmo-panel'],
    attributes: { style: 'display: none;' }
  });

  gizmoPanel.appendChild(createElement('span', {
    classNames: ['gizmo-panel__title'],
    content: 'Gizmo'
  }));

  const GIZMO_MODE_BUTTONS = [
    { mode: 'translate', label: 'Mover', title: 'Mover el objeto (arrastra los ejes rojo X, verde Y o azul Z)' },
    { mode: 'rotate', label: 'Rotar', title: 'Rotar el objeto (arrastra los anillos de colores)' },
    { mode: 'scale', label: 'Escalar', title: 'Escalar el objeto (arrastra los cubos de cada eje)' }
  ];

  const gizmoModeButtons = new Map();
  GIZMO_MODE_BUTTONS.forEach(({ mode, label, title }) => {
    const modeBtn = Button({
      variant: 'outline',
      size: 'sm',
      label,
      className: 'gizmo-panel__btn',
      onClick: () => editorActions.setTransformMode(mode)
    });
    modeBtn.title = title;
    modeBtn.dataset.mode = mode;
    modeBtn.setAttribute('aria-label', `${label} objeto`);
    gizmoModeButtons.set(mode, modeBtn);
    gizmoPanel.appendChild(modeBtn);
  });

  const deselectBtn = Button({
    variant: 'ghost',
    size: 'sm',
    label: 'Deseleccionar',
    className: 'gizmo-panel__btn gizmo-panel__deselect',
    onClick: () => editorActions.selectElement(null)
  });
  deselectBtn.title = 'Soltar la selección y ocultar el gizmo';
  gizmoPanel.appendChild(deselectBtn);

  const gizmoHint = createElement('span', {
    classNames: ['gizmo-panel__hint'],
    content: 'Selecciona un objeto en la escena o en la lista para moverlo, rotarlo o escalarlo.'
  });
  gizmoPanel.appendChild(gizmoHint);

  // Panel de herramientas del gizmo: segunda fila de la barra superior
  // (siempre visible sobre el canvas sin tapar la escena ni quedar bajo el fold)
  toolbar.appendChild(gizmoPanel);

  // Botón flotante "Centrar cámara": esquina inferior derecha del canvas.
  // Centra la vista en el objeto seleccionado y ajusta el zoom automáticamente.
  centerCameraBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Centrar cámara',
    className: 'editor-center-camera',
    onClick: () => centerCameraOnSelection()
  });
  centerCameraBtn.setAttribute('type', 'button');
  centerCameraBtn.setAttribute('aria-label', 'Centrar cámara en el objeto seleccionado y ajustar zoom');
  centerCameraBtn.title = 'Selecciona un objeto en Modo Preview para centrar la cámara';
  centerCameraBtn.disabled = true;
  canvasArea.appendChild(centerCameraBtn);

  // ---------------------------------------------------------------------------
  // FABs móviles circulares (Glass/Neumorphism)
  //  - Inferior derecha: Mover / Rotar / Escalar (sincronizados con el gizmo)
  //  - Superior derecha: "+" que abre el menú flotante de añadir elementos
  //  - Inferior izquierda: Lista / Propiedades (Solo Lista en móvil)
  // ---------------------------------------------------------------------------
  const fabGizmoGroup = createElement('div', {
    classNames: ['editor-fab-group', 'editor-fab-group--gizmo'],
    attributes: { role: 'group', 'aria-label': 'Herramientas de transformación' }
  });
  fabGizmoGroup.hidden = !isPreview;

  const fabModeButtons = new Map();
  GIZMO_MODE_BUTTONS.forEach(({ mode, label, title }) => {
    const fabModeBtn = Button({
      variant: 'outline',
      size: 'sm',
      label,
      className: 'editor-fab editor-fab--mode',
      onClick: () => editorActions.setTransformMode(mode)
    });
    fabModeBtn.setAttribute('type', 'button');
    fabModeBtn.title = title;
    fabModeBtn.dataset.mode = mode;
    fabModeBtn.setAttribute('aria-label', `${label} objeto`);
    fabModeBtn.setAttribute('aria-pressed', 'false');
    fabModeButtons.set(mode, fabModeBtn);
    fabGizmoGroup.appendChild(fabModeBtn);
  });
  canvasArea.appendChild(fabGizmoGroup);

  const fabAddBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: '+',
    className: 'editor-fab editor-fab--add',
    onClick: () => setAddMenuOpen(!addMenuOpen)
  });
  fabAddBtn.setAttribute('type', 'button');
  fabAddBtn.setAttribute('aria-label', 'Añadir elemento');
  fabAddBtn.setAttribute('aria-haspopup', 'menu');
  fabAddBtn.setAttribute('aria-expanded', 'false');
  fabAddBtn.setAttribute('aria-controls', 'editor-add-menu');
  fabAddBtn.title = 'Añadir elemento';
  canvasArea.appendChild(fabAddBtn);

  const addMenuBackdrop = createElement('div', {
    classNames: ['editor-fab-backdrop'],
    attributes: { 'aria-hidden': 'true' }
  });
  addMenuBackdrop.hidden = true;
  addMenuBackdrop.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    setAddMenuOpen(false);
  });
  canvasArea.appendChild(addMenuBackdrop);

  const addMenu = createElement('div', {
    classNames: ['editor-add-menu'],
    attributes: { id: 'editor-add-menu', role: 'menu', 'aria-label': 'Añadir elemento' }
  });
  addMenu.hidden = true;
  addMenu.appendChild(createElement('span', {
    classNames: ['editor-add-menu__title'],
    content: 'Añadir elemento'
  }));

  const ADD_MENU_ITEMS = [
    { label: 'Cubo', type: 'box' },
    { label: 'Texto', type: 'text' },
    { label: 'Imagen', type: 'image' },
    { label: 'Video', type: 'video' },
    { label: 'Lottie', type: 'lottie' },
    { label: 'Modelo 3D', type: 'model-3d' },
    {
      label: 'Corazón',
      type: 'lottie',
      properties: { src: '/heart.json', width: 1, height: 1, scale: { x: 0.5, y: 0.5, z: 0.5 } }
    }
  ];
  ADD_MENU_ITEMS.forEach(({ label, type, properties }) => {
    const item = Button({
      variant: 'outline',
      size: 'sm',
      label: `+ ${label}`,
      className: 'editor-add-menu__item'
    });
    item.setAttribute('type', 'button');
    item.setAttribute('role', 'menuitem');
    item.dataset.type = type;
    item.addEventListener('click', () => {
      editorActions.addElement(type, properties || {});
      setAddMenuOpen(false);
    });
    addMenu.appendChild(item);
  });
  canvasArea.appendChild(addMenu);

  const fabListBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Lista',
    className: 'editor-fab editor-fab--list',
    onClick: () => toggleListPanel()
  });
  fabListBtn.setAttribute('type', 'button');
  fabListBtn.setAttribute('aria-label', 'Lista de elementos y propiedades');
  fabListBtn.setAttribute('aria-pressed', 'false');
  fabListBtn.title = 'Mostrar Lista y Propiedades';
  canvasArea.appendChild(fabListBtn);

  // Botón colapsable "⚙️ Propiedades": muestra u oculta el panel de
  // propiedades numéricas del inspector. En móvil arranca oculto.
  const fabPropertiesBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: '⚙️ Propiedades',
    className: 'editor-fab-properties',
    onClick: () => togglePropertiesPanel()
  });
  fabPropertiesBtn.setAttribute('type', 'button');
  fabPropertiesBtn.setAttribute('aria-controls', 'editor-inspector-panel');
  fabPropertiesBtn.setAttribute('aria-expanded', propertiesOpen ? 'true' : 'false');
  canvasArea.appendChild(fabPropertiesBtn);

  // Botón flotante de bloqueo manual de cámara (🔒): al activarlo se
  // deshabilitan look-controls y wasd-controls; al desactivarlo vuelven
  // a estar disponibles (si no hay un bloqueo temporal de selección/gizmo).
  const fabCameraLockBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: '🔒',
    className: 'editor-fab editor-fab--camera-lock',
    onClick: () => toggleManualCameraLock()
  });
  fabCameraLockBtn.setAttribute('type', 'button');
  fabCameraLockBtn.setAttribute('aria-pressed', 'false');
  fabCameraLockBtn.setAttribute('aria-label', 'Bloquear cámara');
  fabCameraLockBtn.title = 'Bloquear cámara (fija la vista 3D)';
  canvasArea.appendChild(fabCameraLockBtn);

  function setAddMenuOpen(open) {
    const next = Boolean(open);
    if (addMenuOpen === next) return;
    addMenuOpen = next;
    addMenu.hidden = !next;
    addMenuBackdrop.hidden = !next;
    fabAddBtn.classList.toggle('is-open', next);
    fabAddBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    fabAddBtn.setAttribute('aria-label', next ? 'Cerrar menú de añadir elemento' : 'Añadir elemento');
    mainContainer.classList.toggle('has-add-menu', next);

    if (!next && addMenu.contains(document.activeElement)) {
      try { fabAddBtn.focus({ preventScroll: true }); } catch (error) { /* noop */ }
    }
    if (next) {
      const firstItem = addMenu.querySelector('button');
      if (firstItem) {
        try { firstItem.focus({ preventScroll: true }); } catch (error) { /* noop */ }
      }
    }

    // Abrir o cerrar el menú flotante nunca debe dejar el canvas congelado.
    refreshSceneViewport();
  }

  mainContainer.appendChild(canvasArea);
  inspectorPanel = ElementInspector();
  mainContainer.appendChild(inspectorPanel);

  // ---------------------------------------------------------------------------
  // Selección de elementos en la escena (clic directo + deselección en vacío)
  // ---------------------------------------------------------------------------
  // Marca de "el click actual pertenece a un gesto del gizmo". Evita el click
  // sintético que A-Frame emite al soltar el ratón tras arrastrar un eje. Se
  // limpia en cada pointerdown nuevo sobre el canvas para no bloquear
  // selecciones legítimas posteriores (incluido un cambio rápido A -> B -> C).
  const isGizmoClickBlocked = () => {
    if (!sceneEl) return false;

    let actuallyDragging = false;
    if (sceneEl.object3D) {
      sceneEl.object3D.traverse((object) => {
        if (object && object.isTransformControls && object.dragging) {
          actuallyDragging = true;
        }
      });
    }

    // Autocorrección: si la bandera quedó activa sin un arrastre real en curso,
    // se limpia para que nunca bloquee la selección.
    if (sceneEl.__ctiGizmoDragging && !actuallyDragging) {
      sceneEl.__ctiGizmoDragging = false;
    }

    if (sceneEl.__ctiGizmoDragging || actuallyDragging) return true;

    return Boolean(sceneEl.__ctiGizmoDragEnded);
  };

  let selectionRaycaster = null;

  /**
   * Devuelve la entidad raíz `.cti-element-root` que hay bajo el puntero.
   * Usa un Raycaster propio contra los elementos de #target-root:
   *  - el gizmo, el plano de referencia, la rejilla y la UI quedan fuera,
   *  - los textos funcionan gracias a su raycast 2D (aframeTextRaycast).
   */
  const pickSceneElement = (clientX, clientY) => {
    if (!sceneEl || !sceneReady) return null;

    const THREE = window.THREE;
    const camera = sceneEl.camera;
    const canvas = sceneEl.canvas;
    const targetRoot = sceneWrapper.querySelector('#target-root');
    if (!THREE || !camera || !canvas || !targetRoot) return null;

    const roots = Array.from(targetRoot.children).filter((child) => (
      child
      && child.classList
      && child.classList.contains('cti-element-root')
      && child.object3D
    ));
    if (!roots.length) return null;

    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;

    if (!selectionRaycaster) selectionRaycaster = new THREE.Raycaster();
    selectionRaycaster.setFromCamera({ x: nx, y: ny }, camera);

    const isVisibleInScene = (object) => {
      let node = object;
      while (node) {
        if (node.visible === false) return false;
        if (node === sceneEl.object3D) break;
        node = node.parent;
      }
      return true;
    };

    const hits = selectionRaycaster.intersectObjects(
      roots.map((root) => root.object3D),
      true
    );

    for (let i = 0; i < hits.length; i += 1) {
      const hitObject = hits[i].object;
      if (!hitObject) continue;

      // No seleccionar mallas ocultas (texto aún cargando fuente, Lottie
      // esperando textura, etc.): el Raycaster de Three no filtra `visible`.
      if (!isVisibleInScene(hitObject)) continue;
      if (hitObject.material && hitObject.material.visible === false) continue;

      let entityEl = hitObject.el;

      // Los hijos de modelos 3D/GLTF pueden no tener `el`: subimos por el
      // grafo de objetos hasta encontrar la entidad A-Frame propietaria.
      let node = hitObject;
      while (!entityEl && node) {
        node = node.parent;
        entityEl = node && node.el;
      }

      const rootEl = entityEl && entityEl.closest
        ? entityEl.closest('.cti-element-root')
        : null;
      if (rootEl && roots.indexOf(rootEl) !== -1) return rootEl;
    }

    return null;
  };

  /**
   * Aplica la selección resultado de un clic en la escena:
   *  - si hay elemento, deselecciona el anterior y selecciona el nuevo,
   *  - si el clic cae en zona vacía de la rejilla/escena, deselecciona.
   */
  const applySceneSelection = (rootEl) => {
    const current = store.get('selectedElementId');
    const currentId = current === null || current === undefined || current === ''
      ? null
      : String(current);

    if (!rootEl) {
      // Tocar una zona vacía del canvas suelta la selección y reactiva la cámara.
      unlockCameraControls();
      if (currentId !== null) editorActions.deselectElement();
      return;
    }

    const nextId = String(rootEl.id);
    if (currentId !== nextId) {
      if (currentId !== null) editorActions.deselectElement();
      editorActions.selectElement(nextId);
    }

    // Debug de selección de videos: confirma id, object3D y disponibilidad
    // de la malla del plano de video (necesaria para el gizmo de escala).
    const selectedEl = (store.get('editorElements') || []).find(el => String(el.id) === nextId);
    if (selectedEl && selectedEl.type === 'video') {
      const videoEntity = rootEl.querySelector('a-video') || rootEl.querySelector('.cti-visual') || rootEl;
      const videoMesh = typeof videoEntity.getObject3D === 'function'
        ? videoEntity.getObject3D('mesh')
        : null;
      console.log('Video clicked', videoEntity);
      console.log('[Video select]', {
        id: videoEntity.id || rootEl.id,
        object3D: videoEntity.object3D,
        hasMesh: Boolean(videoMesh),
        mesh: videoMesh
      });
    }

    // Tocar un elemento bloquea la cámara de inmediato (fondo estático).
    lockCameraControls('selection');
  };

  let unbindSceneSelection = null;

  const unbindSceneSelectionHandlers = () => {
    if (!unbindSceneSelection) return;
    try { unbindSceneSelection(); } catch (error) { /* noop */ }
    unbindSceneSelection = null;
  };

  /**
   * Listener DOM sobre el canvas:
   *  - evita que un arrastre de cámara (look-controls) cuente como clic,
   *  - selecciona el elemento bajo el puntero con Raycaster propio,
   *  - deselecciona al hacer clic en una zona vacía.
   */
  const bindSceneSelection = () => {
    unbindSceneSelectionHandlers();

    const scene = sceneEl;
    const canvas = scene && scene.canvas;
    if (!scene || !canvas) return;

    let pointerDown = null;

    const onPointerDown = (event) => {
      // Un gesto nuevo invalida la marca del arrastre anterior del gizmo.
      scene.__ctiGizmoDragEnded = false;

      if (event.button !== undefined && event.button !== 0) {
        pointerDown = null;
        return;
      }
      pointerDown = { x: event.clientX, y: event.clientY };
    };

    const onCanvasClick = (event) => {
      const down = pointerDown;
      pointerDown = null;

      if (disposed || !sceneReady || sceneEl !== scene) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (!down) return;

      // Arrastre (rotar cámara, seleccionar texto, etc.): no es un clic.
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (moved > 6) return;

      if (isGizmoClickBlocked()) return;

      applySceneSelection(pickSceneElement(event.clientX, event.clientY));
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('click', onCanvasClick);

    unbindSceneSelection = () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('click', onCanvasClick);
    };
  };

  // ---------------------------------------------------------------------------
  // Escena A-Frame
  // ---------------------------------------------------------------------------
  const initScene = (targetSrc = currentTargetSrc) => {
    if (sceneWrapper.innerHTML !== '') return;

    currentTargetSrc = targetSrc || DEFAULT_TARGET_SRC;

    // En móvil se fuerza antialias: false y high-performance para aligerar la
    // GPU; en escritorio se mantiene el antialias para máxima nitidez.
    const antialias = isMobileDevice() ? 'false' : 'true';

    // autoStart: false -> nosotros controlamos cuándo arranca la cámara.
    // Así abrir el editor en Modo Preview no enciende la webcam.
    sceneWrapper.innerHTML = `
      <a-scene mindar-image="${buildMindarImageAttribute({ targetSrc: currentTargetSrc, autoStart: false })}" embedded renderer="antialias: ${antialias}; alpha: true; colorManagement: true; powerPreference: high-performance;" vr-mode-ui="enabled: false">
        <a-assets></a-assets>
        <a-camera position="0 0 0" look-controls="enabled: false">
          <a-entity cursor="rayOrigin: mouse; fuse: false" raycaster="objects: .editable, .clickable"></a-entity>
        </a-camera>
        <a-entity id="target-root" mindar-image-target="targetIndex: 0"></a-entity>
        <a-entity id="preview-root" visible="false"></a-entity>
      </a-scene>
    `;

    sceneEl = sceneWrapper.querySelector('a-scene');
    sceneEl.__ctiPreviewMode = false;
    sceneEl.__ctiCameraLocked = false;
    sceneEl.__ctiCameraLockReason = null;
    // El componente transform-controls delega en estos hooks para que el
    // bloqueo/restauración de cámara sea único (look-controls + wasd-controls).
    sceneEl.__ctiLockCameraControls = (reason) => lockCameraControls(reason || 'gizmo');
    sceneEl.__ctiUnlockCameraControls = () => unlockCameraControls();
    lockedCameraControls = null;
    sceneEl.__ctiGizmoDragging = false;
    sceneEl.__ctiGizmoDragEnded = false;
    sceneReady = false;
    isPreview = false;

    // Neutralizar el resize de MindAR antes de que arranque la cámara
    guardMindarResize(getSystem());

    buildPreviewHelpers(sceneWrapper.querySelector('#preview-root'));
    setupTargetReference(sceneWrapper.querySelector('#preview-root'));

    // Si MindAR alcanza a emitir una actualización de tracking en Preview,
    // reafirmar el ancla en la identidad justo después.
    const targetRootEl = sceneWrapper.querySelector('#target-root');
    if (targetRootEl) {
      targetRootEl.addEventListener('targetUpdate', () => {
        if (disposed || !isPreview) return;
        Promise.resolve().then(pinPreviewAnchor);
      });
    }

    sceneEl.addEventListener('renderstart', applyEditorPixelRatioCap, { once: true });

    sceneEl.addEventListener('loaded', () => {
      if (disposed) return;
      console.log('A-Scene lista');
      applyEditorPixelRatioCap();
      guardMindarResize(getSystem());
      sceneReady = true;
      applyPreviewMode(true);
      syncScene();
      syncGizmo();
      bindSceneSelection();
    });

    // Si la cámara termina de iniciar estando en Preview, vuelve a pausarse
    sceneEl.addEventListener('arReady', () => {
      if (disposed) return;
      if (store.get('isPreviewMode')) pauseTracking();
    });

    sceneEl.addEventListener('arError', (event) => {
      if (disposed) return;
      console.warn('[CTI-AR] No se pudo iniciar la cámara AR:', event.detail);
    });
  };

  const restartScene = (targetSrc) => {
    if (sceneEl) sceneEl.__ctiPreviewMode = false;
    lockedCameraControls = null;
    unbindSceneSelectionHandlers();
    detachGizmo();
    clearTargetReference();
    teardownARScene(sceneEl, sceneWrapper, { removeContainer: false });
    sceneEl = null;
    sceneReady = false;
    sceneWrapper.innerHTML = '';
    sceneWrapper.classList.remove('is-preview');
    initScene(targetSrc);
  };

  const TAG_BY_TYPE = {
    box: 'a-box',
    text: 'a-text',
    image: 'a-plane',
    video: 'a-video',
    lottie: 'a-entity',
    'model-3d': 'a-gltf-model'
  };

  /**
   * Crea la entidad raíz de un elemento con sus capas de animación:
   *  root (.editable, transform base + gizmo + clase CSS)
   *    └─ nativeLayer (atributo animation de A-Frame)
   *         └─ cssLayer (puente cti-css-anim)
   *              └─ visual (geometría/texto/media/Lottie, también .editable
   *                        para que el raycaster del cursor lo intersecte)
   */
  const createEditorEntity = (el) => {
    const id = String(el.id);
    const root = document.createElement('a-entity');
    root.setAttribute('id', id);
    root.setAttribute('data-id', id);
    // `.clickable` es el alias explícito de selección directa que comparten
    // todos los elementos (incluidos videos) con el raycaster del cursor.
    root.classList.add('editable', 'clickable', 'cti-element-root');
    // Tipo de elemento para que los efectos CSS (p. ej. blur en imágenes)
    // sepan a qué materiales aplicarlos.
    root.dataset.elementType = String(el.type || '');
    root.__editorProps = {};

    const selectFromPointer = (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      // Ignorar el click que A-Frame emite al soltar el ratón sobre un
      // objeto que estaba debajo del gizmo durante un arrastre.
      if (isGizmoClickBlocked()) return;
      applySceneSelection(root);
    };
    root.addEventListener('click', selectFromPointer);

    const visual = document.createElement(TAG_BY_TYPE[el.type] || 'a-entity');
    visual.classList.add('editable', 'clickable', 'cti-visual');
    // Las entidades de video (a-video) y cualquier entidad con material de
    // video se seleccionan igual que las imágenes: el raycaster propio del
    // canvas las intersecta y estos listeners cubren también el cursor de
    // A-Frame cuando el evento llega directamente a la entidad visual.
    visual.addEventListener('click', (event) => {
      if (String(el.type) === 'video') console.log('Video clicked', visual);
      selectFromPointer(event);
    });
    visual.addEventListener('mousedown', (event) => {
      // En Modo Preview el arrastre del gizmo tiene prioridad; la selección
      // se resuelve con el clic del canvas al soltar.
      if (isPreview) return;
      if (String(el.type) === 'video') console.log('Video clicked', visual);
      selectFromPointer(event);
    });
    const parts = createAnimationRig(root, visual);
    root.__editorParts = parts;
    return root;
  };

  /**
   * Actualiza un vector solo si cambió: evita que A-Frame reinicialice la
   * entidad en cada sincronización (fuente de parpadeos y saltos).
   */
  const setVec3 = (entity, attribute, value) => {
    if (!value) return;
    const current = entity.getAttribute(attribute);
    if (current
      && current.x === value.x
      && current.y === value.y
      && current.z === value.z) {
      return;
    }
    entity.setAttribute(attribute, `${value.x} ${value.y} ${value.z}`);
  };

  const disposeAsset = (asset) => {
    if (!asset) return;

    if (asset.srcObject) {
      asset.srcObject.getTracks().forEach(track => track.stop());
    }

    if (asset.tagName === 'VIDEO') {
      try { asset.pause(); } catch (error) { /* noop */ }
      asset.removeAttribute('src');
      try { asset.load(); } catch (error) { /* noop */ }
    }

    asset.remove();
  };

  /**
   * Sincroniza la escena de forma incremental: actualiza las entidades que ya
   * existen, crea las nuevas y elimina las que ya no están en el store.
   * Los elementos viven siempre en #target-root (el ancla de MindAR); en
   * Modo Preview applyPreviewMode fija ese ancla en la identidad.
   */
  const syncScene = () => {
    if (!sceneReady) return;

    const root = sceneWrapper.querySelector('#target-root');
    const assetsRoot = sceneWrapper.querySelector('a-assets');
    if (!root || !assetsRoot) return;

    const elements = store.get('editorElements') || [];
    const activeIds = new Set();
    const existing = new Map();
    // Las animaciones se reproducen inmediatamente en el Editor (igual que en
    // el Player) al elegir un efecto en el Inspector, sin esperar al Preview.
    const animationsActive = true;

    Array.from(root.children).forEach(child => {
      if (child.id) existing.set(child.id, child);
    });

    elements.forEach(el => {
      const id = String(el.id);
      activeIds.add(id);

      let entity = existing.get(id) || null;
      if (entity) existing.delete(id);

      if (!entity) {
        entity = createEditorEntity(el);
        root.appendChild(entity);
      }

      const parts = entity.__editorParts || null;
      const visual = parts ? parts.visual : entity;

      // Mientras el gizmo arrastra este objeto, TransformControls es dueño de
      // su transformación: no pisarla desde el store hasta soltar.
      const gizmoComponent = entity.components && entity.components['transform-controls'];
      const gizmoControls = gizmoComponent && gizmoComponent.controls;
      const isDraggingGizmo = Boolean(
        gizmoControls
        && gizmoControls.dragging
        && (gizmoControls.object === entity.object3D
          || gizmoControls.object === gizmoComponent.targetObject)
      );

      if (!isDraggingGizmo) {
        setVec3(entity, 'position', el.position || { x: 0, y: 0, z: 0.01 });
        setVec3(entity, 'scale', el.scale || { x: 1, y: 1, z: 1 });
        setVec3(entity, 'rotation', el.rotation || { x: 0, y: 0, z: 0 });
      }

      // Animaciones: idénticas para todos los tipos (texto, imagen PNG, etc.).
      // El atributo nativo `animation` se aplica sobre la entidad visual
      // (a-plane/a-image/a-text) y la clase .anim-* sobre la raíz y la visual.
      if (parts) {
        if (animationsActive && hasNativeCssEffect(el.cssEffect)) {
          applyCssEffectNativeAnimation(visual, el.cssEffect, true);
        } else {
          applyCssEffectNativeAnimation(visual, '', false);
          applyNativeAnimation(visual, el.animation, animationsActive);
        }
        applyCssEffect(entity, parts.cssLayer, el.cssEffect, animationsActive, visual);
      }

      if (el.type === 'box') {
        const color = el.color || '#FF0000';
        if (entity.__editorProps.color !== color) {
          visual.setAttribute('color', color);
          entity.__editorProps.color = color;
        }
        return;
      }

      if (el.type === 'text') {
        const value = el.value || 'Text';

        // Solo glifos: fuente, color, opacidad, side double y sin fondo.
        applyTextAppearance(visual, el);

        if (entity.__editorProps.value !== value) {
          visual.setAttribute('value', value);
          entity.__editorProps.value = value;
        }
        if (entity.__editorProps.align !== 'center') {
          visual.setAttribute('align', 'center');
          entity.__editorProps.align = 'center';
        }
        // La geometría SDF del texto es 2D: sin este raycast propio el
        // raycaster de Three nunca intersecta `a-text` y no se puede
        // seleccionar haciendo clic en la escena.
        ensureTextRaycastable(visual);
        return;
      }

      if (el.type === 'lottie') {
        const src = typeof el.src === 'string' ? el.src.trim() : '';
        const width = Number(el.width) > 0 ? Number(el.width) : 1;
        const height = Number(el.height) > 0 ? Number(el.height) : 1;
        const sig = src ? `${src}|${width}|${height}` : '';

        if (visual.__ctiLottieSig !== sig) {
          visual.__ctiLottieSig = sig;
          if (sig) {
            visual.setAttribute('cti-lottie', { src, width, height });
          } else {
            visual.removeAttribute('cti-lottie');
          }
        }
        return;
      }

      if (el.type === 'model-3d') {
        const src = typeof el.src === 'string' ? el.src.trim() : '';

        if (entity.__editorProps.modelSrc !== src) {
          entity.__editorProps.modelSrc = src;
          if (src) {
            // Componente nativo de A-Frame 1.6: descarga el .glb/.gltf y monta
            // su escena Three.js en la entidad. `gltf-model` es de una sola
            // propiedad: recibe directamente la URL (no un objeto {src}).
            visual.setAttribute('gltf-model', src);
          } else {
            // Sin URL: retirar el componente limpia el modelo anterior.
            visual.removeAttribute('gltf-model');
          }
        }

        // Las animaciones embebidas del GLB (clips de esqueleto/morph) se
        // reproducen en Modo Preview; fuera de Preview quedan pausadas.
        // El componente sigue montado para liberar recursos al eliminar.
        applyModelAnimation(visual, animationsActive && el.playAnimations !== false);
        return;
      }

      if (el.type !== 'image' && el.type !== 'video') return;

      const isVideo = el.type === 'video';
      if (isVideo) {
        // Refuerzo explícito: a-video siempre es seleccionable directamente.
        visual.classList.add('clickable');
        visual.setAttribute('data-clickable', 'true');
      }
      const assetId = `asset-${id}`;
      let asset = assetsRoot.querySelector(`#${assetId}`);
      let srcChanged = false;

      // Transparencias: cualquier imagen (PNG/WebP con canal alfa) se pinta
      // con material transparente y alphaTest para evitar fondos blancos o
      // negros y halos en los bordes.
      if (!isVideo && entity.__editorProps.imageMaterial !== true) {
        visual.setAttribute('material', 'transparent: true; alphaTest: 0.5');
        entity.__editorProps.imageMaterial = true;
      }

      // Crear dinámicamente el <video> o <img> nativo dentro de <a-assets>
      if (!asset) {
        asset = document.createElement(isVideo ? 'video' : 'img');
        asset.id = assetId;
        srcChanged = true;

        // crossorigin DEBE asignarse antes de src para que el recurso
        // pueda usarse como textura WebGL sin SecurityError (texSubImage2D).
        asset.setAttribute('crossorigin', 'anonymous');
        asset.crossOrigin = 'anonymous';

        if (isVideo) {
          asset.setAttribute('loop', '');
          asset.setAttribute('muted', '');
          asset.setAttribute('playsinline', '');
          asset.setAttribute('preload', 'auto');
          asset.muted = true;
          asset.playsInline = true;
        }

        asset.__editorSrc = el.src;
        asset.setAttribute('src', el.src);
        assetsRoot.appendChild(asset);
      } else if (asset.__editorSrc !== el.src) {
        // Si el usuario cambió la URL desde el inspector, recargar el asset
        asset.__editorSrc = el.src;
        asset.setAttribute('src', el.src);
        srcChanged = true;
      }

      if (entity.__assetId !== assetId) {
        visual.setAttribute('src', `#${assetId}`);
        entity.__assetId = assetId;
      }

      const width = Number(el.width) || (isVideo ? 1.6 : 1);
      const height = Number(el.height) || (isVideo ? 0.9 : 1);

      if (entity.__editorProps.width !== width) {
        visual.setAttribute('width', width);
        entity.__editorProps.width = width;
      }
      if (entity.__editorProps.height !== height) {
        visual.setAttribute('height', height);
        entity.__editorProps.height = height;
      }

      const applyTexture = () => {
        applyMediaTextureTransform(visual, el, asset);

        if (isVideo && asset.paused) {
          asset.play().catch(() => {
            // Autoplay bloqueado: se reanudará con un gesto del usuario
          });
        }
      };

      const isReady = isVideo
        ? asset.readyState >= 2
        : (asset.complete && asset.naturalWidth > 0);

      // Esperar a que el asset tenga datos antes de crear la textura WebGL
      if (isReady) {
        applyTexture();
      }
      if (!isReady || srcChanged) {
        asset.addEventListener(isVideo ? 'loadeddata' : 'load', applyTexture, { once: true });
      }
    });

    // Eliminar entidades que ya no están en el store (limpiando animaciones/Lottie)
    existing.forEach(entity => {
      cleanupAnimationTree(entity);
      entity.remove();
    });

    // Eliminar assets huérfanos (imágenes/videos de elementos borrados)
    Array.from(assetsRoot.children).forEach(asset => {
      const assetId = asset.id || '';
      if (!assetId.startsWith('asset-')) return;

      const elementId = assetId.slice('asset-'.length);
      if (!activeIds.has(elementId)) disposeAsset(asset);
    });
  };

  // ---------------------------------------------------------------------------
  // Gizmo de edición (transform-controls) — solo en Modo Preview
  // ---------------------------------------------------------------------------
  const GIZMO_SIZE = DEFAULT_GIZMO_SIZE;
  let activeGizmoEntity = null;
  let activeGizmoHandler = null;
  let videoMeshRetryTimer = 0;

  const clearVideoMeshRetry = () => {
    if (videoMeshRetryTimer) {
      window.clearTimeout(videoMeshRetryTimer);
      videoMeshRetryTimer = 0;
    }
  };

  /**
   * Devuelve la malla del plano de video (a-video > mesh). El gizmo de los
   * videos debe adjuntarse a esta malla, nunca al object3D padre. Devuelve
   * null mientras A-Frame aún no ha creado la malla.
   */
  const resolveVideoGizmoMesh = (entity) => {
    if (!entity) return null;
    const candidates = [
      entity,
      entity.querySelector('a-video'),
      entity.querySelector('.cti-visual')
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (!candidate || typeof candidate.getObject3D !== 'function') continue;
      const mesh = candidate.getObject3D('mesh');
      if (mesh) return mesh;
    }
    return null;
  };

  // En móvil el gizmo 3D crece un 50% para facilitar el arrastre táctil.
  const getGizmoSize = () => (
    mobileQuery.matches
      ? Math.round(GIZMO_SIZE * MOBILE_GIZMO_FACTOR * 100) / 100
      : GIZMO_SIZE
  );

  const getTransformMode = () => {
    const mode = store.get('transformMode');
    return ['translate', 'rotate', 'scale'].includes(mode) ? mode : 'translate';
  };

  const renderGizmoPanel = () => {
    const selectedId = store.get('selectedElementId');
    const hasSelection = Boolean(
      isPreview
      && selectedId !== null
      && selectedId !== undefined
      && selectedId !== ''
      && (store.get('editorElements') || []).some(el => String(el.id) === String(selectedId))
    );
    const mode = getTransformMode();

    gizmoPanel.style.display = isPreview ? 'flex' : 'none';

    gizmoModeButtons.forEach((modeBtn, btnMode) => {
      const isActive = btnMode === mode;
      modeBtn.disabled = !hasSelection;
      modeBtn.classList.toggle('btn--primary', isActive);
      modeBtn.classList.toggle('btn--outline', !isActive);
      modeBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    if (fabGizmoGroup) fabGizmoGroup.hidden = !isPreview;
    fabModeButtons.forEach((fabBtn, btnMode) => {
      const isActive = btnMode === mode;
      fabBtn.disabled = !hasSelection;
      fabBtn.classList.toggle('is-active', isActive);
      fabBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      fabBtn.title = hasSelection
        ? GIZMO_MODE_BUTTONS.find(item => item.mode === btnMode).title
        : 'Selecciona un objeto para usar el gizmo';
    });

    deselectBtn.disabled = !hasSelection;
    gizmoHint.style.display = hasSelection ? 'none' : 'inline';

    if (centerCameraBtn) {
      centerCameraBtn.disabled = !hasSelection;
      centerCameraBtn.classList.toggle('is-ready', hasSelection);
      centerCameraBtn.title = hasSelection
        ? 'Centrar y enfocar la cámara en el objeto seleccionado'
        : 'Selecciona un objeto en Modo Preview para centrar la cámara';
    }
  };

  const getSelectedEntity = () => {
    if (!sceneReady || !isPreview || !sceneEl) return null;

    const selectedId = store.get('selectedElementId');
    if (selectedId === null || selectedId === undefined || selectedId === '') return null;

    const key = String(selectedId);
    const elements = store.get('editorElements') || [];
    if (!elements.some(el => String(el.id) === key)) return null;

    const root = sceneWrapper.querySelector('#target-root');
    if (!root) return null;

    return Array.from(root.children).find(child => child.id === key) || null;
  };

  // ---------------------------------------------------------------------------
  // Cámara en Modo Preview: centrar objeto, zoom automático y pinch-to-zoom
  // ---------------------------------------------------------------------------
  const getPreviewCameraEl = () => (
    sceneEl && sceneEl.querySelector('a-camera')
  );

  // ---------------------------------------------------------------------------
  // Bloqueo de Cámara Inteligente
  // - Al tocar/seleccionar un elemento o iniciar un arrastre del gizmo se
  //   deshabilitan look-controls y wasd-controls: el fondo queda estático.
  // - Al soltar el gizmo o tocar una zona vacía se restauran exactamente los
  //   valores previos de ambos controles.
  // ---------------------------------------------------------------------------
  const CAMERA_CONTROL_ATTRIBUTES = ['look-controls', 'wasd-controls'];

  const snapshotCameraControls = (cameraEl) => {
    const snapshot = {};
    CAMERA_CONTROL_ATTRIBUTES.forEach((attr) => {
      const current = cameraEl.getAttribute(attr);
      snapshot[attr] = current && typeof current === 'object' ? { ...current } : current;
    });
    return snapshot;
  };

  const applyDisabledCameraControls = (cameraEl) => {
    if (!cameraEl) return;
    cameraEl.setAttribute('look-controls', {
      enabled: false,
      mouseEnabled: false,
      touchEnabled: false
    });
    cameraEl.setAttribute('wasd-controls', { enabled: false });
  };

  const isCameraControlsLocked = () => Boolean(
    manualCameraLocked || lockedCameraControls
  );

  /**
   * Aplica el estado efectivo de los controles de cámara: solo se mueven en
   * Modo Preview y cuando no hay ni bloqueo manual (🔒) ni temporal activo.
   */
  const applyPreviewCameraControls = () => {
    if (!sceneEl) return;
    const cameraEl = getPreviewCameraEl();
    if (!cameraEl) return;

    if (!isPreview || isCameraControlsLocked()) {
      applyDisabledCameraControls(cameraEl);
      return;
    }

    cameraEl.setAttribute('look-controls', {
      enabled: true,
      mouseEnabled: true,
      touchEnabled: true
    });
    cameraEl.setAttribute('wasd-controls', { enabled: true });
  };

  function renderCameraLockButton() {
    if (!fabCameraLockBtn) return;
    const temporaryLocked = !manualCameraLocked && Boolean(lockedCameraControls);
    fabCameraLockBtn.classList.toggle('is-active', manualCameraLocked);
    fabCameraLockBtn.classList.toggle('is-temporary', temporaryLocked);
    fabCameraLockBtn.setAttribute('aria-pressed', manualCameraLocked ? 'true' : 'false');

    let label = 'Bloquear cámara';
    let title = 'Bloquear cámara (fija la vista 3D)';
    if (manualCameraLocked) {
      label = 'Desbloquear cámara';
      title = 'Desbloquear cámara (permitir mover la vista en Modo Preview)';
    } else if (temporaryLocked) {
      title = 'Cámara fija mientras hay una selección o se arrastra el gizmo';
    }
    fabCameraLockBtn.setAttribute('aria-label', label);
    fabCameraLockBtn.title = title;
  }

  function syncCameraLockFlags() {
    if (!sceneEl) return;
    const cameraBlocked = Boolean(isPreview && isCameraControlsLocked());
    sceneEl.__ctiCameraLocked = cameraBlocked;
    sceneEl.__ctiCameraLockReason = cameraBlocked
      ? ((lockedCameraControls && lockedCameraControls.reason)
        || (manualCameraLocked ? 'manual' : null))
      : null;
  }

  function toggleManualCameraLock() {
    manualCameraLocked = !manualCameraLocked;
    syncCameraLockFlags();
    renderCameraLockButton();
    applyPreviewCameraControls();
    refreshSceneViewport();
  }

  const lockCameraControls = (reason = 'selection') => {
    if (!sceneEl || !isPreview) return;
    const cameraEl = getPreviewCameraEl();
    if (!cameraEl) return;

    if (!lockedCameraControls) {
      lockedCameraControls = {
        cameraEl,
        reason,
        snapshot: snapshotCameraControls(cameraEl)
      };
    } else {
      lockedCameraControls.reason = reason;
    }

    sceneEl.__ctiCameraLocked = true;
    sceneEl.__ctiCameraLockReason = reason;
    applyDisabledCameraControls(cameraEl);
    renderCameraLockButton();
  };

  const unlockCameraControls = () => {
    const hadLock = Boolean(lockedCameraControls);
    lockedCameraControls = null;
    syncCameraLockFlags();
    renderCameraLockButton();
    if (!hadLock) return;
    // Si el bloqueo manual (🔒) sigue activo, la cámara permanece fija:
    // applyPreviewCameraControls decide según Preview y bloqueos activos.
    applyPreviewCameraControls();
  };

  const getPreviewCameraFov = () => {
    const cameraEl = getPreviewCameraEl();
    if (!cameraEl) return PREVIEW_CAMERA_FOV;
    const camComp = cameraEl.components && cameraEl.components.camera;
    const raw = camComp && camComp.camera && camComp.camera.fov;
    const fov = Number(raw);
    return Number.isFinite(fov) && fov > 0 ? fov : PREVIEW_CAMERA_FOV;
  };

  const clampPreviewCameraFov = (value) => {
    const fov = Number(value);
    if (!Number.isFinite(fov)) return PREVIEW_CAMERA_FOV;
    return Math.min(PREVIEW_CAMERA_FOV_MAX, Math.max(PREVIEW_CAMERA_FOV_MIN, fov));
  };

  const applyPreviewCameraFov = (fov) => {
    if (!isPreview || !sceneEl) return;
    const cameraEl = getPreviewCameraEl();
    if (!cameraEl) return;

    const next = clampPreviewCameraFov(fov);
    const cameraComp = cameraEl.components && cameraEl.components.camera;
    if (cameraComp && cameraComp.camera) {
      cameraComp.camera.fov = next;
      cameraComp.camera.updateProjectionMatrix();
    }
    try {
      cameraEl.setAttribute('camera', 'fov', next);
    } catch (error) { /* noop */ }
  };

  /**
   * Centra la cámara en el objeto seleccionado y calcula la distancia de
   * encuadre según su bounding sphere, el FOV y el aspect ratio del canvas.
   * También sincroniza look-controls para que el siguiente frame no recupere
   * la orientación anterior.
   */
  const centerCameraOnSelection = () => {
    if (!sceneReady || !isPreview || !sceneEl) return false;

    const THREE = window.THREE;
    const entity = getSelectedEntity();
    const cameraEl = getPreviewCameraEl();
    const camComp = cameraEl && cameraEl.components && cameraEl.components.camera;
    const camera = sceneEl.camera || (camComp && camComp.camera);

    if (!THREE || !entity || !entity.object3D || !cameraEl || !camera) return false;

    try {
      sceneEl.object3D.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(entity.object3D);
      const center = new THREE.Vector3();
      let radius = 0.5;

      if (!box.isEmpty()) {
        const sphere = new THREE.Sphere();
        box.getBoundingSphere(sphere);
        if (Number.isFinite(sphere.radius) && sphere.radius > 0) {
          center.copy(sphere.center);
          radius = sphere.radius;
        } else {
          box.getCenter(center);
          const size = box.getSize(new THREE.Vector3());
          radius = Math.max(size.x, size.y, size.z) * 0.5;
        }
      } else {
        entity.object3D.getWorldPosition(center);
      }

      if (!Number.isFinite(radius) || radius <= 0) radius = 0.5;
      radius = Math.min(12, Math.max(0.15, radius));

      // Zoom automático: FOV estándar y distancia justa para encuadrar el objeto.
      applyPreviewCameraFov(PREVIEW_CAMERA_FOV);
      const verticalFov = THREE.MathUtils.degToRad(PREVIEW_CAMERA_FOV);
      const canvas = sceneEl.canvas;
      const aspect = (
        camera.aspect
        || (canvas && canvas.clientHeight ? canvas.clientWidth / canvas.clientHeight : 1)
        || 1
      );
      const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * Math.max(aspect, 0.1));
      const limitingFov = Math.max(0.1, Math.min(verticalFov, horizontalFov));
      const distance = Math.max(
        0.55,
        (radius / Math.max(0.05, Math.sin(limitingFov / 2))) * 1.15
      );

      const cameraWorld = new THREE.Vector3();
      cameraEl.object3D.getWorldPosition(cameraWorld);

      // Conserva la dirección de vista actual respecto al objeto (si es válida).
      const viewDirection = cameraWorld.clone().sub(center);
      if (!Number.isFinite(viewDirection.lengthSq()) || viewDirection.lengthSq() < 1e-6) {
        viewDirection.set(0, 0, 1);
      }
      viewDirection.normalize();

      const targetWorld = center.clone().addScaledVector(viewDirection, distance);
      const parent = cameraEl.object3D.parent;
      const targetLocal = parent
        ? parent.worldToLocal(targetWorld.clone())
        : targetWorld.clone();

      const rotationMatrix = new THREE.Matrix4().lookAt(
        targetWorld,
        center,
        new THREE.Vector3(0, 1, 0)
      );
      const quaternion = new THREE.Quaternion().setFromRotationMatrix(rotationMatrix);
      const euler = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ');

      cameraEl.setAttribute(
        'position',
        `${targetLocal.x} ${targetLocal.y} ${targetLocal.z}`
      );
      cameraEl.object3D.position.copy(targetLocal);

      const radToDeg = THREE.MathUtils.radToDeg;
      const rotationDeg = {
        x: radToDeg(euler.x),
        y: radToDeg(euler.y),
        z: radToDeg(euler.z || 0)
      };
      cameraEl.setAttribute('rotation', `${rotationDeg.x} ${rotationDeg.y} ${rotationDeg.z}`);
      cameraEl.object3D.rotation.set(euler.x, euler.y, euler.z || 0, 'YXZ');

      const lookComp = cameraEl.components && cameraEl.components['look-controls'];
      if (lookComp) {
        if (lookComp.pitchObject) {
          lookComp.pitchObject.rotation.x = euler.x;
        }
        if (lookComp.yawObject) {
          lookComp.yawObject.rotation.y = euler.y;
        }
        if (lookComp.magicWindowDeltaEuler) {
          lookComp.magicWindowDeltaEuler.set(0, 0, 0);
        }
        lookComp.touchStarted = false;
        if (typeof lookComp.updateOrientation === 'function') {
          lookComp.updateOrientation();
        }
      }

      sceneEl.object3D.updateMatrixWorld(true);
      return true;
    } catch (error) {
      console.warn('[CTI-AR] No se pudo centrar la cámara en el objeto:', error);
      return false;
    }
  };

  // ---------------------------------------------------------------------------
  // Pinch-to-zoom / gestos táctiles: solo cámara de escena, nunca navegador
  // ---------------------------------------------------------------------------
  const getTouchDistance = (touches) => {
    if (!touches || touches.length < 2) return 0;
    return Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY
    );
  };

  const beginPinch = (touches) => {
    if (!isPreview || !sceneReady) {
      pinchState = null;
      return;
    }
    const distance = getTouchDistance(touches);
    if (!(distance > 0)) {
      pinchState = null;
      return;
    }
    pinchState = {
      distance,
      fov: getPreviewCameraFov()
    };
  };

  const updatePinch = (touches) => {
    if (!pinchState || !isPreview || !sceneReady) return;
    const distance = getTouchDistance(touches);
    if (!(distance > 0)) return;

    // Separar los dedos (distance mayor) acerca la cámara: reduce el FOV.
    const nextFov = pinchState.fov * (pinchState.distance / distance);
    applyPreviewCameraFov(nextFov);
  };

  let unbindEditorGestures = null;

  const bindEditorGestures = () => {
    if (unbindEditorGestures) unbindEditorGestures();

    const onTouchStart = (event) => {
      if (!event.touches || event.touches.length < 2) return;
      if (event.cancelable) event.preventDefault();
      beginPinch(event.touches);
    };

    const onTouchMove = (event) => {
      if (!event.touches || event.touches.length < 2) {
        pinchState = null;
        return;
      }
      if (event.cancelable) event.preventDefault();
      updatePinch(event.touches);
    };

    const onTouchEnd = (event) => {
      const wasPinching = Boolean(pinchState)
        || Boolean(event.touches && event.touches.length >= 2);
      if (wasPinching && event.cancelable) event.preventDefault();
      if (!event.touches || event.touches.length < 2) {
        pinchState = null;
      }
    };

    const onWheel = (event) => {
      if (!event.ctrlKey) return;
      if (event.cancelable) event.preventDefault();
      if (!isPreview || !sceneReady) return;
      const nextFov = getPreviewCameraFov() + event.deltaY * 0.05;
      applyPreviewCameraFov(nextFov);
    };

    const preventSafariGesture = (event) => {
      if (event.cancelable) event.preventDefault();
    };

    mainContainer.addEventListener('touchstart', onTouchStart, { passive: false });
    mainContainer.addEventListener('touchmove', onTouchMove, { passive: false });
    mainContainer.addEventListener('touchend', onTouchEnd, { passive: false });
    mainContainer.addEventListener('touchcancel', onTouchEnd, { passive: false });
    mainContainer.addEventListener('wheel', onWheel, { passive: false });
    mainContainer.addEventListener('gesturestart', preventSafariGesture, { passive: false });
    mainContainer.addEventListener('gesturechange', preventSafariGesture, { passive: false });
    mainContainer.addEventListener('gestureend', preventSafariGesture, { passive: false });

    unbindEditorGestures = () => {
      mainContainer.removeEventListener('touchstart', onTouchStart);
      mainContainer.removeEventListener('touchmove', onTouchMove);
      mainContainer.removeEventListener('touchend', onTouchEnd);
      mainContainer.removeEventListener('touchcancel', onTouchEnd);
      mainContainer.removeEventListener('wheel', onWheel);
      mainContainer.removeEventListener('gesturestart', preventSafariGesture);
      mainContainer.removeEventListener('gesturechange', preventSafariGesture);
      mainContainer.removeEventListener('gestureend', preventSafariGesture);
      unbindEditorGestures = null;
    };
  };

  bindEditorGestures();

  /**
   * Retira por completo el componente transform-controls de una entidad.
   * A-Frame difiere `removeComponent()` cuando el componente aún no está
   * inicializado: en ese caso dejaría un componente "zombi" en
   * `entity.components` que impediría volver a adjuntar el gizmo más tarde.
   */
  const removeTransformControlsComponent = (entity) => {
    if (!entity) return;

    const component = entity.components && entity.components['transform-controls'];

    if (!component) {
      if (entity.hasAttribute && entity.hasAttribute('transform-controls')) {
        try {
          window.HTMLElement.prototype.removeAttribute.call(entity, 'transform-controls');
        } catch (error) { /* noop */ }
      }
      return;
    }

    if (component.initialized) {
      entity.removeAttribute('transform-controls');
      return;
    }

    try { component.remove(); } catch (error) { /* noop */ }
    try { delete entity.components['transform-controls']; } catch (error) { /* noop */ }
    try {
      window.HTMLElement.prototype.removeAttribute.call(entity, 'transform-controls');
    } catch (error) { /* noop */ }
  };

  /**
   * Quita transform-controls de la entidad activa y limpia su listener.
   * El componente, al removerse, hace detach + dispose del gizmo.
   */
  const detachGizmo = () => {
    const entity = activeGizmoEntity;
    const handler = activeGizmoHandler;
    activeGizmoEntity = null;
    activeGizmoHandler = null;
    clearVideoMeshRetry();

    if (sceneEl) sceneEl.__ctiGizmoDragging = false;
    if (!entity) return;
    entity.__ctiGizmoWaitBound = false;
    entity.__ctiGizmoMeshRetries = 0;

    if (handler) {
      try { entity.removeEventListener('object3DUpdated', handler); } catch (error) { /* noop */ }
    }

    try {
      removeTransformControlsComponent(entity);
    } catch (error) {
      console.warn('[CTI-AR] No se pudo retirar el gizmo:', error);
    }
  };

  const createGizmoUpdateHandler = (entityId) => (event) => {
    if (disposed) return;
    if (String(store.get('selectedElementId')) !== entityId) return;

    const detail = (event && event.detail) || {};
    const updates = {};
    if (detail.position) updates.position = detail.position;
    if (detail.rotation) updates.rotation = detail.rotation;
    if (detail.scale) updates.scale = detail.scale;
    if (!Object.keys(updates).length) return;

    editorActions.updateElement(entityId, updates);
  };

  /**
   * Mantiene el componente transform-controls en la entidad seleccionada:
   *  - Solo se adjunta en Modo Preview y con un elemento seleccionado.
   *  - Al deseleccionar, cambiar de elemento, salir de Preview o eliminar
   *    el elemento se retira el componente (libera geometrías/materiales).
   */
  const syncGizmo = () => {
    if (disposed) return;

    const entity = getSelectedEntity();
    if (!entity) {
      detachGizmo();
      renderGizmoPanel();
      return;
    }

    if (activeGizmoEntity && activeGizmoEntity !== entity) {
      detachGizmo();
    }

    // En videos, el gizmo se adjunta SIEMPRE a la malla del plano de video
    // (a-video.getObject3D('mesh')), nunca al object3D padre. Si la malla aún
    // no existe, se espera a que A-Frame la cree (eventos + reintento corto)
    // y no se muestra el gizmo hasta entonces.
    const selectedEl = (store.get('editorElements') || []).find(
      el => String(el.id) === String(entity.id)
    );
    const isVideoElement = Boolean(selectedEl && selectedEl.type === 'video');
    let videoMesh = null;
    if (isVideoElement) {
      videoMesh = resolveVideoGizmoMesh(entity);
      entity.__ctiGizmoTargetObject = videoMesh || null;

      if (!videoMesh) {
        // Retirar cualquier gizmo previo (p. ej. adjuntado a la raíz antes de
        // que existiera la malla) para no dejar handles sobre el padre.
        if (activeGizmoEntity === entity) {
          detachGizmo();
        } else {
          clearVideoMeshRetry();
        }

        if (!entity.__ctiGizmoWaitBound) {
          entity.__ctiGizmoWaitBound = true;
          const videoEntity = entity.querySelector('a-video') || entity.querySelector('.cti-visual') || entity;
          const onVideoMeshReady = () => {
            entity.__ctiGizmoWaitBound = false;
            if (disposed) return;
            if (String(store.get('selectedElementId')) !== String(entity.id)) return;
            syncGizmo();
          };
          videoEntity.addEventListener('object3dset', onVideoMeshReady, { once: true });
          videoEntity.addEventListener('loaded', onVideoMeshReady, { once: true });
        }

        // Respaldo por si los eventos ya se emitieron antes de seleccionar.
        entity.__ctiGizmoMeshRetries = (entity.__ctiGizmoMeshRetries || 0) + 1;
        if (entity.__ctiGizmoMeshRetries <= 120) {
          clearVideoMeshRetry();
          videoMeshRetryTimer = window.setTimeout(() => {
            videoMeshRetryTimer = 0;
            if (disposed) return;
            if (String(store.get('selectedElementId')) !== String(entity.id)) return;
            if (!entity.isConnected) return;
            syncGizmo();
          }, 50);
        }
        renderGizmoPanel();
        return;
      }

      clearVideoMeshRetry();
      entity.__ctiGizmoWaitBound = false;
      entity.__ctiGizmoMeshRetries = 0;
    } else {
      clearVideoMeshRetry();
      entity.__ctiGizmoWaitBound = false;
      entity.__ctiGizmoMeshRetries = 0;
      entity.__ctiGizmoTargetObject = null;
    }

    const mode = getTransformMode();
    const gizmoSize = getGizmoSize();
    const component = entity.components && entity.components['transform-controls'];
    const componentReady = Boolean(component && component.initialized && component.controls);

    if (!componentReady) {
      // Sin componente, aún sin inicializar o con controles nulos: limpiar
      // cualquier resto (incluidos componentes zombis) y volver a adjuntarlo.
      if (component) removeTransformControlsComponent(entity);

      if (activeGizmoEntity === entity && activeGizmoHandler) {
        entity.removeEventListener('object3DUpdated', activeGizmoHandler);
        activeGizmoHandler = null;
      }

      const handler = createGizmoUpdateHandler(String(entity.id));
      entity.addEventListener('object3DUpdated', handler);
      activeGizmoEntity = entity;
      activeGizmoHandler = handler;

      if (!ensureTransformControlsComponent()) {
        detachGizmo();
        renderGizmoPanel();
        return;
      }

      entity.setAttribute('transform-controls', `mode: ${mode}; space: world; size: ${gizmoSize}`);
      renderGizmoPanel();
      return;
    }

    if (component.data && component.data.mode !== mode) {
      entity.setAttribute('transform-controls', 'mode', mode);
    }
    if (component.data && Math.abs(Number(component.data.size) - gizmoSize) > 1e-6) {
      entity.setAttribute('transform-controls', 'size', gizmoSize);
    }

    // La malla del video puede cambiar (recarga del asset): reenganchar el
    // gizmo a la malla actual sin recrear el componente.
    if (isVideoElement
      && typeof component.reattachTarget === 'function'
      && component.targetObject !== videoMesh) {
      component.reattachTarget();
    }

    renderGizmoPanel();
  };

  const boot = async () => {
    const projectId = getProjectIdFromUrl();

    // A-Frame y MindAR se cargan de forma diferida (el Router ya los pidió
    // antes de importar este módulo; aquí la promesa compartida es no-op).
    try {
      await ensureArLibraries();
    } catch (error) {
      if (disposed) return;
      console.error('No se pudieron cargar las librerías AR:', error);
      sceneWrapper.appendChild(createElement('div', {
        classNames: ['loading', 'loading--error'],
        content: 'No se pudieron cargar los motores AR (A-Frame/MindAR). Revisa tu conexión y recarga la página.'
      }));
      return;
    }
    if (disposed) return;

    // Cargar el proyecto indicado en la URL; si no hay ID, empezar con una escena vacía
    if (projectId) {
      store.set('currentProjectId', projectId);
      // Evitar mostrar los elementos del proyecto anterior mientras llega la respuesta
      store.set('editorElements', []);
      store.set('selectedElementId', null);
      store.set('brandName', '');
      store.set('brandLogoUrl', '');

      try {
        const project = await getProject(projectId);
        if (disposed) return;

        currentProject = project;
        currentTargetSrc = project.target_src || DEFAULT_TARGET_SRC;
        store.set('brandName', typeof project.brand_name === 'string' ? project.brand_name : '');
        store.set('brandLogoUrl', typeof project.brand_logo_url === 'string' ? project.brand_logo_url : '');

        const elements = Array.isArray(project.scene_data) ? project.scene_data : [];
        // Normalizar IDs a string: evita que un ID numérico antiguo no coincida
        // al seleccionar/editar/eliminar elementos.
        const normalizedElements = elements.map(el => ({ ...el, id: String(el.id) }));
        store.set('editorElements', normalizedElements);
        store.set('selectedElementId', null);
        console.log(`Proyecto cargado desde Supabase: ${project.name || project.id}`);
      } catch (error) {
        if (disposed) return;
        console.error('No se pudo cargar el proyecto desde Supabase:', error);
        alert('No se pudo cargar el proyecto. Revisa la consola y tu configuración de Supabase.');
      }
    } else {
      store.set('currentProjectId', null);
      store.set('editorElements', []);
      store.set('selectedElementId', null);
      store.set('brandName', '');
      store.set('brandLogoUrl', '');
    }

    if (disposed) return;
    initScene(currentTargetSrc);
    targetBtn.disabled = false;
  };

  // ---------------------------------------------------------------------------
  // Suscripciones y limpieza de la vista
  // ---------------------------------------------------------------------------
  const unsubscribes = [];

  unsubscribes.push(store.subscribe('editorElements', () => {
    syncScene();
    syncGizmo();
  }));

  unsubscribes.push(store.subscribe('selectedElementId', (value) => {
    const hasSelection = value !== null && value !== undefined && value !== '';
    if (addMenuOpen) setAddMenuOpen(false);
    if (hasSelection) {
      if (isPreview) lockCameraControls('selection');
    } else {
      unlockCameraControls();
    }
    syncGizmo();
  }));

  unsubscribes.push(store.subscribe('transformMode', () => {
    syncGizmo();
  }));

  unsubscribes.push(store.subscribe('isPreviewMode', (value) => {
    const active = Boolean(value);
    renderPreviewButton(active);
    applyPreviewMode();
    syncScene();
    syncGizmo();
  }));

  unsubscribes.push(store.subscribe('showTargetReference', () => {
    applyTargetReferenceVisibility();
  }));

  unsubscribes.push(store.subscribe('targetReferenceOpacity', () => {
    applyTargetReferenceOpacity();
  }));

  // ---------------------------------------------------------------------------
  // Modo "Solo Lista" en móvil: oculta la vista previa 3D cuando el teclado
  // virtual está abierto o el usuario está editando propiedades del Inspector.
  // ---------------------------------------------------------------------------
  const returnToSceneBtn = Button({
    variant: 'outline',
    size: 'sm',
    label: 'Volver a la vista 3D',
    className: 'inspector-mobile-return',
    onClick: () => exitListOnlyMode()
  });
  returnToSceneBtn.setAttribute('type', 'button');
  returnToSceneBtn.setAttribute('aria-label', 'Volver a la vista previa 3D del Editor');
  inspectorPanel.insertBefore(returnToSceneBtn, inspectorPanel.firstChild);

  let ignoreKeyboardCheckUntil = 0;

  const isEditablePropertyTarget = (target) => {
    if (!(target instanceof Element)) return false;
    if (!target.closest('.inspector-panel')) return false;
    if (!target.matches('input, select, textarea')) return false;
    return !target.matches(
      'input[type="checkbox"], input[type="radio"], input[type="button"], input[type="file"]'
    );
  };

  const isVirtualKeyboardOpen = () => {
    if (!mobileQuery.matches) return false;
    if (Date.now() < ignoreKeyboardCheckUntil) return false;
    const viewport = window.visualViewport;
    if (!viewport) return false;

    const layoutHeight = Math.max(
      window.innerHeight || 0,
      document.documentElement.clientHeight || 0
    );
    if (!(layoutHeight > 0) || !(viewport.height > 0)) return false;

    const heightDifference = layoutHeight - viewport.height;
    if (heightDifference > KEYBOARD_OPEN_THRESHOLD_PX) return true;

    // Algunos navegadores redimensionan el layout viewport junto al teclado.
    return isEditablePropertyTarget(document.activeElement)
      && (viewport.height / layoutHeight) < 0.72;
  };

  function updateListFabState() {
    if (!fabListBtn) return;
    fabListBtn.classList.toggle('is-active', listOnlyMode);
    fabListBtn.setAttribute('aria-pressed', listOnlyMode ? 'true' : 'false');
    fabListBtn.title = listOnlyMode
      ? 'Volver a la vista 3D del Editor'
      : 'Mostrar Lista y Propiedades';
    fabListBtn.setAttribute('aria-label', listOnlyMode
      ? 'Volver a la vista 3D del Editor'
      : 'Lista de elementos y propiedades');
  }

  function refreshListOnlyMode() {
    editingProperty = isEditablePropertyTarget(document.activeElement);
    keyboardIsOpen = isVirtualKeyboardOpen();
    const shouldUseListOnly = Boolean(
      mobileQuery.matches && (manualListMode || editingProperty || keyboardIsOpen)
    );
    const wasListOnly = listOnlyMode;

    listOnlyMode = shouldUseListOnly;
    mainContainer.classList.toggle('is-list-only', listOnlyMode);
    mainContainer.dataset.editorMode = listOnlyMode ? 'list-only' : 'scene';

    if (listOnlyMode) {
      pinchState = null;
    }

    updateListFabState();

    // Al salir de Solo Lista el canvas vuelve a ser visible: recalcular tamaño
    // y forzar un render para que A-Frame no quede congelado.
    if (wasListOnly && !listOnlyMode) {
      refreshSceneViewport();
    }
  }

  function exitListOnlyMode() {
    const active = document.activeElement;
    if (active && typeof active.blur === 'function') active.blur();
    ignoreKeyboardCheckUntil = Date.now() + 350;
    editingProperty = false;
    keyboardIsOpen = false;
    manualListMode = false;
    listOnlyMode = false;
    mainContainer.classList.remove('is-list-only');
    mainContainer.dataset.editorMode = 'scene';
    updateListFabState();
    refreshSceneViewport();
  }

  function toggleListPanel() {
    if (!mobileQuery.matches) {
      // Escritorio: el FAB no se muestra, pero si se invoca enfoca el inspector.
      if (inspectorPanel) {
        try { inspectorPanel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (error) { /* noop */ }
        const target = inspectorPanel.querySelector(
          '.inspector-list .inspector-item, .inspector-item, input, select, button'
        );
        if (target && typeof target.focus === 'function') {
          try { target.focus({ preventScroll: true }); } catch (error) { /* noop */ }
        }
      }
      refreshSceneViewport();
      return;
    }

    if (addMenuOpen) setAddMenuOpen(false);

    if (listOnlyMode) {
      manualListMode = false;
      exitListOnlyMode();
      return;
    }

    manualListMode = true;
    refreshListOnlyMode();
    if (inspectorPanel) {
      try { inspectorPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (error) { /* noop */ }
    }
    refreshSceneViewport();
  }

  // Panel de propiedades colapsable (⚙️ Propiedades): en móvil se oculta por
  // defecto y, al abrirse, se muestra bajo el canvas; al cerrarse el canvas se
  // expande para maximizar el área 3D. En escritorio el panel siempre está.
  function renderPropertiesToggle() {
    const collapsed = Boolean(mobileQuery.matches && !propertiesOpen);
    mainContainer.classList.toggle('is-properties-collapsed', collapsed);
    mainContainer.dataset.properties = collapsed ? 'collapsed' : 'open';
    if (!fabPropertiesBtn) return;

    fabPropertiesBtn.classList.toggle('is-active', propertiesOpen);
    fabPropertiesBtn.setAttribute('aria-expanded', propertiesOpen ? 'true' : 'false');
    const label = propertiesOpen
      ? 'Ocultar panel de propiedades'
      : 'Mostrar panel de propiedades';
    fabPropertiesBtn.setAttribute('aria-label', label);
    fabPropertiesBtn.title = label;
  }

  function togglePropertiesPanel() {
    if (addMenuOpen) setAddMenuOpen(false);

    if (!mobileQuery.matches) {
      // Escritorio: el panel ya está visible; lo llevamos a la vista.
      if (inspectorPanel) {
        try { inspectorPanel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (error) { /* noop */ }
      }
      refreshSceneViewport();
      return;
    }

    if (listOnlyMode) {
      // Salir de Solo Lista mostrando canvas + panel de propiedades.
      manualListMode = false;
      exitListOnlyMode();
      propertiesOpen = true;
    } else {
      propertiesOpen = !propertiesOpen;
    }
    propertiesUserToggled = true;
    renderPropertiesToggle();

    if (propertiesOpen && inspectorPanel) {
      try { inspectorPanel.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (error) { /* noop */ }
    }
    // Mostrar/ocultar el panel cambia el alto del canvas: recalcular y pintar.
    refreshSceneViewport();
  }

  const onDocumentKeyDown = (event) => {
    if (event.key !== 'Escape' && event.key !== 'Esc') return;
    if (addMenuOpen) {
      event.preventDefault();
      setAddMenuOpen(false);
      return;
    }
    if (listOnlyMode && manualListMode) {
      event.preventDefault();
      exitListOnlyMode();
    }
  };
  document.addEventListener('keydown', onDocumentKeyDown);

  const onInspectorFocusIn = () => refreshListOnlyMode();
  const onInspectorFocusOut = () => {
    window.setTimeout(() => {
      if (!disposed) refreshListOnlyMode();
    }, 0);
  };
  const onViewportChange = () => {
    if (disposed) return;
    applyEditorPixelRatioCap();
    refreshListOnlyMode();
  };
  const onMobileQueryChange = () => {
    if (disposed) return;
    if (!propertiesUserToggled) propertiesOpen = !mobileQuery.matches;
    renderPropertiesToggle();
    refreshListOnlyMode();
    syncGizmo();
    refreshSceneViewport();
  };

  inspectorPanel.addEventListener('focusin', onInspectorFocusIn);
  inspectorPanel.addEventListener('focusout', onInspectorFocusOut);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onViewportChange);
    window.visualViewport.addEventListener('scroll', onViewportChange);
  }
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', onMobileQueryChange);
  } else if (typeof mobileQuery.addListener === 'function') {
    mobileQuery.addListener(onMobileQueryChange);
  }

  refreshListOnlyMode();
  renderPropertiesToggle();
  renderCameraLockButton();
  renderGizmoPanel();

  /**
   * Libera cámara, stream de video, render y contenedor al salir del editor.
   * Idempotente: Router/App pueden llamarla y además se escucha hashchange
   * y pagehide como red de seguridad.
   */
  const releaseEditor = () => {
    if (disposed) return;
    disposed = true;

    if (viewportRefreshRaf) {
      window.cancelAnimationFrame(viewportRefreshRaf);
      viewportRefreshRaf = 0;
    }
    if (viewportRefreshTimer) {
      window.clearTimeout(viewportRefreshTimer);
      viewportRefreshTimer = 0;
    }
    if (saveToastTimer) {
      window.clearTimeout(saveToastTimer);
      saveToastTimer = 0;
    }
    if (saveToast) saveToast.hidden = true;
    savingProject = false;
    document.removeEventListener('keydown', onDocumentKeyDown);
    addMenuOpen = false;
    manualListMode = false;
    manualCameraLocked = false;
    propertiesUserToggled = false;
    lockedCameraControls = null;

    window.removeEventListener('hashchange', releaseEditor);
    window.removeEventListener('pagehide', releaseEditor);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('orientationchange', onViewportChange);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', onViewportChange);
      window.visualViewport.removeEventListener('scroll', onViewportChange);
    }
    if (typeof mobileQuery.removeEventListener === 'function') {
      mobileQuery.removeEventListener('change', onMobileQueryChange);
    } else if (typeof mobileQuery.removeListener === 'function') {
      mobileQuery.removeListener(onMobileQueryChange);
    }
    if (inspectorPanel) {
      inspectorPanel.removeEventListener('focusin', onInspectorFocusIn);
      inspectorPanel.removeEventListener('focusout', onInspectorFocusOut);
    }
    if (unbindEditorGestures) unbindEditorGestures();

    unsubscribes.forEach((unsubscribe) => {
      try { unsubscribe(); } catch (error) { /* noop */ }
    });

    // Cerrar el modal de Target si quedó abierto
    document.querySelectorAll('body > .modal-overlay').forEach((el) => el.remove());

    if (sceneEl) sceneEl.__ctiPreviewMode = false;
    unbindSceneSelectionHandlers();
    detachGizmo();
    clearTargetReference();

    const sceneToTearDown = sceneEl;
    sceneEl = null;
    sceneReady = false;
    teardownARScene(sceneToTearDown, sceneWrapper, { removeContainer: true });
    sceneWrapper.classList.remove('is-preview');
  };

  onViewCleanup(releaseEditor);
  window.addEventListener('hashchange', releaseEditor, { once: true });
  window.addEventListener('pagehide', releaseEditor, { once: true });

  boot();

  const view = View({
    title: 'Editor Visual AR',
    description: 'Soporta Cubos, Texto, Imágenes, Videos, Lottie, Modelos 3D y animaciones',
    content: mainContainer
  });
  view.classList.add('view--editor');
  return view;
}
