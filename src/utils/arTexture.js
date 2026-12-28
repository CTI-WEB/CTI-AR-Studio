import {
  getVideoMaskOption,
  normalizeVideoCrop,
  normalizeVideoMask
} from '@utils/videoMasks';
import { resolveTextFontUrl } from '@utils/textFonts';

const MASK_TEXTURE_SIZE = 256;
const MASK_ALPHA_TEST = 0.5;

// Atributos/CSS que podrían pintar una caja alrededor del texto. El schema
// `text` de A-Frame no define fondo: el texto se dibuja únicamente con glifos.
const TEXT_BACKGROUND_ATTRS = ['background', 'background-color', 'backgroundcolor'];

const clampTextOpacity = (value) => {
  if (value === '' || value === null || value === undefined) return 1;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.max(0, Math.min(1, parsed));
};

const clearTextBackground = (entity) => {
  TEXT_BACKGROUND_ATTRS.forEach((attr) => {
    if (typeof entity.hasAttribute === 'function' && entity.hasAttribute(attr)) {
      entity.removeAttribute(attr);
    }
  });

  if (entity.style) {
    entity.style.background = 'transparent';
    entity.style.backgroundColor = 'transparent';
  }

  // Algunos builds de A-Frame añaden background/backgroundColor al schema de
  // `text`. Si existen, se neutralizan para que nunca se herede un fondo.
  const textComp = entity.components && entity.components.text;
  const textData = textComp && textComp.data;
  if (textData && 'background' in textData && textData.background) {
    entity.setAttribute('background', false);
  }
  if (textData && 'backgroundColor' in textData && textData.backgroundColor) {
    entity.setAttribute('background-color', 'transparent');
  }
};

/**
 * Aplica la apariencia renderizable de un texto A-Frame (`a-text`).
 *
 * El texto solo debe mostrar sus glifos:
 * - `font`: URL de la fuente MSDF seleccionada (o `roboto` nativa).
 * - `color`: color elegido por el usuario.
 * - `opacity`: opacidad configurada (1 por defecto).
 * - `side: 'double'`: visible desde ambos lados.
 * - Sin `background` ni `backgroundColor`.
 *
 * Las fuentes de `public/fonts` se generaron con msdf-bmfont-xml y tienen
 * polaridad invertida respecto a la Roboto nativa de A-Frame (glifos claros
 * sobre fondo oscuro). Por eso necesitan `negate: false`; con el `negate: true`
 * por defecto el shader MSDF pinta el rectángulo completo como una caja sólida.
 *
 * @param {HTMLElement} entity Entidad `a-text`
 * @param {object} el Elemento del store (font, color, opacity)
 */
export function applyTextAppearance(entity, el = {}) {
  if (!entity) return;

  const font = resolveTextFontUrl(el.font) || 'roboto';
  const isNativeFont = font === 'roboto';
  // Roboto nativa: negate true (glifos oscuros sobre fondo claro).
  // Fuentes propias msdf-bmfont-xml: negate false (glifos claros sobre oscuro).
  const negate = isNativeFont;
  const color = el.color || '#FFFFFF';
  const opacity = clampTextOpacity(el.opacity);
  const prev = entity.__ctiTextAppearance || {};

  if (!prev.backgroundCleared) {
    clearTextBackground(entity);
    prev.backgroundCleared = true;
  }

  if (prev.font !== font) {
    entity.setAttribute('font', font);
    prev.font = font;
  }
  if (prev.color !== color) {
    entity.setAttribute('color', color);
    prev.color = color;
  }
  if (prev.opacity !== opacity) {
    entity.setAttribute('opacity', opacity);
    prev.opacity = opacity;
  }
  if (prev.side !== 'double') {
    entity.setAttribute('side', 'double');
    prev.side = 'double';
  }
  if (prev.negate !== negate) {
    entity.setAttribute('negate', negate);
    prev.negate = negate;
  }

  entity.__ctiTextAppearance = prev;
}

// Texturas de máscara compartidas entre Editor y Player (se crean una vez).
const maskTextureCache = new Map();

const getTHREE = () => {
  if (typeof window === 'undefined') return null;
  return (window.AFRAME && window.AFRAME.THREE) || window.THREE || null;
};

/**
 * Rasteriza una máscara SVG en un CanvasTexture en escala de grises:
 * blanco = zona visible, negro = zona descartada. MeshBasicMaterial usa el
 * canal verde de alphaMap, por lo que funciona como máscara de opacidad.
 * "square" no necesita textura (el video se ve completo).
 */
