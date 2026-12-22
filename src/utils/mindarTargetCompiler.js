/**
 * Compilación de Image Targets de MindAR (.mind) directamente en el navegador.
 *
 * `index.html` ya carga `mindar-image-aframe.prod.js`, que expone
 * `window.MINDAR.IMAGE.Compiler` (incluye TensorFlow.js y el worker de
 * seguimiento inline). Reutilizamos ese compilador para generar el `.mind`
 * sin depender de un servidor propio ni descargar binarios externos.
 *
 * La imagen se redibuja en un canvas (fondo blanco) y se limita su lado mayor
 * a 1024 px: es el rango recomendado por MindAR (512–1024 px) y evita que
 * fotos de móvil de 4000 px bloqueen el navegador durante la compilación.
 */

export const MINDAR_ONLINE_COMPILER_URL = 'https://hiukim.github.io/mind-ar-js-doc/tools/compile';
export const MINDAR_TARGET_MAX_SIDE = 1024;
export const MINDAR_TARGET_MIN_SIDE = 100;
const COMPILE_TIMEOUT_MS = 180000;

export class MindarTargetCompilerError extends Error {
  constructor(message, code = 'compile-error') {
    super(message);
    this.name = 'MindarTargetCompilerError';
    this.code = code;
  }
}

/**
 * Devuelve la clase compiladora que expone el bundle de MindAR, o null.
 * @returns {Function|null}
 */
export function getMindarCompilerClass() {
  if (typeof window === 'undefined') return null;
  const Compiler = window.MINDAR
    && window.MINDAR.IMAGE
    && window.MINDAR.IMAGE.Compiler;
  return typeof Compiler === 'function' ? Compiler : null;
}

export function isMindarCompilerAvailable() {
  return Boolean(getMindarCompilerClass());
}

/**
 * Valida que el archivo sea una imagen JPG o PNG (por MIME o extensión).
 * @param {File} file
 * @returns {boolean}
 */
export function isSupportedTargetImage(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return type === 'image/jpeg'
    || type === 'image/png'
    || /\.(jpe?g|png)$/.test(name);
}

const loadImageElement = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();

  img.onload = () => {
    URL.revokeObjectURL(url);
    resolve(img);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    reject(new MindarTargetCompilerError(
      'No se pudo leer la imagen. Comprueba que sea un JPG o PNG válido.',
      'invalid-image'
    ));
  };
  img.src = url;
});

/**
 * Carga la imagen y la dibuja en un canvas RGB (fondo blanco) con el lado
 * mayor limitado a `maxSide`.
 *
 * @param {File} file
 * @param {number} [maxSide]
 * @returns {Promise<{canvas: HTMLCanvasElement, width: number, height: number, sourceWidth: number, sourceHeight: number, scaled: boolean}>}
 */
export async function prepareTargetCanvas(file, maxSide = MINDAR_TARGET_MAX_SIDE) {
  const img = await loadImageElement(file);
  const sourceWidth = img.naturalWidth || img.width || 0;
  const sourceHeight = img.naturalHeight || img.height || 0;

  if (!sourceWidth || !sourceHeight) {
    throw new MindarTargetCompilerError(
      'La imagen no tiene dimensiones válidas.',
      'invalid-image'
    );
  }

  if (Math.min(sourceWidth, sourceHeight) < MINDAR_TARGET_MIN_SIDE) {
    throw new MindarTargetCompilerError(
      `La imagen es demasiado pequeña (${sourceWidth}×${sourceHeight} px). ` +
      `Usa al menos ${MINDAR_TARGET_MIN_SIDE} px por lado.`,
      'image-too-small'
    );
  }

  const safeMax = Number(maxSide) > 0 ? Number(maxSide) : MINDAR_TARGET_MAX_SIDE;
  const scale = Math.min(1, safeMax / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new MindarTargetCompilerError(
      'El navegador no permite procesar imágenes en canvas.',
      'canvas-unavailable'
    );
  }

  // Fondo opaco: los PNG con transparencia no deben convertirse en negro.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  return {
    canvas,
    width,
    height,
    sourceWidth,
    sourceHeight,
    scaled: scale < 1
  };
}

