import { createElement } from '@utils/dom';
import { getProject } from '@core/database';
import { onViewCleanup } from '@core/lifecycle';
import { getProjectIdFromUrl } from '@modules/editor/store/editorStore';
import { applyMediaTextureTransform } from '@utils/arTexture';
import { buildMindarImageAttribute, limitMobileCameraResolution, isMobileDevice } from '@utils/mindarConfig';
import { teardownARScene, guardMindarResize } from '@utils/arTeardown';
import {
  createAnimationRig,
  ensureAnimationComponents,
  applyNativeAnimation,
  applyCssEffect,
  applyCssEffectNativeAnimation,
  hasNativeCssEffect,
  applyModelAnimation
} from '@utils/arAnimations';
import { trackProjectScan } from '@utils/scanAnalytics';
import { applyTextAppearance } from '@utils/arTexture';
import { ensureArLibraries } from '@utils/arLibraries';
import { getTargetReferenceUrl } from '@utils/mindarTargetCompiler';

// Iconos del botón de sonido de los videos del Player (SVG en línea).
const AUDIO_ICON_MUTED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';
const AUDIO_ICON_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';

// Target de ejemplo para proyectos que todavía no tienen uno propio
const DEFAULT_TARGET_SRC = 'https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.mind';

const TAG_BY_TYPE = {
  box: 'a-box',
  text: 'a-text',
  image: 'a-plane',
  video: 'a-video',
  lottie: 'a-entity',
  'model-3d': 'a-gltf-model'
};

// Densidad máxima de píxeles del canvas WebGL del Player. A-Frame usa
// window.devicePixelRatio (3 en la mayoría de móviles): en móvil de gama
// media se limita a 1.0 (la mitad de píxeles que 1.5) para aliviar la GPU;
// en escritorio se mantiene 2 para conservar nitidez.
const MOBILE_MAX_PIXEL_RATIO = 1.0;
const DESKTOP_MAX_PIXEL_RATIO = 2;

const getPlayerPixelRatio = () => {
  const dpr = Number(window.devicePixelRatio) || 1;
  const cap = isMobileDevice() ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO;
  return Math.min(dpr, cap);
};

