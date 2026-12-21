import { createElement } from '@utils/dom';

export function Button(options = {}) {
  const variant = options.variant || 'primary';
  const size = options.size || 'md';
  const label = options.label || '';
  const onClick = options.onClick || null;
  const className = options.className || '';

  // Construcción segura del array de clases
  const classes = ['btn', 'btn--' + variant, 'btn--' + size];
  
  if (className && className.trim() !== '') {
    // className puede traer varias clases separadas por espacios
    // (p. ej. 'btn--danger inspector-delete'): classList.add no acepta
    // tokens con espacios, así que los separamos antes de añadirlos.
    classes.push(...className.trim().split(/\s+/));
  }

  return createElement('button', {
    classNames: classes,
    events: onClick ? { click: onClick } : {},
    content: label
  });
}