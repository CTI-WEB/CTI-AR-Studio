/**
 * Biblioteca de fuentes premium para los elementos de texto (`a-text`).
 *
 * A-Frame no usa `font-family` de CSS para el componente `text`: su atributo
 * `font` espera la URL de una fuente BMFont. Por eso cada familia de Google
 * Fonts se sirve como MSDF (JSON + PNG) desde `public/fonts` y, además, se
 * carga en `index.html` para previsualizarla en los controles del Inspector.
 *
 * El valor que se persiste en `element.font` es directamente la URL del
 * recurso MSDF, de modo que Editor y Player aplican el mismo atributo `font`
 * al `a-text` sin traducciones intermedias.
 */

/** Fuente por defecto para los nuevos elementos de texto. */
export const DEFAULT_TEXT_FONT = '/fonts/Montserrat-msdf.json';

/**
 * Opciones agrupadas por estilo para el selector del Inspector.
 * El valor vacío representa la fuente Roboto nativa de A-Frame (predeterminada
 * para proyectos creados antes de incorporar la biblioteca de fuentes).
 */
export const TEXT_FONT_GROUPS = [
  {
    label: 'Predeterminada',
    fonts: [
      {
        value: '',
        label: 'Roboto (Predeterminada)',
        family: "'Roboto', Arial, sans-serif"
      }
    ]
  },
  {
    label: 'Elegante',
    fonts: [
      {
        value: '/fonts/PlayfairDisplay-msdf.json',
        label: 'Playfair Display (Serif)',
        family: "'Playfair Display', Georgia, serif"
      },
      {
        value: '/fonts/Cinzel-msdf.json',
        label: 'Cinzel (Serif)',
        family: "'Cinzel', Georgia, serif"
      }
    ]
  },
  {
    label: 'Formal / Moderno',
    fonts: [
      {
        value: '/fonts/Montserrat-msdf.json',
        label: 'Montserrat (Sans Serif)',
        family: "'Montserrat', Arial, sans-serif"
      },
      {
        value: '/fonts/Lato-msdf.json',
        label: 'Lato (Sans Serif)',
        family: "'Lato', Arial, sans-serif"
      }
    ]
  },
  {
    label: 'Exótico / Creativo',
    fonts: [
      {
        value: '/fonts/Pacifico-msdf.json',
        label: 'Pacifico (Manuscrita)',
        family: "'Pacifico', cursive"
      },
      {
        value: '/fonts/Orbitron-msdf.json',
        label: 'Orbitron (Futurista)',
        family: "'Orbitron', 'Arial Black', sans-serif"
      }
    ]
  }
];

/** Lista plana de fuentes disponibles (con su grupo) para consultas rápidas. */
export const TEXT_FONTS = TEXT_FONT_GROUPS.flatMap((group) => (
  group.fonts.map((font) => ({ ...font, group: group.label }))
));

const FONT_BY_VALUE = new Map(TEXT_FONTS.map((font) => [font.value, font]));

/**
 * Devuelve una URL de fuente válida de la biblioteca o `''` (Roboto nativa
 * de A-Frame). Cualquier valor desconocido o antiguo cae al valor por defecto
 * para no dejar el `a-text` sin una fuente cargable.
 * @param {unknown} font
 * @returns {string}
 */
export const normalizeTextFont = (font) => {
  if (typeof font !== 'string') return '';
  const raw = font.trim();
  return FONT_BY_VALUE.has(raw) ? raw : '';
};

/** Devuelve la URL que debe recibir el atributo `font` de `a-text` (o ''). */
export const resolveTextFontUrl = (font) => normalizeTextFont(font);

/** Familia CSS de la fuente para previsualizaciones en la interfaz. */
export const getTextFontFamily = (font) => {
  const option = FONT_BY_VALUE.get(normalizeTextFont(font));
  return option ? option.family : TEXT_FONTS[0].family;
};

/** Etiqueta legible de la fuente (útil para hints o pruebas). */
export const getTextFontLabel = (font) => {
  const option = FONT_BY_VALUE.get(normalizeTextFont(font));
  return option ? option.label : TEXT_FONTS[0].label;
};
