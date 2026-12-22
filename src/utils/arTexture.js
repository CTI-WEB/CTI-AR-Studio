import {
  getVideoMaskOption,
  normalizeVideoCrop,
  normalizeVideoMask
} from '@utils/videoMasks';

const MASK_TEXTURE_SIZE = 256;
const MASK_ALPHA_TEST = 0.5;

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
 * Aplica el modo de ajuste, el zoom y (en videos) la máscara y el recorte
 * manual a una entidad con textura de imagen/video.
 * - fitMode 'stretch': la textura se estira a la geometría.
 * - fitMode 'cover': recorta la textura para llenar la geometría sin deformar.
 * - cropZoom: zoom de recorte centrado (1 = sin zoom).
 * - mask (solo video): square | circle | heart | star (alphaMap en WebGL).
 * - cropTop/cropBottom/cropLeft/cropRight (solo video): fracción 0..1 que se
 *   recorta de cada borde del área visible mediante repeat/offset (UV).
 *
 * @param {HTMLElement} entity Entidad A-Frame (a-plane / a-video)
 * @param {object} el Elemento del store (width, height, fitMode, cropZoom, mask, crop...)
 * @param {HTMLImageElement|HTMLVideoElement} asset Asset nativo con la fuente
 */
export function applyMediaTextureTransform(entity, el, asset) {
  const isVideo = Boolean(el && el.type === 'video');
  const zoom = Math.max(1, Number(el.cropZoom) || 1);
  const mode = el.fitMode || 'stretch';
  const sourceWidth = asset.videoWidth || asset.naturalWidth || 0;
  const sourceHeight = asset.videoHeight || asset.naturalHeight || 0;

  let repeatX = 1;
  let repeatY = 1;

  // Modo cover: calcula qué parte de la textura debe verse para llenar la geometría
  if (mode === 'cover' && sourceWidth && sourceHeight) {
    const sourceAspect = sourceWidth / sourceHeight;
    const geometryAspect = (Number(el.width) || 1) / (Number(el.height) || 1);

    if (geometryAspect > sourceAspect) {
      repeatY = sourceAspect / geometryAspect;
    } else {
      repeatX = geometryAspect / sourceAspect;
    }
  }

  // Zoom de recorte centrado
  repeatX = Math.min(1, Math.max(0.01, repeatX / zoom));
  repeatY = Math.min(1, Math.max(0.01, repeatY / zoom));

  let offsetX = (1 - repeatX) / 2;
  let offsetY = (1 - repeatY) / 2;

  if (isVideo) {
    const crop = normalizeVideoCrop(el);

    // El recorte manual actúa sobre el área visible (tras cover/zoom):
    // - left/right recortan el ancho visible desde cada lado.
    // - top/bottom recortan el alto visible. En UV, v = 1 es el borde
    //   superior de la textura (la imagen se sube volteada con flipY), por
    //   eso "top" reduce el límite superior y "bottom" desplaza el offset Y.
    const visibleWidth = Math.max(0.01, 1 - crop.left - crop.right);
    const visibleHeight = Math.max(0.01, 1 - crop.top - crop.bottom);

    offsetX += repeatX * crop.left;
    offsetY += repeatY * crop.bottom;
    repeatX *= visibleWidth;
    repeatY *= visibleHeight;

    applyVideoMask(entity, el);
  }

  repeatX = Math.min(1, Math.max(0.01, repeatX));
  repeatY = Math.min(1, Math.max(0.01, repeatY));

  entity.setAttribute('material', 'repeat', `${repeatX} ${repeatY}`);
  entity.setAttribute('material', 'offset', `${offsetX} ${offsetY}`);
}
