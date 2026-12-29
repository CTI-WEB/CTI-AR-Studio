/**
 * Carga diferida (lazy loading) de las librerías AR globales.
 *
 * A-Frame (~1 MB) y MindAR (~1.7 MB) solo se descargan cuando se entra en una
 * ruta que realmente los necesita (Editor, Player o compilación de un Target
 * AR desde el Dashboard). El Dashboard, Proyectos y Configuración no cargan
 * nada de esto, por lo que la carga inicial de la aplicación es mucho más
 * ligera.
 *
 * A-Frame debe cargarse antes que MindAR: MindAR registra sus componentes
 * sobre `window.AFRAME` y necesita `window.THREE` (expuesto por A-Frame).
 * Las promesas se comparten para no inyectar los scripts más de una vez.
 */

export const AFRAME_SCRIPT_ID = 'cti-aframe-script';
export const MINDAR_SCRIPT_ID = 'cti-mindar-script';

export const AFRAME_SCRIPT_URL = 'https://aframe.io/releases/1.6.0/aframe.min.js';
export const MINDAR_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image-aframe.prod.js';

let aframePromise = null;
let mindarPromise = null;
let arLibrariesPromise = null;

const loadScript = (src, id, label) => new Promise((resolve, reject) => {
  if (typeof document === 'undefined') {
    resolve();
    return;
  }

  const existing = document.getElementById(id);
  if (existing) {
    if (existing.dataset.ctiLoaded === 'true') {
      resolve();
      return;
    }
    existing.addEventListener('load', () => resolve(), { once: true });
    existing.addEventListener('error', () => {
      reject(new Error(`No se pudo cargar ${label}. Revisa tu conexión.`));
    }, { once: true });
    return;
  }

  const script = document.createElement('script');
  script.id = id;
  script.src = src;
  script.async = true;
  script.addEventListener('load', () => {
    script.dataset.ctiLoaded = 'true';
    resolve();
  }, { once: true });
  script.addEventListener('error', () => {
    // Permite reintentar la carga en una navegación posterior.
    script.remove();
    reject(new Error(`No se pudo cargar ${label}. Revisa tu conexión.`));
  }, { once: true });
  document.head.appendChild(script);
});

/**
 * Carga A-Frame (y con él THREE) una sola vez.
 * @returns {Promise<void>}
 */
export function ensureAframeLoaded() {
  if (typeof window !== 'undefined' && window.AFRAME && window.THREE) {
    return Promise.resolve();
  }
  if (!aframePromise) {
    aframePromise = loadScript(AFRAME_SCRIPT_URL, AFRAME_SCRIPT_ID, 'A-Frame')
      .then(() => {
        if (typeof window !== 'undefined' && (!window.AFRAME || !window.THREE)) {
          aframePromise = null;
          throw new Error('A-Frame se cargó pero no expuso AFRAME/THREE.');
        }
      })
      .catch((error) => {
        aframePromise = null;
        throw error;
      });
  }
  return aframePromise;
}

/**
 * Carga MindAR (después de A-Frame) una sola vez.
 * @returns {Promise<void>}
 */
export function ensureMindarLoaded() {
  if (typeof window !== 'undefined' && window.MINDAR) {
    return Promise.resolve();
  }
  if (!mindarPromise) {
    mindarPromise = ensureAframeLoaded()
      .then(() => loadScript(MINDAR_SCRIPT_URL, MINDAR_SCRIPT_ID, 'MindAR'))
      .then(() => {
        if (typeof window !== 'undefined' && !window.MINDAR) {
          mindarPromise = null;
          throw new Error('MindAR se cargó pero no expuso MINDAR.');
        }
      })
      .catch((error) => {
        mindarPromise = null;
        throw error;
      });
  }
  return mindarPromise;
}

/**
 * Carga A-Frame + MindAR en orden. Es idempotente: las llamadas posteriores
 * reutilizan la misma promesa ya resuelta.
 * @returns {Promise<void>}
 */
export function ensureArLibraries() {
  if (!arLibrariesPromise) {
    arLibrariesPromise = ensureMindarLoaded().catch((error) => {
      arLibrariesPromise = null;
      throw error;
    });
  }
  return arLibrariesPromise;
}
