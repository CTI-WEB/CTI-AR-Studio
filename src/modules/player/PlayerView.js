import { createElement } from '@utils/dom';
import { getProject } from '@core/database';
import { onViewCleanup } from '@core/lifecycle';
import { getProjectIdFromUrl } from '@modules/editor/store/editorStore';
import { applyMediaTextureTransform } from '@utils/arTexture';
import { buildMindarImageAttribute, limitMobileCameraResolution, isMobileDevice } from '@utils/mindarConfig';
import { teardownARScene, guardMindarResize } from '@utils/arTeardown';
import {
  createAnimationRig,
  applyNativeAnimation,
  applyCssEffect,
  applyModelAnimation
} from '@utils/arAnimations';
import { trackProjectScan } from '@utils/scanAnalytics';
import { applyTextAppearance } from '@utils/arTexture';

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
// window.devicePixelRatio (3 en la mayoría de móviles): bajar a 1.5 reduce
// ~4× los píxeles a sombrear en móvil y a 2 en escritorio, manteniendo nitidez.
const MOBILE_MAX_PIXEL_RATIO = 1.5;
const DESKTOP_MAX_PIXEL_RATIO = 2;

const getPlayerPixelRatio = () => {
  const dpr = Number(window.devicePixelRatio) || 1;
  const cap = isMobileDevice() ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO;
  return Math.min(dpr, cap);
};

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

  const buildScene = (sceneData, targetSrc = DEFAULT_TARGET_SRC) => {
    if (disposed) return;

    // En móviles, pedir 640×480 a la cámara antes de que autoStart la encienda
    // (MindAR no expone constraints de resolución propios).
    // insertAdjacentHTML conserva el Splash y el estado que ya viven en el
    // contenedor; el innerHTML los eliminaría al montar la escena A-Frame.
    restoreCameraConstraints();
    restoreCameraConstraints = limitMobileCameraResolution();

    container.insertAdjacentHTML('afterbegin', `
      <a-scene
        embedded
        mindar-image="${buildMindarImageAttribute({ targetSrc, autoStart: true })}"
        renderer="antialias: false; alpha: true; colorManagement: true; powerPreference: high-performance;"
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

    // Neutralizar el resize de MindAR antes de que autoStart arranque la cámara
    const mindarSystem = scene.systems && scene.systems['mindar-image-system'];
    guardMindarResize(mindarSystem);
    scene.addEventListener('loaded', () => {
      guardMindarResize(scene.systems && scene.systems['mindar-image-system']);
    }, { once: true });

    const assetsRoot = scene.querySelector('a-assets');
    const targetRoot = scene.querySelector('#player-target-root');

    // Mantener el overlay de estado hasta que A-Frame termine de inicializar
    container.appendChild(status);
    scene.addEventListener('loaded', () => status.remove(), { once: true });

    const elements = Array.isArray(sceneData) ? sceneData : [];

    // Videos del Player: se precargan (preload="auto") pero NO se reproducen
    // al cargar. Solo avanzan cuando MindAR detecta el target:
    //  - targetFound -> intenta play() con audio (muted = false). Si el
    //    navegador lo bloquea (NotAllowedError), cae a silencio y muestra un
    //    toast "Toca para activar audio" manteniendo visible el botón de sonido.
    //  - targetLost  -> pause() (sin resetear currentTime)
    const videoEls = [];
    let audioToggle = null;
    let audioToast = null;
    let audioEnabled = false;
    let audioBlocked = false;
    let audioNeedsTap = false;
    let audioUserMuted = false;
    let targetVisible = false;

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

    const playVideo = (video) => {
      if (disposed || !video || !targetVisible) return;
      if (video.readyState < 2) return; // esperará a loadeddata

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
    targetRoot.addEventListener('targetFound', () => {
      if (disposed) return;
      targetVisible = true;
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
    });

    targetRoot.addEventListener('targetLost', () => {
      if (disposed) return;
      targetVisible = false;
      renderAudioToast();
      syncVideoPlayback();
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
      // Raíz del elemento: transformación base (store). Las animaciones se
      // montan en capas hijas para no pelear con la posición/rotación/escala.
      const entity = document.createElement('a-entity');
      entity.classList.add('cti-element-root');

      const position = el.position || { x: 0, y: 0, z: 0.5 };
      const scale = el.scale || { x: 1, y: 1, z: 1 };
      const rotation = el.rotation || { x: 0, y: 0, z: 0 };

      entity.setAttribute('position', `${position.x} ${position.y} ${position.z}`);
      entity.setAttribute('scale', `${scale.x} ${scale.y} ${scale.z}`);
      entity.setAttribute('rotation', `${rotation.x} ${rotation.y} ${rotation.z}`);

      const visual = document.createElement(TAG_BY_TYPE[el.type] || 'a-entity');
      visual.classList.add('cti-visual');
      const parts = createAnimationRig(entity, visual);

      // En el Player las animaciones CSS y nativas siempre están activas
      applyNativeAnimation(parts.nativeLayer, el.animation, true);
      applyCssEffect(entity, parts.cssLayer, el.cssEffect, true);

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
        const assetId = `player-asset-${el.id}`;
        const asset = document.createElement(el.type === 'video' ? 'video' : 'img');

        asset.id = assetId;

        // CORS antes de src: necesario para usar el recurso como textura WebGL
        asset.setAttribute('crossorigin', 'anonymous');
        asset.crossOrigin = 'anonymous';

        if (el.type === 'video') {
          asset.setAttribute('loop', '');
          asset.setAttribute('playsinline', '');
          asset.setAttribute('webkit-playsinline', '');
          asset.setAttribute('preload', 'auto');
          // Silenciado y pausado desde el inicio: sin autoplay ni audio fantasma.
          asset.setAttribute('muted', '');
          asset.muted = true;
          asset.defaultMuted = true;
          asset.playsInline = true;
          videoEls.push(asset);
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

          // La reproducción la gobierna el estado del target (targetFound/targetLost).
          if (el.type === 'video') syncVideoPlayback();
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
    });
  };

  (async () => {
    try {
      const project = await getProject(projectId);
      if (disposed) return;
      applySplashBranding(project);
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
