/**
 * Configuración compartida de MindAR para Editor y Player.
 *
 * MindAR usa un filtro OneEuroFilter para eliminar el temblor (jitter) del
 * tracking. Según la documentación oficial:
 *   - Bajar `filterMinCF` reduce la vibración (a costa de algo de retardo).
 *   - Subir `filterMinCF` hace el seguimiento más reactivo (menos retardo).
 *   - Bajar `filterBeta` suaviza el movimiento (a costa de algo de retardo).
 *   - `missTolerance` alto evita que el contenido desaparezca por un frame
 *     perdido; `warmupTolerance` evita falsos positivos al detectar.
 *
 * Valores por defecto de MindAR: filterMinCF 0.001, filterBeta 1000,
 * warmupTolerance 5, missTolerance 5.
 *
 * En móvil usamos filterMinCF 0.001 (valor por defecto de MindAR) en lugar de
 * 0.0001: reduce el retardo del ancla al mover el móvil. El coste de cálculo
 * del filtro es constante; la ganancia de fluidez viene de limitar la
 * resolución del vídeo de entrada (ver limitMobileCameraResolution) y del render.
 */
export const MINDAR_TRACKING = {
  filterMinCF: 0.001,
  filterBeta: 250,
  warmupTolerance: 5,
  missTolerance: 12,
  showStats: false
};

/**
 * Resolución de entrada objetivo para el vídeo de cámara en móviles.
 * MindAR procesa el frame completo a `video.videoWidth × video.videoHeight`
 * (entrada del worker de IA y textura). En móvil se limita a un máximo de
 * 1280×720 (720p) para equilibrar nitidez del tracking y carga de CPU/GPU.
 */
export const MOBILE_VIDEO_CONSTRAINTS = {
  width: { ideal: 1280, max: 1280 },
  height: { ideal: 720, max: 720 }
};

/**
 * Detecta dispositivos móviles (Android, iPhone/iPad/iPod y iPadOS táctil).
 * @returns {boolean}
 */
export const isMobileDevice = () => {
  if (typeof navigator === 'undefined') return false;
  if (navigator.userAgentData && navigator.userAgentData.mobile) return true;

  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;

  // iPadOS 13+ se presenta como Macintosh, pero tiene pantalla táctil.
  return /Macintosh/.test(ua) && Number(navigator.maxTouchPoints) > 1;
};

/**
 * MindAR 1.2.5 (mindar-image-aframe) llama a getUserMedia solo con
 * `{ facingMode: 'environment' }`: no expone ninguna opción de resolución.
 * En móviles envolvemos temporalmente getUserMedia para pedir 640×480 como
 * resolución ideal antes de que autoStart encienda la cámara.
 *
 * @returns {() => void} Restaura getUserMedia al salir del Player.
 */
export function limitMobileCameraResolution() {
  const noop = () => {};

  if (typeof navigator === 'undefined' || !isMobileDevice()) return noop;

  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') return noop;
  if (mediaDevices.__ctiCameraResolutionLimited) return noop;

  const hadOwnGetUserMedia = Object.prototype.hasOwnProperty.call(mediaDevices, 'getUserMedia');
  const originalGetUserMedia = mediaDevices.getUserMedia;

  const patchedGetUserMedia = (constraints = {}) => {
    const video = constraints.video;

    // MindAR pide `video: { facingMode: 'environment' }`. Si otro código pide
    // `video: true` o sin objeto de restricciones, lo dejamos intacto.
    if (!video || typeof video !== 'object') {
      return originalGetUserMedia.call(mediaDevices, constraints);
    }

    const width = video.width && typeof video.width === 'object' ? video.width : {};
    const height = video.height && typeof video.height === 'object' ? video.height : {};

    return originalGetUserMedia.call(mediaDevices, {
      ...constraints,
      video: {
        ...video,
        width: {
          ...width,
          ideal: MOBILE_VIDEO_CONSTRAINTS.width.ideal,
          max: MOBILE_VIDEO_CONSTRAINTS.width.max
        },
        height: {
          ...height,
          ideal: MOBILE_VIDEO_CONSTRAINTS.height.ideal,
          max: MOBILE_VIDEO_CONSTRAINTS.height.max
        }
      }
    });
  };

  mediaDevices.getUserMedia = patchedGetUserMedia;
  mediaDevices.__ctiCameraResolutionLimited = true;

  return () => {
    if (mediaDevices.getUserMedia === patchedGetUserMedia) {
      if (hadOwnGetUserMedia) {
        mediaDevices.getUserMedia = originalGetUserMedia;
      } else {
        delete mediaDevices.getUserMedia;
      }
    }
    delete mediaDevices.__ctiCameraResolutionLimited;
  };
}

/**
 * Escapa un valor para poder insertarlo dentro de un atributo HTML.
 * @param {string} value
 * @returns {string}
 */
export const escapeAttribute = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

/**
 * Construye el valor del atributo `mindar-image` con los ajustes de estabilidad.
 * @param {object} options
 * @param {string} options.targetSrc URL del archivo .mind
 * @param {boolean} [options.autoStart] Arrancar la cámara automáticamente
 * @returns {string}
 */
export function buildMindarImageAttribute({ targetSrc, autoStart = false }) {
  const parts = [
    `imageTargetSrc: ${escapeAttribute(targetSrc)}`,
    `filterMinCF: ${MINDAR_TRACKING.filterMinCF}`,
    `filterBeta: ${MINDAR_TRACKING.filterBeta}`,
    `warmupTolerance: ${MINDAR_TRACKING.warmupTolerance}`,
    `missTolerance: ${MINDAR_TRACKING.missTolerance}`,
    `showStats: ${MINDAR_TRACKING.showStats ? 'true' : 'false'}`,
    // Siempre explícito: MindAR usa autoStart: true por defecto. El Editor lo
    // desactiva para poder arrancar la cámara solo cuando toca (y no en Preview).
    `autoStart: ${autoStart ? 'true' : 'false'}`
  ];

  return `${parts.join('; ')};`;
}
