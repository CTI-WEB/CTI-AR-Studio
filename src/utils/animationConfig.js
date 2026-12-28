/**
 * Configuración compartida de animaciones (CSS, A-Frame nativo y Lottie).
 * Sin dependencias de A-Frame/Three para poder importarse desde el inspector,
 * el store y la escena sin efectos secundarios.
 */

export const CSS_EFFECT_CLASSES = [
  'anim-fade-in',
  'anim-blur-in',
  'anim-blink',
  'anim-pulse',
  'anim-slide-up'
];

export const CSS_EFFECT_OPTIONS = [
  { value: '', label: 'Ninguno' },
  { value: 'anim-fade-in', label: 'Desvanecer (Fade)' },
  { value: 'anim-blur-in', label: 'Desenfocar / Enfocar (Blur)' },
  { value: 'anim-blink', label: 'Parpadear (Blink)' },
  { value: 'anim-pulse', label: 'Pulso (Pulse)' },
  { value: 'anim-slide-up', label: 'Deslizar (Slide)' }
];

export const ANIMATION_PROPERTIES = ['position', 'rotation', 'scale'];

export const DEFAULT_ANIMATION_TO = {
  position: { x: 0, y: 0.5, z: 0 },
  rotation: { x: 0, y: 360, z: 0 },
  scale: { x: 1.2, y: 1.2, z: 1.2 }
};

/**
 * Animaciones predefinidas seleccionables desde el inspector.
 * - spin: rotación continua de 360° alrededor del eje Y.
 * - float: movimiento vertical suave de subida y bajada (dirección alterna).
 * - bounce: la escala sube y baja con easing (dirección alterna).
 */
export const ANIMATION_TYPE_OPTIONS = [
  { value: 'custom', label: 'Personalizada' },
  { value: 'spin', label: 'Rotación continua (360° eje Y)' },
  { value: 'float', label: 'Flotación (arriba / abajo)' },
  { value: 'bounce', label: 'Rebote (escala con easing)' }
];

export const ANIMATION_PRESETS = {
  spin: {
    property: 'rotation',
    to: { x: 0, y: 360, z: 0 },
    dur: 3000,
    loop: true,
    easing: 'linear',
    dir: 'normal'
  },
  float: {
    property: 'position',
    to: { x: 0, y: 0.25, z: 0 },
    dur: 1600,
    loop: true,
    easing: 'easeInOutSine',
    dir: 'alternate'
  },
  bounce: {
    property: 'scale',
    to: { x: 1.15, y: 1.15, z: 1.15 },
    dur: 600,
    loop: true,
    easing: 'easeInOutQuad',
    dir: 'alternate'
  }
};

const ANIMATION_TYPES = ['custom', ...Object.keys(ANIMATION_PRESETS)];
const ANIMATION_DIRECTIONS = ['normal', 'reverse', 'alternate'];

const toFiniteNumber = (value, fallback) => {
  if (value === '' || value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const normalizeCssEffect = (effect) => (
  CSS_EFFECT_CLASSES.includes(effect) ? effect : ''
);

/**
 * Normaliza la configuración de una animación nativa A-Frame.
 * Los proyectos antiguos (sin `type`) se interpretan como personalizados.
 * @param {object|null|undefined} animation
 * @returns {{type: string, property: string, to: {x:number,y:number,z:number}, dur:number, loop:boolean, easing:string, dir:string}|null}
 */
export const normalizeAnimation = (animation) => {
  if (!animation || typeof animation !== 'object') return null;

  const type = ANIMATION_TYPES.includes(animation.type) ? animation.type : 'custom';
  const preset = type !== 'custom' ? ANIMATION_PRESETS[type] : null;

  const property = ANIMATION_PROPERTIES.includes(animation.property)
    ? animation.property
    : (preset ? preset.property : 'position');
  const fallbackTo = preset
    ? preset.to
    : (DEFAULT_ANIMATION_TO[property] || DEFAULT_ANIMATION_TO.position);

  let rawTo = animation.to;
  if (typeof rawTo === 'string') {
    const parts = rawTo.trim().split(/\s+/).map(Number);
    rawTo = { x: parts[0], y: parts[1], z: parts[2] };
  }
  if (!rawTo || typeof rawTo !== 'object') rawTo = fallbackTo;

  const to = {
    x: toFiniteNumber(rawTo.x, fallbackTo.x),
    y: toFiniteNumber(rawTo.y, fallbackTo.y),
    z: toFiniteNumber(rawTo.z, fallbackTo.z)
  };

  const rawDur = Number(animation.dur);
  const dur = Number.isFinite(rawDur) && rawDur > 0
    ? rawDur
    : (preset ? preset.dur : 1000);

  const loop = !(
    animation.loop === false
    || animation.loop === 'false'
    || animation.loop === 0
    || animation.loop === '0'
  );

  const rawEasing = typeof animation.easing === 'string' ? animation.easing.trim() : '';
  const easing = rawEasing || (preset ? preset.easing : 'easeInOutQuad');
  const dir = ANIMATION_DIRECTIONS.includes(animation.dir)
    ? animation.dir
    : (preset ? preset.dir : 'normal');

  return { type, property, to, dur, loop, easing, dir };
};

/**
 * Crea la configuración por defecto de una animación predefinida.
 * @param {'spin'|'float'|'bounce'} type
 */
export const createPresetAnimation = (type) => {
  const preset = ANIMATION_PRESETS[type];
  if (!preset) return null;
  return {
    type,
    property: preset.property,
    to: { ...preset.to },
    dur: preset.dur,
    loop: preset.loop,
    easing: preset.easing,
    dir: preset.dir
  };
};

export const createDefaultAnimation = (property = 'position', type = 'custom') => {
  if (type && type !== 'custom' && ANIMATION_PRESETS[type]) {
    return createPresetAnimation(type);
  }

  const safeProperty = ANIMATION_PROPERTIES.includes(property) ? property : 'position';
  const to = DEFAULT_ANIMATION_TO[safeProperty];
  return {
    type: 'custom',
    property: safeProperty,
    to: { x: to.x, y: to.y, z: to.z },
    dur: 1000,
    loop: true,
    easing: 'easeInOutQuad',
    dir: 'normal'
  };
};

/**
 * Construye el string del atributo nativo `animation` de A-Frame.
 * La animación se aplica sobre una capa hija del elemento, por lo que
 * `from` parte siempre de la identidad y `to` se suma a la base (gizmo).
 */
export const buildNativeAnimationAttribute = (animation) => {
  const config = normalizeAnimation(animation);
  if (!config) return '';

  const { property, to, dur, loop, easing, dir } = config;
  const from = property === 'scale' ? '1 1 1' : '0 0 0';

  return [
    `property: ${property}`,
    `from: ${from}`,
    `to: ${to.x} ${to.y} ${to.z}`,
    `dur: ${dur}`,
    `loop: ${loop ? 'true' : 'false'}`,
    `easing: ${easing}`,
    `dir: ${dir}`,
    'autoplay: true'
  ].join('; ');
};