const createMaskTexture = (maskValue) => {
  const mask = normalizeVideoMask(maskValue);
  if (mask === 'square') return null;
  if (typeof document === 'undefined') return null;

  const THREE = getTHREE();
  if (!THREE) return null;

  const option = getVideoMaskOption(mask);
  if (!option || option.value === 'square') return null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = MASK_TEXTURE_SIZE;
    canvas.height = MASK_TEXTURE_SIZE;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, MASK_TEXTURE_SIZE, MASK_TEXTURE_SIZE);

    ctx.save();
    ctx.setTransform(MASK_TEXTURE_SIZE / 100, 0, 0, MASK_TEXTURE_SIZE / 100, 0, 0);
    ctx.fillStyle = '#ffffff';
    if (typeof Path2D === 'function') {
      ctx.fill(new Path2D(option.path));
    } else {
      // Navegadores muy antiguos sin Path2D: al menos no romper el material
      ctx.fillRect(8, 8, 84, 84);
    }
    ctx.restore();

    const texture = new THREE.CanvasTexture(canvas);
    texture.name = `cti-video-mask-${mask}`;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  } catch (error) {
    console.warn('[CTI-AR] No se pudo generar la máscara de video:', error);
    return null;
  }
};

const getMaskTexture = (maskValue) => {
  const mask = normalizeVideoMask(maskValue);
  if (mask === 'square') return null;
  if (maskTextureCache.has(mask)) return maskTextureCache.get(mask);

  const texture = createMaskTexture(mask);
  if (texture) maskTextureCache.set(mask, texture);
  return texture;
};

const getEntityMaterial = (entity) => {
  if (!entity) return null;

  const mesh = typeof entity.getObject3D === 'function' ? entity.getObject3D('mesh') : null;
  if (mesh && mesh.material) {
    return Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  }

  const materialComp = entity.components && entity.components.material;
  if (materialComp && materialComp.material) {
    return Array.isArray(materialComp.material) ? materialComp.material[0] : materialComp.material;
  }

  return null;
};

/**
 * Aplica (o quita) el alphaMap de la máscara directamente sobre el material
 * MeshBasicMaterial del shader "flat" de A-Frame. No se usa CSS clip-path:
 * los píxeles fuera de la forma se descartan en el shader WebGL.
 *
 * alphaTest se actualiza a través del componente material de A-Frame (no
 * solo en la instancia Three.js): el componente reescribe
 * material.alphaTest con su `data.alphaTest` en cada update (por ejemplo al
 * cambiar repeat/offset) y lo dejaría en 0.
 */
const applyMaskToMaterial = (entity, mask) => {
  const texture = getMaskTexture(mask);
  const desiredAlphaTest = texture ? MASK_ALPHA_TEST : 0;

  const materialComp = entity.components && entity.components.material;
  const materialData = materialComp && materialComp.data;
  if (!materialData || materialData.alphaTest !== desiredAlphaTest) {
    // Si el componente aún no existe, setAttribute deja el valor en cola
    // para que A-Frame lo aplique al inicializar el material.
    entity.setAttribute('material', 'alphaTest', desiredAlphaTest);
  }

  const material = getEntityMaterial(entity);
  if (!material) return false;

  if (texture) {
    if (material.alphaMap !== texture) {
      material.alphaMap = texture;
      material.needsUpdate = true;
    }
    if (material.alphaTest !== MASK_ALPHA_TEST) material.alphaTest = MASK_ALPHA_TEST;
  } else {
    if (material.alphaMap) {
      material.alphaMap = null;
      material.needsUpdate = true;
    }
    if (material.alphaTest) material.alphaTest = 0;
  }

  return true;
};

// Si la entidad aún no tiene malla/material (A-Frame lo crea de forma
// asíncrona al montar la escena), reintenta cuando esté listo.
const ensureMaskBinding = (entity) => {
  if (entity.__ctiMaskBound) return;
  entity.__ctiMaskBound = true;

  const reapply = () => {
    const mask = normalizeVideoMask(entity.__ctiVideoMask);
    applyMaskToMaterial(entity, mask);
  };

  entity.addEventListener('object3dset', reapply);
  entity.addEventListener('loaded', reapply, { once: true });
  entity.addEventListener('materialtextureloaded', reapply);
};

const applyVideoMask = (entity, el) => {
  if (!entity) return;

  const mask = normalizeVideoMask(el && el.mask);
  entity.__ctiVideoMask = mask;

  if (!applyMaskToMaterial(entity, mask)) {
    ensureMaskBinding(entity);
  }
};

