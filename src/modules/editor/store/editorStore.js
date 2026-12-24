import { store } from '@core/Store';
import { saveProjectScene, saveProjectBranding } from '@core/database';
import { cleanupAnimationTree } from '@utils/arAnimations';

// Inicializar estado del editor si no existe
if (!store.get('editorElements')) {
  store.set('editorElements', []);
}
if (!store.get('selectedElementId')) {
  store.set('selectedElementId', null);
}
if (store.get('currentProjectId') === undefined) {
  store.set('currentProjectId', null);
}

// Configuración de marca del proyecto (Splash Screen del Player).
if (typeof store.get('brandName') !== 'string') {
  store.set('brandName', '');
}
if (typeof store.get('brandLogoUrl') !== 'string') {
  store.set('brandLogoUrl', '');
}

// Preferencia de "Modo Preview" (edición libre sin target físico).
// Se guarda en localStorage para recordarla entre visitas y recargas.
const PREVIEW_MODE_KEY = 'cti-ar-preview-mode';

const readPreviewPreference = () => {
  try {
    return window.localStorage.getItem(PREVIEW_MODE_KEY) === '1';
  } catch (error) {
    return false;
  }
};

if (store.get('isPreviewMode') === undefined) {
  store.set('isPreviewMode', readPreviewPreference());
}

// Preferencia del plano de referencia visual del target en Modo Preview.
const TARGET_REFERENCE_KEY = 'cti-ar-show-target-reference';

const readTargetReferencePreference = () => {
  try {
    return window.localStorage.getItem(TARGET_REFERENCE_KEY) !== '0';
  } catch (error) {
    return true;
  }
};

if (store.get('showTargetReference') === undefined) {
  store.set('showTargetReference', readTargetReferencePreference());
}

// Opacidad del plano de referencia visual del target (0 = transparente, 1 = opaco).
export const TARGET_REFERENCE_OPACITY_KEY = 'cti-ar-target-reference-opacity';
export const DEFAULT_TARGET_REFERENCE_OPACITY = 0.94;

export const clampTargetReferenceOpacity = (value, fallback = DEFAULT_TARGET_REFERENCE_OPACITY) => {
  const parsed = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(1, Math.max(0, parsed));
};

const readTargetReferenceOpacity = () => {
  try {
    const raw = window.localStorage.getItem(TARGET_REFERENCE_OPACITY_KEY);
    if (raw === null || raw === '') return DEFAULT_TARGET_REFERENCE_OPACITY;
    return clampTargetReferenceOpacity(raw);
  } catch (error) {
    return DEFAULT_TARGET_REFERENCE_OPACITY;
  }
};

if (store.get('targetReferenceOpacity') === undefined) {
  store.set('targetReferenceOpacity', readTargetReferenceOpacity());
}

// Herramienta activa del gizmo 3D: mover, rotar o escalar.
const TRANSFORM_MODES = ['translate', 'rotate', 'scale'];

if (!TRANSFORM_MODES.includes(store.get('transformMode'))) {
  store.set('transformMode', 'translate');
}

/**
 * Obtiene el ID del proyecto desde la URL.
 * Soporta: #/editor/<id>, #/editor?id=<id> y ?id=<id> en la query string.
 * @returns {string|null}
 */
export function getProjectIdFromUrl() {
  const hash = window.location.hash.slice(1);
  const [path = '', queryString = ''] = hash.split('?');
  const segments = path.split('/').filter(Boolean);

  const queryId = new URLSearchParams(queryString).get('id')
    || new URLSearchParams(window.location.search).get('id');
  if (queryId) return queryId;

  if ((segments[0] === 'editor' || segments[0] === 'player') && segments[1]) return segments[1];
  return null;
}

// Cola para serializar escrituras y evitar que guardados rápidos lleguen desordenados
let saveQueue = Promise.resolve();

/**
 * Guarda el array editorElements en projects.scene_data (JSONB).
 * Requiere un currentProjectId en el store o un ID en la URL.
 * @returns {Promise<object|null>}
 */
export function saveProject() {
  const projectId = store.get('currentProjectId') || getProjectIdFromUrl();
  if (!projectId) return Promise.resolve(null);

  const sceneData = store.get('editorElements') || [];

  saveQueue = saveQueue
    .catch(() => {}) // un fallo anterior no debe bloquear el siguiente guardado
    .then(() => saveProjectScene(projectId, sceneData))
    .catch((error) => {
      console.error('Error guardando el proyecto en Supabase:', error);
      throw error;
    });

  return saveQueue;
}