/**
 * Compila una imagen JPG/PNG en los bytes de un archivo MindAR `.mind`.
 *
 * @param {File} file Imagen JPG o PNG
 * @param {{ onProgress?: (percent: number) => void, maxSide?: number }} [options]
 * @returns {Promise<{bytes: Uint8Array, width: number, height: number, sourceWidth: number, sourceHeight: number, scaled: boolean}>}
 */
export async function compileImageFileToMind(file, options = {}) {
  const { onProgress = () => {}, maxSide = MINDAR_TARGET_MAX_SIDE } = options;

  if (!isSupportedTargetImage(file)) {
    throw new MindarTargetCompilerError(
      'Selecciona una imagen JPG o PNG para generar el target.',
      'unsupported-file'
    );
  }

  const Compiler = getMindarCompilerClass();
  if (!Compiler) {
    throw new MindarTargetCompilerError(
      'El compilador de MindAR no está disponible en esta página.',
      'compiler-unavailable'
    );
  }

  const prepared = await prepareTargetCanvas(file, maxSide);
  onProgress(0);

  const compiler = new Compiler();
  let timer = null;

  const compilePromise = Promise.resolve().then(() => compiler.compileImageTargets(
    [prepared.canvas],
    (progress) => {
      const value = Number(progress);
      const percent = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
      onProgress(percent);
    }
  ));
  // Si gana el timeout, el rechazo posterior de compilePromise no debe quedar sin capturar.
  compilePromise.catch(() => {});

  const timeoutPromise = new Promise((resolve, reject) => {
    timer = window.setTimeout(() => {
      reject(new MindarTargetCompilerError(
        'La compilación tardó demasiado y se canceló. Prueba con una imagen más pequeña o usa el compilador online.',
        'timeout'
      ));
    }, COMPILE_TIMEOUT_MS);
  });

  try {
    await Promise.race([compilePromise, timeoutPromise]);
  } catch (error) {
    if (error instanceof MindarTargetCompilerError) throw error;
    console.error('Error compilando el target MindAR en el navegador:', error);
    throw new MindarTargetCompilerError(
      'No se pudo compilar la imagen como target MindAR.',
      'compile-failed'
    );
  } finally {
    if (timer) window.clearTimeout(timer);
  }

  let exported;
  try {
    exported = compiler.exportData();
  } catch (error) {
    console.error('Error exportando los datos del target MindAR:', error);
    throw new MindarTargetCompilerError(
      'El compilador no pudo exportar el archivo .mind.',
      'export-failed'
    );
  }

  if (!exported || !exported.length) {
    throw new MindarTargetCompilerError(
      'El compilador no generó datos para este target. Prueba con otra imagen.',
      'empty-output'
    );
  }

  const bytes = exported instanceof Uint8Array
    ? exported
    : new Uint8Array(exported.buffer ? exported.buffer : exported);

  onProgress(100);

  return {
    bytes,
    canvas: prepared.canvas,
    width: prepared.width,
    height: prepared.height,
    sourceWidth: prepared.sourceWidth,
    sourceHeight: prepared.sourceHeight,
    scaled: prepared.scaled
  };
}

/**
 * Devuelve la URL pública de la imagen de referencia asociada a un target
 * `.mind` (mismo nombre que el `.mind` pero con extensión `.ref.jpg`).
 * Devuelve '' si la URL no termina en `.mind`.
 * @param {string} targetSrc
 * @returns {string}
 */
export const getTargetReferenceUrl = (targetSrc) => {
  if (typeof targetSrc !== 'string') return '';
  const match = targetSrc.trim().match(/^(.*)\.mind(\?[^#]*)?(#.*)?$/i);
  if (!match) return '';
  return `${match[1]}.ref.jpg${match[2] || ''}${match[3] || ''}`;
};

/**
 * Construye un nombre de archivo `.mind` seguro y legible.
 * @param {string} name Nombre del proyecto
 * @param {string} [fallbackId]
 * @returns {string}
 */
export const buildMindFileName = (name, fallbackId = '') => {
  const base = String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = fallbackId ? `-${String(fallbackId).slice(0, 8)}` : '';
  return `${base || 'target'}${suffix}.mind`;
};
