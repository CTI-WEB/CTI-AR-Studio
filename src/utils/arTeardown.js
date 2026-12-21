/**
 * Utilidades de liberación de recursos para escenas A-Frame + MindAR.
 *
 * MindAR no expone un `destroy()` completo y su `stop()` lanza una excepción
 * si la cámara todavía no se había inicializado (o si se llama dos veces).
 * Aquí se libera de forma defensiva:
 *   - tracks de la cámara (también si getUserMedia resuelve tarde),
 *   - controller/worker de MindAR,
 *   - videos de assets,
 *   - animaciones CSS/nativas y Lottie (libera texturas y hosts ocultos),
 *   - bucle de render y contexto WebGL de A-Frame,
 *   - overlays que MindAR inyecta en <body>.
 */

import { cleanupAnimationTree } from './arAnimations';

const stopStream = (stream) => {
  if (!stream || typeof stream.getTracks !== 'function') return;

  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch (error) {
      // El track ya estaba detenido
    }
  });
};

/**
 * Si la cámara aún está arrancando, getUserMedia puede resolverse después de
 * haber abandonado la vista. Interceptamos la asignación de `srcObject` para
 * detener ese stream en cuanto llegue y no dejar la cámara encendida.
 */
const trapLateCameraStream = (video) => {
  if (!video || video.srcObject) return;

  try {
    Object.defineProperty(video, 'srcObject', {
      configurable: true,
      get() {
        return null;
      },
      set(value) {
        stopStream(value);
      }
    });
  } catch (error) {
    // Si no se puede interceptar, el barrido final de videos lo cubrirá
  }
};

/**
 * Envuelve el `_resize` de MindAR para que sea seguro después de liberar la
 * escena. MindAR registra `window.addEventListener('resize', _resize.bind(this))`
 * y nunca lo elimina; además llama a `_resize` en `_startAR` (antes de que
 * exista el controller). Si más tarde llega un resize con la escena destruida
 * lanzaría "Cannot read properties of null (reading 'videoWidth')".
 * Debe llamarse ANTES de que MindAR arranque (`system.start()` / autoStart).
 */
export function guardMindarResize(system) {
  if (!system || system.__ctiResizeGuarded) return;

  const originalResize = system._resize;
  if (typeof originalResize !== 'function') return;

  system._resize = function guardedMindarResize(...args) {
    if (this.__ctiDisposed) return;
    if (!this.video || !this.controller || !this.el || !this.container) return;

    try {
      return originalResize.apply(this, args);
    } catch (error) {
      // La escena ya está en proceso de cierre
    }
  };

  system.__ctiResizeGuarded = true;
}

const releaseVideo = (video, isCameraVideo = false) => {
  if (!video) return;

  try { video.pause(); } catch (error) { /* noop */ }

  if (video.srcObject) {
    stopStream(video.srcObject);
    try { video.srcObject = null; } catch (error) { /* noop */ }
  } else if (isCameraVideo) {
    // Puede ser el video de la cámara que aún espera getUserMedia
    trapLateCameraStream(video);
  }

  if (video.hasAttribute('src')) {
    try {
      video.removeAttribute('src');
      video.load();
    } catch (error) {
      // Noop: el video ya estaba descargado
    }
  }
};

/**
 * Libera una escena AR y, opcionalmente, elimina su contenedor del DOM.
 * @param {HTMLElement|null} scene Elemento <a-scene>
 * @param {HTMLElement|null} container Contenedor de la escena (#ar-scene-container)
 * @param {{ removeContainer?: boolean }} options
 */
export function teardownARScene(scene, container, { removeContainer = true } = {}) {
  const system = scene && scene.systems && scene.systems['mindar-image-system'];

  if (system) {
    // Marcar como destruido antes de tocar nada: el wrapper de _resize y los
    // callbacks diferidos de A-Frame/MindAR comprueban este flag.
    system.__ctiDisposed = true;

    releaseVideo(system.video, true);

    if (system.controller) {
      try {
        system.controller.dispose();
      } catch (error) {
        // El controller ya estaba detenido
      }
    }

    // A-Frame ejecuta component.remove() -> system.stop() cuando la escena
    // sale del DOM. Con la cámara ya liberada, esas llamadas fallarían
    // ("Cannot read properties of null (reading 'pause')"). Las neutralizamos.
    system.stop = () => {};
    system.start = () => {};
    system.pause = () => {};
    system.unpause = () => {};
    system._resize = () => {};

    // Romper referencias para que el sistema no retenga la escena ni el DOM.
    system.controller = null;
    system.video = null;
    system.anchorEntities = [];
    system.ui = null;
    system.el = null;
  }

  if (container) {
    container.querySelectorAll('video').forEach(releaseVideo);
  }

  if (scene) {
    // Liberar Lottie (destroy + textura) y restaurar capas de animación CSS
    // antes de que A-Frame desmonte la escena y sus componentes.
    try { cleanupAnimationTree(scene); } catch (error) { /* noop */ }

    // A-Frame 1.6 no tiene scene.pause(); se comprueba por compatibilidad.
    if (typeof scene.pause === 'function') {
      try { scene.pause(); } catch (error) { /* noop */ }
    }

    const renderer = scene.renderer;
    if (renderer) {
      try { renderer.setAnimationLoop(null); } catch (error) { /* noop */ }
      try { renderer.dispose(); } catch (error) { /* noop */ }
      try { renderer.forceContextLoss(); } catch (error) { /* noop */ }
    }
  }

  // Red de seguridad: contenedores offscreen de lottie-web que hayan quedado
  document.querySelectorAll('.cti-lottie-host').forEach((host) => host.remove());

  // Overlays y estilos que MindAR añade a <body>/<head> en cada escena.
  // OJO: identificar el <style> de MindAR por su prefijo minificado exacto;
  // en desarrollo Vite inyecta el CSS de la app en <style> y no debe tocarse.
  document.querySelectorAll('.mindar-ui-overlay').forEach((el) => el.remove());
  document.querySelectorAll('style').forEach((style) => {
    const text = (style.textContent || '').trimStart();
    if (text.startsWith('.mindar-ui-overlay{')) {
      style.remove();
    }
  });

  document.body.classList.remove('ar-preview-mode');

  if (removeContainer && container && container.parentNode) {
    container.parentNode.removeChild(container);
  }
}

/**
 * Detiene los tracks de cualquier stream de cámara activo. Útil como red de
 * seguridad al recargar o cerrar la pestaña.
 */
export function stopAllCameraStreams() {
  document.querySelectorAll('video').forEach((video) => {
    if (video.srcObject) stopStream(video.srcObject);
  });
}
