/**
 * Aplica el modo de ajuste y el recorte a una entidad con textura de imagen/video.
 * - fitMode 'stretch': la textura se estira a la geometría.
 * - fitMode 'cover': recorta la textura para llenar la geometría sin deformar.
 * - cropZoom: zoom de recorte centrado (1 = sin zoom).
 *
 * @param {HTMLElement} entity Entidad A-Frame (a-plane / a-video)
 * @param {object} el Elemento del store (width, height, fitMode, cropZoom)
 * @param {HTMLImageElement|HTMLVideoElement} asset Asset nativo con la fuente
 */
export function applyMediaTextureTransform(entity, el, asset) {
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

  entity.setAttribute('material', 'repeat', `${repeatX} ${repeatY}`);
  entity.setAttribute('material', 'offset', `${(1 - repeatX) / 2} ${(1 - repeatY) / 2}`);
}