let persistTimer = null;

const persist = () => {
  // Debounce: evita decenas de escrituras al mover sliders o escribir texto
  if (persistTimer) clearTimeout(persistTimer);

  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveProject().catch(() => {
      // El error ya se registró en consola dentro de saveProject
    });
  }, 400);
};

/**
 * Guarda brand_name y brand_logo_url del proyecto en Supabase.
 * @returns {Promise<object|null>}
 */
export function saveProjectBrandingConfig() {
  const projectId = store.get('currentProjectId') || getProjectIdFromUrl();
  if (!projectId) return Promise.resolve(null);

  const brandName = store.get('brandName') || '';
  const brandLogoUrl = store.get('brandLogoUrl') || '';

  saveQueue = saveQueue
    .catch(() => {})
    .then(() => saveProjectBranding(projectId, { brandName, brandLogoUrl }))
    .catch((error) => {
      console.error('Error guardando la marca del proyecto en Supabase:', error);
      throw error;
    });

  return saveQueue;
}

let brandingTimer = null;

const persistBranding = () => {
  if (brandingTimer) clearTimeout(brandingTimer);

  brandingTimer = setTimeout(() => {
    brandingTimer = null;
    saveProjectBrandingConfig().catch(() => {
      // El error ya se registró en consola dentro de saveProjectBrandingConfig
    });
  }, 400);
};

/**
 * Fuerza el guardado pendiente (por ejemplo, al salir del editor).
 * @returns {Promise<object|null>}
 */
export function flushSave() {
  const pending = [];

  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    pending.push(saveProject());
  }

  if (brandingTimer) {
    clearTimeout(brandingTimer);
    brandingTimer = null;
    pending.push(saveProjectBrandingConfig());
  }

  return pending.length ? Promise.all(pending) : saveQueue;
}

