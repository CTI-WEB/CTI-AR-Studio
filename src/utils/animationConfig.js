/**
 * Configuración compartida de animaciones (CSS, A-Frame nativo y Lottie).
 * Sin dependencias de A-Frame/Three para poder importarse desde el inspector,
 * el store y la escena sin efectos secundarios.
 */

export const CSS_EFFECT_CLASSES = ['anim-pulse', 'anim-fade-in', 'anim-slide-up'];

export const CSS_EFFECT_OPTIONS = [
  { value: '', label: 'Ninguno' },
  { value: 'anim-pulse', label: 'Pulso (anim-pulse)' },
  { value: 'anim-fade-in', label: 'Aparición (anim-fade-in)' },
  { value: 'anim-slide-up', label: 'Deslizar hacia arriba (anim-slide-up)' }
];

export const ANIMATION_PROPERTIES = ['position', 'rotation', 'scale'];

export const DEFAULT_ANIMATION_TO = {
  position: { x: 0, y: 0.5, z: 0 },
  rotation: { x: 0, y: 360, z: 0 },
  scale: { x: 1.2, y: 1.2, z: 1.2 }
};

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
 * @param {object|null|undefined} animation
 * @returns {{property: string, to: {x:number,y:number,z:number}, dur:number, loop:boolean}|null}
 */
export const normalizeAnimation = (animation) => {
  if (!animation || typeof animation !== 'object') return null;

  const property = ANIMATION_PROPERTIES.includes(animation.property)
    ? animation.property
    : 'position';
  const fallbackTo = DEFAULT_ANIMATION_TO[property];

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
  const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 1000;

  const loop = !(
    animation.loop === false
    || animation.loop === 'false'
    || animation.loop === 0
    || animation.loop === '0'
  );

  return { property, to, dur, loop };
};

export const createDefaultAnimation = (property = 'position') => {
  const safeProperty = ANIMATION_PROPERTIES.includes(property) ? property : 'position';
  const to = DEFAULT_ANIMATION_TO[safeProperty];
  return {
    property: safeProperty,
    to: { x: to.x, y: to.y, z: to.z },
    dur: 1000,
    loop: true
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

  const { property, to, dur, loop } = config;
  const from = property === 'scale' ? '1 1 1' : '0 0 0';

  return [
    `property: ${property}`,
    `from: ${from}`,
    `to: ${to.x} ${to.y} ${to.z}`,
    `dur: ${dur}`,
    `loop: ${loop ? 'true' : 'false'}`,
    'easing: easeInOutQuad',
    'autoplay: true'
  ].join('; ');
};
