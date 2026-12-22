/**
 * Máscaras predefinidas y recorte manual para elementos de tipo video.
 *
 * Las formas se definen como trazados SVG en un viewBox 0..100. Se usan:
 *  - en el Inspector para dibujar los iconos del selector,
 *  - en arTexture.js para rasterizarlas en un CanvasTexture que actúa como
 *    alphaMap del material WebGL (sin CSS clip-path).
 *
 * El recorte manual se expresa como fracción 0..1 de cada borde del área
 * visible (top, bottom, left, right).
 */

export const DEFAULT_VIDEO_MASK = 'square';

// Suma máxima de dos bordes opuestos: deja siempre al menos un 2 % visible.
export const VIDEO_CROP_MAX_TOTAL = 0.98;

export const VIDEO_MASK_OPTIONS = [
  {
    value: 'square',
    label: 'Cuadrado',
    path: 'M8 8 H92 V92 H8 Z'
  },
  {
    value: 'circle',
    label: 'Círculo',
    path: 'M50 4 A46 46 0 1 1 49.99 4 Z'
  },
  {
    value: 'heart',
    label: 'Corazón',
    path: 'M50 92 C 22 69, 4 48, 4 28 C 4 13, 15 4, 28 4 C 38 4, 46 10, 50 19 C 54 10, 62 4, 72 4 C 85 4, 96 13, 96 28 C 96 48, 78 69, 50 92 Z'
  },
  {
    value: 'star',
    label: 'Estrella',
    path: 'M50 6 L61.17 36.63 L93.75 37.79 L68.07 57.87 L77.04 89.21 L50 71 L22.96 89.21 L31.93 57.87 L6.25 37.79 L38.83 36.63 Z'
  }
];

const MASK_VALUES = new Set(VIDEO_MASK_OPTIONS.map((option) => option.value));

export const normalizeVideoMask = (value) => (
  typeof value === 'string' && MASK_VALUES.has(value) ? value : DEFAULT_VIDEO_MASK
);

export const getVideoMaskOption = (value) => (
  VIDEO_MASK_OPTIONS.find((option) => option.value === normalizeVideoMask(value))
  || VIDEO_MASK_OPTIONS[0]
);

const clampUnit = (value) => {
  const parsed = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1, Math.max(0, parsed));
};

// Redondeo hacia abajo a centésimas (paso 0.01 de los sliders) para no superar
// nunca el límite acumulado.
const floorToStep = (value) => Math.floor(value * 100 + 1e-6) / 100;

/**
 * Devuelve el recorte normalizado { top, bottom, left, right } en 0..1.
 * Si dos bordes opuestos superan VIDEO_CROP_MAX_TOTAL se escalan
 * proporcionalmente para evitar una textura de área cero.
 * Acepta tanto propiedades del elemento (cropTop...) como un objeto plano
 * con claves top/bottom/left/right.
 */
export const normalizeVideoCrop = (source = {}) => {
  let top = clampUnit(source.cropTop ?? source.top);
  let bottom = clampUnit(source.cropBottom ?? source.bottom);
  let left = clampUnit(source.cropLeft ?? source.left);
  let right = clampUnit(source.cropRight ?? source.right);

  const fitPair = (a, b) => {
    const sum = a + b;
    if (sum <= VIDEO_CROP_MAX_TOTAL) return [a, b];
    const factor = VIDEO_CROP_MAX_TOTAL / sum;
    return [a * factor, b * factor];
  };

  [top, bottom] = fitPair(top, bottom);
  [left, right] = fitPair(left, right);

  return {
    top: floorToStep(top),
    bottom: floorToStep(bottom),
    left: floorToStep(left),
    right: floorToStep(right)
  };
};