export const editorActions = {
  addElement: (type, properties = {}) => {
    const elements = store.get('editorElements');
    
    // Propiedades por defecto según el tipo
    let defaultProps = {};
    if (type === 'image') {
      defaultProps = { 
        src: 'https://cdn.jsdelivr.net/gh/hiukim/mind-ar-js@1.2.5/examples/image-tracking/assets/card-example/card.png',
        width: 1, 
        height: 1,
        fitMode: 'stretch',
        cropZoom: 1,
        lockAspect: true
      };
    } else if (type === 'video') {
      defaultProps = { 
        // Video local servido desde public/video/video.mp4
        src: '/video/video.mp4',
        width: 1.6, 
        height: 0.9, 
        autoplay: true, 
        loop: true,
        // Los videos usan siempre cover (Pure Crop): nunca se estiran.
        fitMode: 'cover',
        cropZoom: 1,
        // Máscara de forma y recorte manual (fracción 0..1 por borde)
        mask: 'square',
        cropTop: 0,
        cropBottom: 0,
        cropLeft: 0,
        cropRight: 0,
        lockAspect: true
      };
    } else if (type === 'box') {
      defaultProps = { color: '#FF0000' };
    } else if (type === 'text') {
      defaultProps = { value: 'Texto AR', color: '#FFFFFF' };
    } else if (type === 'lottie') {
      defaultProps = {
        // Animación Lottie de ejemplo servida desde public/lottie/sample.json
        src: '/lottie/sample.json',
        width: 1,
        height: 1
      };
    } else if (type === 'model-3d') {
      // El modelo se sube desde el Inspector (bucket ar-assets) o se indica su URL.
      // Las animaciones embebidas del GLB se reproducen si playAnimations !== false.
      defaultProps = {
        src: '',
        playAnimations: true
      };
    }

    const newElement = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      type,
      // z muy bajo: el contenido queda pegado al target y el temblor del
      // tracking se percibe mucho menos (antes 0.5 amplificaba el movimiento).
      position: { x: 0, y: 0, z: 0.01 },
      scale: { x: 1, y: 1, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      // Animaciones (persistidas en scene_data / Supabase)
      cssEffect: '',
      animation: null,
      ...defaultProps,
      ...properties
    };

    store.set('editorElements', [...elements, newElement]);
    store.set('selectedElementId', newElement.id);
    persist();
  },

  updateElement: (id, updates) => {
    const elements = store.get('editorElements');
    const key = String(id);
    const updatedElements = elements.map(el =>
      String(el.id) === key ? { ...el, ...updates } : el
    );
    store.set('editorElements', updatedElements);
    persist();
  },

  selectElement: (id) => {
    store.set('selectedElementId', id);
  },

  deselectElement: () => {
    store.set('selectedElementId', null);
  },

  /**
   * Nombre de marca mostrado en el Splash Screen del Player.
   * Se persiste con debounce en projects.brand_name.
   */
  setBrandName: (name) => {
    const value = typeof name === 'string' ? name : '';
    store.set('brandName', value);
    persistBranding();
  },

  /**
   * URL pública del logo de marca subido a ar-assets. Se persiste con debounce
   * en projects.brand_logo_url.
   */
  setBrandLogoUrl: (url) => {
    const value = typeof url === 'string' ? url : '';
    store.set('brandLogoUrl', value);
    persistBranding();
  },

  /**
   * Activa o desactiva el Modo Preview (edición libre sin target físico).
   * Persiste la preferencia en el store y en localStorage.
   */
  setPreviewMode: (enabled) => {
    const value = Boolean(enabled);
    store.set('isPreviewMode', value);

    try {
      window.localStorage.setItem(PREVIEW_MODE_KEY, value ? '1' : '0');
    } catch (error) {
      // localStorage no disponible (modo privado): se mantiene en memoria
    }
  },

  togglePreviewMode: () => {
    editorActions.setPreviewMode(!store.get('isPreviewMode'));
  },

  /**
   * Muestra u oculta el plano 2D de referencia del target en Modo Preview.
   * Persiste la preferencia en el store y en localStorage.
   */
  setShowTargetReference: (enabled) => {
    const value = Boolean(enabled);
    store.set('showTargetReference', value);

    try {
      window.localStorage.setItem(TARGET_REFERENCE_KEY, value ? '1' : '0');
    } catch (error) {
      // localStorage no disponible (modo privado): se mantiene en memoria
    }
  },

  /**
   * Ajusta en tiempo real la opacidad del plano de referencia del target (0-1).
   * Persiste la preferencia en el store y en localStorage.
   */
  setTargetReferenceOpacity: (opacity) => {
    const current = clampTargetReferenceOpacity(store.get('targetReferenceOpacity'));
    const value = clampTargetReferenceOpacity(opacity, current);
    store.set('targetReferenceOpacity', value);

    try {
      window.localStorage.setItem(TARGET_REFERENCE_OPACITY_KEY, String(value));
    } catch (error) {
      // localStorage no disponible (modo privado): se mantiene en memoria
    }
  },

  /**
   * Cambia la herramienta activa del gizmo 3D (translate/rotate/scale).
   * El gizmo solo se muestra en Modo Preview y con un elemento seleccionado.
   */
  setTransformMode: (mode) => {
    if (!TRANSFORM_MODES.includes(mode)) return;
    store.set('transformMode', mode);
  },

  /**
   * Elimina un elemento del store y de la escena A-Frame al instante.
   * La eliminación directa en el DOM garantiza que el objeto desaparezca
   * aunque la escena aún no esté lista o falle la sincronización.
   */
  deleteElement: (id) => {
    const key = String(id);
    const elements = store.get('editorElements');

    // Quitar el asset nativo (imagen/video) y liberar el video
    const asset = document.getElementById(`asset-${key}`);
    if (asset) {
      if (asset.tagName === 'VIDEO') {
        try { asset.pause(); } catch (error) { /* noop */ }
        if (asset.srcObject) {
          asset.srcObject.getTracks().forEach(track => track.stop());
        }
        asset.removeAttribute('src');
        try { asset.load(); } catch (error) { /* noop */ }
      }
      asset.remove();
    }

    // Quitar la entidad 3D de la escena (limpia antes animaciones/Lottie)
    const entity = document.getElementById(key);
    if (entity) {
      cleanupAnimationTree(entity);
      if (typeof entity.remove === 'function' && entity.closest('a-scene')) {
        entity.remove();
      }
    }

    store.set('editorElements', elements.filter(el => String(el.id) !== key));
    store.set('selectedElementId', null);
    persist();
  }
};