/**
 * Aplica el ajuste de textura, el zoom y (en videos) la máscara y el recorte
 * manual a una entidad con textura de imagen/video.
 *
 * Imágenes:
 * - fitMode 'stretch': la textura se estira a la geometría.
 * - fitMode 'cover': recorta la textura para llenar la geometría sin deformar.
 * - cropZoom: zoom de recorte centrado (1 = sin zoom).
 *
 * Videos (Pure Crop / Cover Mode):
 * - Ignora fitMode y aplica siempre "cover": calcula un primer encuadre que
 *   cubre todo el plano manteniendo la proporción original del video.
 * - Los sliders de recorte (top/bottom/left/right, fracción 0..1) definen una
 *   ventana sobre ese encuadre cover. La ventana se escala de forma UNIFORME
 *   (cropScale = min(anchoVisible, altoVisible)) para que repeatX/repeatY
 *   conserven siempre la relación de aspecto del plano: el video nunca se
 *   estira ni se deforma; solo se hace zoom y se desplaza (paneo).
 * - cropZoom añade un zoom uniforme adicional alrededor del centro de la
 *   ventana recortada.
 * - mask: square | circle | heart | star (alphaMap en WebGL).
 *
 * En UV, v = 1 corresponde al borde superior del plano, por lo que "top"
 * recorta la parte superior del encuadre y "bottom" la inferior.
 *
 * @param {HTMLElement} entity Entidad A-Frame (a-plane / a-video)
 * @param {object} el Elemento del store (width, height, fitMode, cropZoom, mask, crop...)
 * @param {HTMLImageElement|HTMLVideoElement} asset Asset nativo con la fuente
 */
export function applyMediaTextureTransform(entity, el, asset) {
  const isVideo = Boolean(el && el.type === 'video');
  const zoom = Math.max(1, Number(el.cropZoom) || 1);
  const sourceWidth = asset.videoWidth || asset.naturalWidth || 0;
  const sourceHeight = asset.videoHeight || asset.naturalHeight || 0;
  const geometryWidth = Number(el.width) || 1;
  const geometryHeight = Number(el.height) || 1;

  let repeatX = 1;
  let repeatY = 1;
  let offsetX = 0;
  let offsetY = 0;

  if (isVideo) {
    // --- Pure Crop / Cover Mode -------------------------------------------
    // 1) Encuadre base "cover": fracción del video que cubre todo el plano
    //    sin deformarlo (al menos una de las dos fracciones es 1).
    let coverX = 1;
    let coverY = 1;
    if (sourceWidth > 0 && sourceHeight > 0 && geometryWidth > 0 && geometryHeight > 0) {
      const sourceAspect = sourceWidth / sourceHeight;
      const geometryAspect = geometryWidth / geometryHeight;
      coverX = Math.min(1, geometryAspect / sourceAspect);
      coverY = Math.min(1, sourceAspect / geometryAspect);
    }

    const baseOffsetX = (1 - coverX) / 2;
    const baseOffsetY = (1 - coverY) / 2;

    // 2) Ventana de recorte sobre el encuadre cover normalizado.
    const crop = normalizeVideoCrop(el);
    const visibleWidth = Math.max(0, 1 - crop.left - crop.right);
    const visibleHeight = Math.max(0, 1 - crop.top - crop.bottom);

    // Factor único (uniforme) para ambos ejes: mantiene la relación de
    // aspecto del plano y evita cualquier estiramiento. Nunca se limita
    // repeatX y repeatY de forma independiente.
    const cropScale = Math.max(0.01, Math.min(visibleWidth, visibleHeight));

    // Centro de la ventana restante en coordenadas 0..1 del encuadre cover.
    const centerU = (crop.left + (1 - crop.right)) / 2;
    const centerV = (crop.bottom + (1 - crop.top)) / 2;

    // 3) Zoom uniforme (recorte + cropZoom) alrededor de ese centro.
    const windowWidth = (cropScale * coverX) / zoom;
    const windowHeight = (cropScale * coverY) / zoom;

    repeatX = windowWidth;
    repeatY = windowHeight;

    const centerOffsetX = baseOffsetX + centerU * coverX;
    const centerOffsetY = baseOffsetY + centerV * coverY;

    offsetX = centerOffsetX - repeatX / 2;
    offsetY = centerOffsetY - repeatY / 2;

    // Seguridad numérica: la ventana siempre queda dentro del video. Se
    // limitan los offsets (no los repeat) para no alterar la proporción.
    offsetX = Math.min(
      baseOffsetX + coverX - repeatX,
      Math.max(baseOffsetX, offsetX)
    );
    offsetY = Math.min(
      baseOffsetY + coverY - repeatY,
      Math.max(baseOffsetY, offsetY)
    );

    applyVideoMask(entity, el);
  } else {
    // --- Imágenes: stretch / cover configurables --------------------------
    const mode = el.fitMode || 'stretch';

    if (mode === 'cover' && sourceWidth && sourceHeight) {
      const sourceAspect = sourceWidth / sourceHeight;
      const geometryAspect = geometryWidth / geometryHeight;

      if (geometryAspect > sourceAspect) {
        repeatY = sourceAspect / geometryAspect;
      } else {
        repeatX = geometryAspect / sourceAspect;
      }
    }

    // Zoom de recorte centrado
    repeatX = Math.min(1, Math.max(0.01, repeatX / zoom));
    repeatY = Math.min(1, Math.max(0.01, repeatY / zoom));

    offsetX = (1 - repeatX) / 2;
    offsetY = (1 - repeatY) / 2;
  }

  entity.setAttribute('material', 'repeat', `${repeatX} ${repeatY}`);
  entity.setAttribute('material', 'offset', `${offsetX} ${offsetY}`);
}