// Imágenes con canal alfa (PNG/WebP) que reciben ajustes específicos de
// textura y material. Los videos nunca pasan por esta configuración.
const TRANSPARENT_IMAGE_PATTERN = /\.(png|webp)(?:[?#]|$)/i;
const isTransparentImageSource = (src) => TRANSPARENT_IMAGE_PATTERN.test(String(src || '').trim());

// Material de imágenes: transparencia con alphaTest y mezcla normal explícita
// (nunca AdditiveBlending ni MultiplyBlending).
const IMAGE_MATERIAL_ATTRIBUTE = 'transparent: true; alphaTest: 0.5; blending: NormalBlending';

/**
 * Ajusta el material y la textura ya creados por A-Frame para una imagen
 * PNG/WebP:
 *  - material.transparent + alphaTest 0.5 y NormalBlending,
 *  - textura sin mipmaps (evita halos/ondas borrosas en los bordes alfa),
 *  - filtro lineal y formato RGBA explícito.
 */
const configureTransparentImage = (entity, textureFromEvent) => {
  if (!entity) return;
  const THREE = window.THREE;
  if (!THREE) return;

  const materialComponent = entity.components && entity.components.material;
  const material = materialComponent && materialComponent.material;

  if (material) {
    material.transparent = true;
    material.alphaTest = 0.5;
    material.blending = THREE.NormalBlending;
    material.needsUpdate = true;
  }

  const texture = textureFromEvent || (material && material.map);
  if (!texture) return;

  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.format = THREE.RGBAFormat;
  texture.needsUpdate = true;
};

// Estabilización de tracking del Player:
//  - lerp/slerp de posición y rotación hacia la pose detectada por MindAR,
//  - umbral mínimo de movimiento (evita micro-ajustes que causan vibración),
//  - actualización de la pose cada 2 frames de tracking.
const POSE_LERP_FACTOR = 0.4;
const POSE_POSITION_THRESHOLD = 0.01;
const POSE_ROTATION_THRESHOLD_DEG = 0.5;
const POSE_UPDATE_FRAME_INTERVAL = 2;

// Resolución mínima recomendada para la imagen de referencia del target.
const MIN_TARGET_REFERENCE_SIDE = 800;

export function PlayerView() {
  const container = createElement('div', {
    classNames: ['player-view'],
    attributes: { id: 'player-view' }
  });

  const status = createElement('div', {
    classNames: ['player-status'],
    content: 'Cargando experiencia AR...'
  });
  container.appendChild(status);

  const showError = (message) => {
    status.textContent = message;
    status.classList.add('player-status--error');
  };

  let sceneEl = null;
  let disposed = false;
  let splashTimer = null;
  let restoreCameraConstraints = () => {};
  let removePixelRatioCap = () => {};
  let removeMobileFpsLimit = () => {};
  let removeFpsCounter = () => {};

  /**
   * Libera cámara, stream, render y contenedor al salir del Player.
   * La llama el Router/App (lifecycle) y también los listeners de hashchange
   * y pagehide como red de seguridad. Idempotente.
   */
  const releasePlayer = () => {
    if (disposed) return;
    disposed = true;

    window.removeEventListener('hashchange', releasePlayer);
    window.removeEventListener('pagehide', releasePlayer);

    if (splashTimer) {
      clearTimeout(splashTimer);
      splashTimer = null;
    }

    // Restaurar getUserMedia (el límite de resolución solo aplica al Player).
    restoreCameraConstraints();
    restoreCameraConstraints = () => {};

    // Quitar listeners de resize/orientación del límite de pixel ratio.
    removePixelRatioCap();
    removePixelRatioCap = () => {};

    // Detener el bucle limitado a 30 fps en móvil antes de destruir el renderer.
    removeMobileFpsLimit();
    removeMobileFpsLimit = () => {};

    // Quitar el contador de FPS de desarrollo si estaba activo.
    removeFpsCounter();
    removeFpsCounter = () => {};

    const sceneToTearDown = sceneEl;
    sceneEl = null;
    teardownARScene(sceneToTearDown, container, { removeContainer: true });
  };

  onViewCleanup(releasePlayer);
  window.addEventListener('hashchange', releasePlayer, { once: true });
  window.addEventListener('pagehide', releasePlayer, { once: true });

  const projectId = getProjectIdFromUrl();

  if (!projectId) {
    showError('No se indicó ningún proyecto. Abre un enlace tipo #/player/<id>.');
    return container;
  }

  // ---------------------------------------------------------------------------
  // Splash Screen de bienvenida: cubre el Player mientras la escena y sus
  // assets se cargan en segundo plano. El botón revela la experiencia AR con
  // una transición de opacidad antes de pasar a display: none.
  // ---------------------------------------------------------------------------
  const splash = createElement('div', {
    classNames: ['player-splash'],
    attributes: {
      id: 'player-splash',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Bienvenida a la experiencia de realidad aumentada'
    }
  });
  const splashContent = createElement('div', {
    classNames: ['player-splash__content']
  });
  const splashLogo = createElement('img', {
    classNames: ['player-splash__logo'],
    attributes: { alt: '' }
  });
  splashLogo.hidden = true;
  const splashBrand = createElement('h1', {
    classNames: ['player-splash__brand'],
    content: 'CTI AR Studio'
  });
  const splashButton = createElement('button', {
    classNames: ['player-splash__button'],
    attributes: { type: 'button' },
    content: 'Iniciar Experiencia'
  });
  splashContent.append(splashLogo, splashBrand, splashButton);
  splash.appendChild(splashContent);
  container.appendChild(splash);

  let splashDismissed = false;

  const dismissSplash = ({ immediate = false } = {}) => {
    if (splashDismissed) return;
    splashDismissed = true;

    splashButton.disabled = true;
    splashButton.blur();
    splash.setAttribute('aria-hidden', 'true');

    if (immediate) {
      splash.classList.add('is-hidden');
      return;
    }

    // opacity 1 -> 0 y, al terminar la transición CSS, display: none.
    splash.classList.add('is-leaving');
    splashTimer = window.setTimeout(() => {
      splashTimer = null;
      if (splash.isConnected) splash.classList.add('is-hidden');
    }, 650);
  };

  splashButton.addEventListener('click', () => dismissSplash());
  splashLogo.addEventListener('error', () => {
    splashLogo.hidden = true;
  });

  const applySplashBranding = (project) => {
    const brandName = project && typeof project.brand_name === 'string'
      ? project.brand_name.trim()
      : '';
    splashBrand.textContent = brandName || 'CTI AR Studio';

    const logoUrl = project && typeof project.brand_logo_url === 'string'
      ? project.brand_logo_url.trim()
      : '';
    if (logoUrl) {
      splashLogo.alt = brandName ? `Logo de ${brandName}` : 'Logo de marca';
      splashLogo.hidden = false;
      if (splashLogo.getAttribute('src') !== logoUrl) splashLogo.src = logoUrl;
    } else {
      splashLogo.hidden = true;
      splashLogo.removeAttribute('src');
      splashLogo.alt = '';
    }
  };

  // Calidad del Target: si la imagen de referencia asociada al .mind mide
  // menos de 800×800 px, avisar de que el tracking puede ser inestable.
  const validateTargetResolution = (targetSrc) => {
    const referenceUrl = getTargetReferenceUrl(targetSrc);
    if (!referenceUrl || typeof Image === 'undefined') return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (disposed) return;
      const width = img.naturalWidth || 0;
      const height = img.naturalHeight || 0;
      if (width > 0 && height > 0 && (width < MIN_TARGET_REFERENCE_SIDE || height < MIN_TARGET_REFERENCE_SIDE)) {
        console.warn(
          `[CTI-AR] Target de baja resolución puede causar inestabilidad ` +
          `(${width}×${height} px; se recomienda al menos ${MIN_TARGET_REFERENCE_SIDE}×${MIN_TARGET_REFERENCE_SIDE} px).`
        );
      }
    };
    // Si no existe imagen de referencia o falla su carga, no hay aviso.
    img.onerror = () => {};
    img.src = referenceUrl;
  };

  const buildScene = (sceneData, targetSrc = DEFAULT_TARGET_SRC) => {
    if (disposed) return;

    // En móvil se aplican optimizaciones específicas: sombras desactivadas en
    // todos los elementos y render limitado a 30 fps.
    const mobileDevice = isMobileDevice();
    // Valor exacto exigido para el atributo shadow de los elementos en móvil.
    const NO_SHADOW_ATTRIBUTE = 'receive: false; cast: false';

    // En móviles, pedir 640×480 a la cámara antes de que autoStart la encienda
    // (MindAR no expone constraints de resolución propios).
    // insertAdjacentHTML conserva el Splash y el estado que ya viven en el
    // contenedor; el innerHTML los eliminaría al montar la escena A-Frame.
    restoreCameraConstraints();
    restoreCameraConstraints = limitMobileCameraResolution();

    // Configuración del renderer: en móvil se desactiva el antialiasing
    // (MSAA), se ordenan objetos y se desactivan luces físicas para aliviar
    // la GPU. El límite de 30 fps se aplica envolviendo el bucle de render
    // (renderer.setAnimationLoop) más abajo, ya que A-Frame no expone maxFps.
    const rendererAttribute = mobileDevice
      ? 'antialias: false; alpha: true; colorManagement: true; sortObjects: true; physicallyCorrectLights: false; powerPreference: high-performance;'
      : 'antialias: false; alpha: true; colorManagement: true; powerPreference: high-performance;';

    container.insertAdjacentHTML('afterbegin', `
      <a-scene
        embedded
        mindar-image="${buildMindarImageAttribute({ targetSrc, autoStart: true })}"
        renderer="${rendererAttribute}"
        shadow="enabled: false; autoUpdate: false"
        vr-mode-ui="enabled: false"
        device-orientation-permission-ui="enabled: false">
        <a-assets></a-assets>
        <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>
        <a-entity id="player-target-root" mindar-image-target="targetIndex: 0"></a-entity>
      </a-scene>
    `);

    const scene = container.querySelector('a-scene');
    sceneEl = scene;

    // Móvil: desactivar sombras también en cualquier luz de la escena y
    // cualquier sombra residual del renderer.
    if (mobileDevice) {
      scene.setAttribute('shadow', 'enabled: false; autoUpdate: false');
      const disableLightShadows = () => {
        scene.querySelectorAll('[light]').forEach((light) => {
          if (light && typeof light.setAttribute === 'function') {
            light.setAttribute('light', { shadow: false });
          }
        });
      };
      disableLightShadows();
      scene.addEventListener('loaded', disableLightShadows, { once: true });
    }

    // Indicador de FPS solo en modo desarrollo.
    if (import.meta.env && import.meta.env.DEV) {
      const fpsEl = createElement('div', {
        classNames: ['player-fps'],
        attributes: { 'aria-hidden': 'true' }
      });
      Object.assign(fpsEl.style, {
        position: 'fixed',
        top: '8px',
        right: '8px',
        zIndex: '9999',
        padding: '4px 8px',
        font: '12px/1.2 monospace',
        color: '#0f0',
        background: 'rgba(0, 0, 0, 0.6)',
        borderRadius: '4px',
        pointerEvents: 'none'
      });
      container.appendChild(fpsEl);
      let fpsFrames = 0;
      let fpsLast = performance.now();
      let fpsRaf = 0;
      const updateFps = (now) => {
        if (disposed) return;
        fpsFrames += 1;
        const elapsed = now - fpsLast;
        if (elapsed >= 500) {
          fpsEl.textContent = `${Math.round((fpsFrames * 1000) / elapsed)} FPS`;
          fpsFrames = 0;
          fpsLast = now;
        }
        fpsRaf = requestAnimationFrame(updateFps);
      };
      fpsRaf = requestAnimationFrame(updateFps);
      removeFpsCounter = () => {
        if (fpsRaf) cancelAnimationFrame(fpsRaf);
        fpsRaf = 0;
        if (fpsEl.parentNode) fpsEl.parentNode.removeChild(fpsEl);
      };
    }

    // Límite de devicePixelRatio del canvas WebGL del Player (el vídeo de
    // cámara y el CSS no se ven afectados; solo la resolución interna del
    // renderer). Se aplica en cuanto existe el renderer y tras cada resize.
    const applyPixelRatioCap = () => {
      if (disposed || !sceneEl || !sceneEl.renderer) return;
      const renderer = sceneEl.renderer;
      const targetRatio = getPlayerPixelRatio();
      if (Math.abs(renderer.getPixelRatio() - targetRatio) > 0.001) {
        renderer.setPixelRatio(targetRatio);
      }
    };

    removePixelRatioCap();
    applyPixelRatioCap();
    scene.addEventListener('loaded', applyPixelRatioCap, { once: true });
    scene.addEventListener('renderstart', applyPixelRatioCap, { once: true });
    window.addEventListener('resize', applyPixelRatioCap);
    window.addEventListener('orientationchange', applyPixelRatioCap);
    removePixelRatioCap = () => {
      window.removeEventListener('resize', applyPixelRatioCap);
      window.removeEventListener('orientationchange', applyPixelRatioCap);
    };

    // Límite de 30 fps en móvil: se envuelve el bucle de render de A-Frame
    // (scene.render) para saltar frames cuando aún no han pasado ~33.3 ms.
    // Así se reduce el trabajo de GPU y el consumo de batería.
    if (mobileDevice) {
      const MOBILE_FRAME_INTERVAL_MS = 1000 / 30;
      let mobileFpsInstalled = false;
      let lastRenderTime = null;

      const installMobileFpsLimit = () => {
        // Se reinstala siempre: A-Frame vuelve a llamar a setAnimationLoop con
        // su propio render al cargar la escena (justo antes de renderstart),
        // así que el último registro debe ser el bucle limitado.
        if (disposed || !sceneEl || !sceneEl.renderer) return;
        const renderer = sceneEl.renderer;
        const originalRender = typeof sceneEl.render === 'function'
          ? sceneEl.render.bind(sceneEl)
          : null;
        if (!originalRender || typeof renderer.setAnimationLoop !== 'function') return;

        const throttledRender = (time, xrFrame) => {
          if (disposed) return;
          const now = typeof time === 'number' ? time : performance.now();
          if (lastRenderTime !== null && now - lastRenderTime < MOBILE_FRAME_INTERVAL_MS - 0.5) {
            return;
          }
          lastRenderTime = now;
          originalRender(time, xrFrame);
        };

        renderer.setAnimationLoop(throttledRender);
        renderer.__ctiFpsLimit = 30;
        sceneEl.__ctiFpsLimit = 30;
        mobileFpsInstalled = true;
      };

      scene.addEventListener('renderstart', installMobileFpsLimit, { once: true });
      scene.addEventListener('loaded', installMobileFpsLimit, { once: true });
      installMobileFpsLimit();

      removeMobileFpsLimit = () => {
        if (!mobileFpsInstalled) return;
        mobileFpsInstalled = false;
        try {
          if (sceneEl && sceneEl.renderer && typeof sceneEl.renderer.setAnimationLoop === 'function') {
            sceneEl.renderer.setAnimationLoop(null);
          }
        } catch (error) {
          // El renderer ya pudo ser liberado
        }
      };
    }

    // Neutralizar el resize de MindAR antes de que autoStart arranque la cámara
    const mindarSystem = scene.systems && scene.systems['mindar-image-system'];
    guardMindarResize(mindarSystem);
    scene.addEventListener('loaded', () => {
      guardMindarResize(scene.systems && scene.systems['mindar-image-system']);
    }, { once: true });

    const assetsRoot = scene.querySelector('a-assets');
    const targetRoot = scene.querySelector('#player-target-root');

    // -------------------------------------------------------------------------
    // Estabilización de la pose del target (anti-vibración)
    // -------------------------------------------------------------------------
    // MindAR actualiza la matriz del ancla en `updateWorldMatrix(rawMatrix)`.
    // Envolvemos ese método para interpolar la pose (lerp/slerp 0.4), ignorar
    // micro-movimientos (< 0.01 unidades o < 0.5°) y actualizar solo cada 2
    // frames de tracking. La visibilidad y los eventos targetFound/targetLost
    // siguen delegados en el método original de MindAR.
    const installPoseStabilizer = () => {
      if (disposed || !targetRoot) return;
      const component = targetRoot.components && targetRoot.components['mindar-image-target'];
      if (!component || component.__ctiPoseStabilized) return;
      const originalUpdate = component.updateWorldMatrix;
      if (typeof originalUpdate !== 'function') return;
      const THREE = window.THREE || (window.AFRAME && window.AFRAME.THREE);
      if (!THREE) return;

      const smoothedPos = new THREE.Vector3();
      const smoothedQuat = new THREE.Quaternion();
      const smoothedScale = new THREE.Vector3(1, 1, 1);
      const targetPos = new THREE.Vector3();
      const targetQuat = new THREE.Quaternion();
      const targetScale = new THREE.Vector3(1, 1, 1);
      const smoothedMatrix = new THREE.Matrix4();
      let hasSmoothedPose = false;
      let trackingFrame = 0;

      component.__ctiPoseStabilized = true;
      component.updateWorldMatrix = function updateStabilizedWorldMatrix(rawMatrix) {
        // Lógica original: visibilidad, eventos y matriz base de MindAR.
        originalUpdate.call(this, rawMatrix);

        if (disposed) return;
        const object3D = this.el && this.el.object3D;
        if (!object3D) return;

        if (rawMatrix === null || rawMatrix === undefined) {
          // Target perdido: reiniciar el suavizado para la próxima detección.
          hasSmoothedPose = false;
          trackingFrame = 0;
          return;
        }

        trackingFrame += 1;
        const shouldUpdate = !hasSmoothedPose
          || (trackingFrame % POSE_UPDATE_FRAME_INTERVAL === 0);

        if (shouldUpdate) {
          object3D.matrix.decompose(targetPos, targetQuat, targetScale);

          if (!hasSmoothedPose) {
            smoothedPos.copy(targetPos);
            smoothedQuat.copy(targetQuat);
            smoothedScale.copy(targetScale);
            hasSmoothedPose = true;
            smoothedMatrix.compose(smoothedPos, smoothedQuat, smoothedScale);
          } else {
            const positionDelta = smoothedPos.distanceTo(targetPos);
            const dot = Math.min(1, Math.max(-1, Math.abs(smoothedQuat.dot(targetQuat))));
            const rotationDeltaDeg = THREE.MathUtils
              ? THREE.MathUtils.radToDeg(2 * Math.acos(dot))
              : (2 * Math.acos(dot) * 180) / Math.PI;

            if (positionDelta > POSE_POSITION_THRESHOLD || rotationDeltaDeg > POSE_ROTATION_THRESHOLD_DEG) {
              smoothedPos.lerp(targetPos, POSE_LERP_FACTOR);
              smoothedQuat.slerp(targetQuat, POSE_LERP_FACTOR);
              smoothedScale.copy(targetScale);
              smoothedMatrix.compose(smoothedPos, smoothedQuat, smoothedScale);
            }
          }
        }

        // En los frames intermedios se conserva la última pose suavizada.
        if (hasSmoothedPose) object3D.matrix.copy(smoothedMatrix);
      };
    };

    targetRoot.addEventListener('componentinitialized', (event) => {
      if (event && event.detail && event.detail.name === 'mindar-image-target') {
        installPoseStabilizer();
      }
    });
    scene.addEventListener('loaded', installPoseStabilizer, { once: true });
    scene.addEventListener('renderstart', installPoseStabilizer, { once: true });

    // Mantener el overlay de estado hasta que A-Frame termine de inicializar
    container.appendChild(status);
    scene.addEventListener('loaded', () => status.remove(), { once: true });

    const elements = Array.isArray(sceneData) ? sceneData : [];

    // Videos del Player (precarga inteligente):
    //  - Por defecto preload="metadata": no descargan el video completo hasta
    //    que su target es visible.
    //  - targetFound -> cambia a preload="auto", restaura la fuente si estaba
    //    liberada e intenta play() con audio (muted = false) solo para los
    //    videos de ese target. Si el navegador bloquea el audio (NotAllowedError),
    //    cae a silencio y muestra el toast "Toca para activar audio".
    //  - targetLost  -> pause() y libera la memoria del video (quita src y
    //    llama a load()); la fuente se restaura al volver a detectar el target.
    const videoEls = [];
    let audioToggle = null;
    let audioToast = null;
    let audioEnabled = false;
    let audioBlocked = false;
    let audioNeedsTap = false;
    let audioUserMuted = false;
    let targetVisible = false;
    let visibleTargetEl = null;

    // Entradas con animación para reaplicar cuando la escena A-Frame termina
    // de cargar o cuando aparece el target (igual que en el Editor, las
    // animaciones se aplican con la entidad ya conectada al DOM de A-Frame).
    const animatedEntries = [];

    const applyPlayerAnimations = (entry) => {
      if (!entry || disposed) return;
      const { entity, parts, visual, el } = entry;
      if (!entity || !parts || !visual) return;

      console.log('⚡ applyPlayerAnimations ejecutado para:', el && el.id, 'con efecto:', el && el.cssEffect);

      const nativeEffect = hasNativeCssEffect(el && el.cssEffect);

      console.log('🎬 Player renderizando elemento:', {
        id: el && el.id,
        type: el && el.type,
        cssEffect: el && el.cssEffect,
        animation: el && el.animation,
        hasNativeEffect: nativeEffect
      });

      // Aplicar animación nativa del elemento (si tiene).
      applyNativeAnimation(visual, el && el.animation, true);

      // Aplicar efecto CSS como animación nativa A-Frame.
      if (nativeEffect) {
        console.log('✅ Aplicando efecto CSS nativo en Player:', el.cssEffect);
        applyCssEffectNativeAnimation(visual, el.cssEffect, true);
      } else {
        applyCssEffectNativeAnimation(visual, '', false);
        applyNativeAnimation(visual, el && el.animation, true);
      }

      // Aplicar clase CSS y puente (para efectos como blur).
      applyCssEffect(entity, parts.cssLayer, el && el.cssEffect, true, visual);

      // Forzar a A-Frame a reconocer/reiniciar el componente animation tras
      // el cambio de atributo (necesario en el Player porque las entidades
      // se crean antes de que la escena termine de inicializarse).
      const animComponent = visual.components && visual.components.animation;
      if (animComponent) {
        try {
          if (typeof animComponent.stop === 'function') animComponent.stop();
          if (typeof animComponent.play === 'function') animComponent.play();
        } catch (error) { /* noop */ }
      }
    };

    const renderAudioToggle = () => {
      if (!audioToggle) return;

      const blocked = audioBlocked && !audioEnabled;
      const unmuted = audioEnabled;

      audioToggle.classList.toggle('is-unmuted', unmuted);
      audioToggle.classList.toggle('is-blocked', blocked);
      audioToggle.setAttribute('aria-pressed', unmuted ? 'true' : 'false');

      let label = 'Activar sonido de los videos';
      if (blocked) label = 'Audio bloqueado. Pulsa para reintentar activar el sonido';
      else if (unmuted) label = 'Silenciar videos';

      audioToggle.setAttribute('aria-label', label);
      audioToggle.title = label;

      const icon = unmuted ? AUDIO_ICON_ON : AUDIO_ICON_MUTED;
      audioToggle.innerHTML = `${icon}<span class="player-audio-toggle__label" aria-hidden="true">Audio bloqueado</span>`;
    };

    const renderAudioToast = () => {
      if (!audioToast) return;
      audioToast.hidden = !(audioNeedsTap && audioBlocked && !audioEnabled && targetVisible);
    };

    const playSilently = (video) => {
      video.muted = true;
      try {
        const playback = video.play();
        if (playback && typeof playback.catch === 'function') playback.catch(() => {});
      } catch (error) {
        // noop
      }
    };

    const blockAudioPlayback = (error) => {
      if (disposed) return;
      const notAllowed = Boolean(error && error.name === 'NotAllowedError');
      // El navegador bloqueó la reproducción con sonido: seguir silenciado.
      audioEnabled = false;
      audioBlocked = true;
      audioNeedsTap = notAllowed;
      audioUserMuted = false;
      videoEls.forEach((video) => {
        video.muted = true;
        video.defaultMuted = true;
      });
      renderAudioToggle();
      renderAudioToast();
      if (targetVisible) syncVideoPlayback();
    };

    // Cambia el video a precarga completa y restaura la fuente si se liberó
    // al perder el target. Solo se invoca para los videos del target visible.
    const prepareVideoForTarget = (video) => {
      if (!video) return;
      const source = video.__ctiAssetSrc || '';
      video.preload = 'auto';
      video.setAttribute('preload', 'auto');

      const wasReleased = Boolean(video.__ctiReleased);
      if (wasReleased) {
        video.__ctiReleased = false;
        if (source && video.getAttribute('src') !== source) {
          video.setAttribute('src', source);
        }
      }

      if (wasReleased || video.readyState < 2) {
        try { video.load(); } catch (error) { /* noop */ }
      }
    };

    // Libera la memoria del video al perder el target: pausa, quita la fuente
    // y reinicia el elemento para que el navegador descargue el buffer.
    const releaseVideoMemory = (video) => {
      if (!video) return;
      try { video.pause(); } catch (error) { /* noop */ }
      video.preload = 'metadata';
      video.setAttribute('preload', 'metadata');
      if (!video.__ctiReleased) {
        video.__ctiReleased = true;
        try {
          video.removeAttribute('src');
          video.load();
        } catch (error) { /* noop */ }
      }
    };

    const playVideo = (video) => {
      if (disposed || !video || !targetVisible) return;
      if (video.__ctiReleased) return;
      if (video.readyState < 2) return; // esperará a loadeddata/canplay

      if (!audioEnabled) {
        playSilently(video);
        return;
      }

      // Con sonido: el navegador puede permitirlo (autoplay) o rechazarlo
      // con NotAllowedError; en ese caso se reintenta en silencio.
      video.muted = false;
      video.defaultMuted = false;
      let playback;
      try {
        playback = video.play();
      } catch (error) {
        playback = Promise.reject(error);
      }
      Promise.resolve(playback).then(() => {
        if (disposed) return;
        if (audioEnabled && !audioBlocked) {
          audioNeedsTap = false;
          renderAudioToggle();
          renderAudioToast();
        }
      }).catch((error) => {
        if (disposed) return;
        if (error && error.name === 'AbortError') return;
        blockAudioPlayback(error);
      });
    };

    const syncVideoPlayback = () => {
      videoEls.forEach((video) => {
        // Solo se actúa sobre los videos del target visible (si su ancla aún
        // no está asociada, se considera del target actual).
        if (visibleTargetEl && video.__ctiTargetRoot && video.__ctiTargetRoot !== visibleTargetEl) return;
        if (targetVisible) {
          playVideo(video);
        } else {
          try { video.pause(); } catch (error) { /* noop */ }
        }
      });
    };

    const setAudioEnabled = (enabled) => {
      const next = Boolean(enabled);
      audioEnabled = next;
      audioBlocked = false;
      audioNeedsTap = false;
      audioUserMuted = !next;
      videoEls.forEach((video) => {
        video.muted = !next;
        video.defaultMuted = !next;
      });
      renderAudioToggle();
      renderAudioToast();
      if (next && targetVisible) syncVideoPlayback();
    };

    // MindAR emite targetFound / targetLost en el ancla mindar-image-target.
    // Solo se activan los videos asociados a ese target (en este Player hay
    // un único target, pero cada video guarda su ancla de origen).
    targetRoot.addEventListener('targetFound', (event) => {
      if (disposed) return;
      targetVisible = true;
      const targetEl = (event && event.currentTarget) || targetRoot;
      visibleTargetEl = targetEl;

      videoEls.forEach((video) => {
        if (video.__ctiTargetRoot && video.__ctiTargetRoot !== targetEl) return;
        prepareVideoForTarget(video);
      });

      // Al detectar el target se intenta reproducir con audio. Si el usuario
      // silenció manualmente los videos, se respeta su decisión.
      if (!audioUserMuted) {
        audioEnabled = true;
        audioBlocked = false;
        audioNeedsTap = false;
        videoEls.forEach((video) => {
          video.muted = false;
          video.defaultMuted = false;
        });
      }
      renderAudioToggle();
      renderAudioToast();
      syncVideoPlayback();

      // Reaplicar y reiniciar las animaciones al encontrar el target.
      console.log('🎯 Target encontrado, aplicando animaciones');
      animatedEntries.forEach((entry) => applyPlayerAnimations(entry));
    });

    targetRoot.addEventListener('targetLost', (event) => {
      if (disposed) return;
      targetVisible = false;
      const targetEl = (event && event.currentTarget) || targetRoot;
      if (visibleTargetEl === targetEl) visibleTargetEl = null;

      videoEls.forEach((video) => {
        if (video.__ctiTargetRoot && video.__ctiTargetRoot !== targetEl) return;
        releaseVideoMemory(video);
      });

      renderAudioToast();
    });

    if (elements.some((el) => el && el.type === 'video')) {
      audioToggle = createElement('button', {
        classNames: ['player-audio-toggle'],
        attributes: {
          type: 'button',
          'aria-pressed': 'false',
          'aria-label': 'Activar sonido de los videos',
          title: 'Activar sonido de los videos'
        }
      });
      audioToggle.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        setAudioEnabled(!audioEnabled);
      });
      // Botón de bocina siempre visible: permite activar/retomar el sonido
      // cuando el navegador bloquea la reproducción automática.
      renderAudioToggle();
      container.appendChild(audioToggle);

      audioToast = createElement('div', {
        classNames: ['player-audio-toast'],
        content: 'Toca para activar audio',
        attributes: { role: 'status', 'aria-live': 'polite' }
      });
      audioToast.hidden = true;
      container.appendChild(audioToast);
    }

    elements.forEach(el => {
      console.log('🔍 Creando elemento en Player:', {
        id: el.id,
        type: el.type,
        cssEffect: el.cssEffect,
        animation: el.animation
      });

      // Raíz del elemento: transformación base (store). Las animaciones se
      // montan en capas hijas para no pelear con la posición/rotación/escala.
      const entity = document.createElement('a-entity');
      entity.classList.add('cti-element-root');
      entity.setAttribute('data-id', String(el.id));
      if (el.type === 'image') entity.classList.add('clickable');
      // Tipo de elemento para que los efectos CSS (p. ej. blur en imágenes)
      // sepan a qué materiales aplicarlos.
      entity.dataset.elementType = String(el.type || '');

      const position = el.position || { x: 0, y: 0, z: 0.5 };
      const scale = el.scale || { x: 1, y: 1, z: 1 };
      const rotation = el.rotation || { x: 0, y: 0, z: 0 };

      entity.setAttribute('position', `${position.x} ${position.y} ${position.z}`);
      entity.setAttribute('scale', `${scale.x} ${scale.y} ${scale.z}`);
      entity.setAttribute('rotation', `${rotation.x} ${rotation.y} ${rotation.z}`);

      const visual = document.createElement(TAG_BY_TYPE[el.type] || 'a-entity');
      visual.classList.add('cti-visual');

      // Geometría mínima para planos/imágenes/videos: un solo segmento por eje
      // (menos vértices y menos trabajo de GPU en móviles de gama media).
      if (el.type === 'image' || el.type === 'video') {
        visual.setAttribute('geometry', 'primitive: plane; segmentsWidth: 1; segmentsHeight: 1');
      }

      const parts = createAnimationRig(entity, visual);

      // Móvil: desactivar sombras dinámicas en todas las capas del elemento.
      if (mobileDevice) {
        [entity, parts.nativeLayer, parts.cssLayer, visual].forEach((node) => {
          if (node && typeof node.setAttribute === 'function') {
            node.setAttribute('shadow', NO_SHADOW_ATTRIBUTE);
          }
        });
      }

      if (el.type === 'box') {
        visual.setAttribute('color', el.color || '#FF0000');
      } else if (el.type === 'text') {
        // Solo glifos: fuente MSDF, color, opacidad, side double y sin fondo.
        applyTextAppearance(visual, el);
        visual.setAttribute('value', el.value || 'Text');
        visual.setAttribute('align', 'center');
      } else if (el.type === 'lottie') {
        const src = typeof el.src === 'string' ? el.src.trim() : '';
        if (src) {
          visual.setAttribute('cti-lottie', {
            src,
            width: Number(el.width) > 0 ? Number(el.width) : 1,
            height: Number(el.height) > 0 ? Number(el.height) : 1
          });
        }
      } else if (el.type === 'model-3d') {
        const src = typeof el.src === 'string' ? el.src.trim() : '';
        if (src) {
          // Modelo glTF/GLB con el componente nativo de A-Frame (de una sola
          // propiedad: recibe la URL directamente). Las animaciones embebidas
          // las reproduce `cti-gltf-anim` (ver createAnimationRig).
          visual.setAttribute('gltf-model', src);
          applyModelAnimation(visual, el.playAnimations !== false);
        }
      } else if (el.type === 'image' || el.type === 'video') {
        const isImage = el.type === 'image';
        const isTransparentImage = isImage && isTransparentImageSource(el.src);
        const assetId = `player-asset-${el.id}`;
        const asset = document.createElement(el.type === 'video' ? 'video' : 'img');

        asset.id = assetId;

        // Transparencias (solo imágenes): material transparente con alphaTest
        // y NormalBlending explícito. Los videos conservan su material normal.
        if (isImage) {
          visual.setAttribute('material', IMAGE_MATERIAL_ATTRIBUTE);
        }

        // CORS antes de src: necesario para usar el recurso como textura WebGL
        asset.setAttribute('crossorigin', 'anonymous');
        asset.crossOrigin = 'anonymous';

        if (el.type === 'video') {
          asset.setAttribute('loop', '');
          asset.setAttribute('playsinline', '');
          asset.setAttribute('webkit-playsinline', '');
          // Precarga mínima por defecto; solo el target visible pide "auto".
          asset.setAttribute('preload', 'metadata');
          asset.preload = 'metadata';
          // Silenciado y pausado desde el inicio: sin autoplay ni audio fantasma.
          asset.setAttribute('muted', '');
          asset.muted = true;
          asset.defaultMuted = true;
          asset.playsInline = true;
          asset.__ctiAssetSrc = el.src;
          asset.__ctiTargetRoot = targetRoot;
          asset.__ctiReleased = false;
          videoEls.push(asset);

          // Reproducción cuando el target está visible y el video ya tiene
          // datos (tras preload="auto" o al restaurar la fuente liberada).
          const playWhenReady = () => {
            if (disposed || asset.__ctiReleased || !targetVisible) return;
            playVideo(asset);
          };
          asset.addEventListener('loadeddata', playWhenReady);
          asset.addEventListener('canplay', playWhenReady);
        }

        // PNG/WebP: en cuanto A-Frame crea la textura de la imagen se aplican
        // los ajustes de textura (sin mipmaps, filtro lineal, RGBA) y material.
        if (isTransparentImage) {
          visual.addEventListener('materialtextureloaded', (event) => {
            if (disposed) return;
            const texture = event && event.detail && event.detail.texture;
            configureTransparentImage(visual, texture);
          });
        }

        asset.setAttribute('src', el.src);
        assetsRoot.appendChild(asset);

        const applyTexture = () => {
          visual.setAttribute('src', `#${assetId}`);

          if (el.type === 'video') {
            visual.setAttribute('width', el.width || 1.6);
            visual.setAttribute('height', el.height || 0.9);
          } else {
            visual.setAttribute('width', el.width || 1);
            visual.setAttribute('height', el.height || 1);
          }

          applyMediaTextureTransform(visual, el, asset);

          // Si la textura ya estaba disponible, aplicar los ajustes PNG/WebP
          // sin esperar al evento materialtextureloaded.
          if (isTransparentImage) {
            configureTransparentImage(visual);
          }

          // La reproducción la gobierna el estado del target (targetFound/targetLost).
          if (el.type === 'video' && targetVisible && !asset.__ctiReleased) syncVideoPlayback();
        };

        const isVideo = el.type === 'video';
        const isReady = isVideo
          ? asset.readyState >= 2
          : (asset.complete && asset.naturalWidth > 0);

        if (isReady) {
          applyTexture();
        } else {
          asset.addEventListener(isVideo ? 'loadeddata' : 'load', applyTexture, { once: true });
        }
      }

      targetRoot.appendChild(entity);

      // Las animaciones se aplican DESPUÉS de configurar el contenido y de
      // conectar la entidad al DOM de A-Frame. Aplicarlas antes de adjuntar
      // hacía que A-Frame no inicializara el componente `animation` y por eso
      // no se reproducían en el Player.
      const entry = { entity, parts, visual, el };
      animatedEntries.push(entry);
      applyPlayerAnimations(entry);
    });

    // Reaplicar cuando la escena A-Frame esté lista (el componente animation
    // se inicializa al cargar la escena) y cada vez que aparece el target.
    if (scene) {
      scene.addEventListener('loaded', () => {
        animatedEntries.forEach((entry) => applyPlayerAnimations(entry));
      }, { once: true });
    }
  };

  (async () => {
    try {
      // A-Frame y MindAR se cargan de forma diferida (el Router ya los pidió
      // antes de importar este módulo; aquí la promesa compartida es no-op).
      await ensureArLibraries();
      if (disposed) return;

      // A-Frame se carga de forma diferida después de importar este módulo:
      // registrar aquí los componentes de animación (cti-css-anim, Lottie)
      // antes de construir la escena.
      ensureAnimationComponents();

      const project = await getProject(projectId);
      if (disposed) return;
      applySplashBranding(project);
      validateTargetResolution(project.target_src || DEFAULT_TARGET_SRC);
      buildScene(
        project.scene_data,
        project.target_src || DEFAULT_TARGET_SRC
      );

      // Analíticas: cuenta el escaneo con debounce por sesión. No bloquea ni
      // interrumpe la experiencia (los errores se gestionan dentro).
      trackProjectScan(projectId);
    } catch (error) {
      if (disposed) return;
      dismissSplash({ immediate: true });
      console.error('Error cargando la experiencia AR:', error);
      showError('No se pudo cargar esta experiencia AR. Comprueba el enlace e inténtalo de nuevo.');
    }
  })();

  return container;
}
