/**
 * Hace que los textos A-Frame (`a-text`) sean seleccionables con el raycaster.
 *
 * El componente `text` de A-Frame usa una geometría SDF (three-bmfont-text)
 * cuyo atributo `position` es 2D (itemSize = 2: solo x/y). El `Mesh.raycast`
 * de Three.js lee x/y/z con `itemSize` 3, por lo que nunca intersecta el texto
 * y un clic sobre él en la escena no selecciona nada.
 *
 * Instalamos un `raycast` propio que intersecta el rayo contra el plano local
 * z = 0 de la malla y comprueba que el impacto cae dentro de los límites x/y
 * reales de la geometría actual. Al leer la geometría en cada llamada, sigue
 * funcionando cuando cambia el texto, la fuente, la escala o la rotación.
 */

const PATCH_FLAG = '__ctiTextRaycastPatched';
const BOUND_FLAG = '__ctiTextRaycastBound';

let temps = null;

const getTemps = (THREE) => {
  if (!temps) {
    temps = {
      inverse: new THREE.Matrix4(),
      localRay: new THREE.Ray(),
      localPoint: new THREE.Vector3(),
      worldPoint: new THREE.Vector3()
    };
  }
  return temps;
};

const getBounds = (position) => {
  const array = position.array;
  const itemSize = position.itemSize || 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < position.count; i += 1) {
    const x = array[i * itemSize];
    const y = array[i * itemSize + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  // La geometría SDF se actualiza con cada cambio de texto/fuente/estilo y
  // tiene muy pocos vértices: recalcular los límites es barato y siempre
  // refleja el contenido actual.
  return { minX, maxX, minY, maxY };
};

function raycastTextMesh(raycaster, intersects) {
  const THREE = window.THREE;
  const geometry = this.geometry;
  if (!THREE || !geometry || !geometry.attributes) return;
  if (this.visible === false) return;

  for (let parent = this.parent; parent; parent = parent.parent) {
    if (parent.visible === false) return;
  }

  const position = geometry.attributes.position;
  if (!position || position.count < 3) return;

  const matrixWorld = this.matrixWorld;
  if (!matrixWorld) return;

  const { inverse, localRay, localPoint, worldPoint } = getTemps(THREE);

  inverse.copy(matrixWorld).invert();
  localRay.copy(raycaster.ray).applyMatrix4(inverse);

  const dirZ = localRay.direction.z;
  if (Math.abs(dirZ) < 1e-8) return;

  const t = -localRay.origin.z / dirZ;
  if (!Number.isFinite(t) || t < 0) return;

  const hitX = localRay.origin.x + localRay.direction.x * t;
  const hitY = localRay.origin.y + localRay.direction.y * t;

  const bounds = getBounds(position);
  if (!Number.isFinite(bounds.minX)) return;
  if (hitX < bounds.minX || hitX > bounds.maxX || hitY < bounds.minY || hitY > bounds.maxY) {
    return;
  }

  localPoint.set(hitX, hitY, 0);
  worldPoint.copy(localPoint).applyMatrix4(matrixWorld);

  const distance = raycaster.ray.origin.distanceTo(worldPoint);
  if (distance < raycaster.near || distance > raycaster.far) return;

  intersects.push({
    distance,
    point: worldPoint.clone(),
    object: this,
    uv: null,
    face: null,
    faceIndex: null,
    barycoord: null
  });
}

const patchTextMesh = (mesh) => {
  if (!mesh || mesh[PATCH_FLAG]) return;
  mesh[PATCH_FLAG] = true;
  mesh.raycast = raycastTextMesh;
};

/**
 * Prepara un `a-text` para que su malla sea intersectable.
 * Se engancha a `textfontset` porque el componente crea la malla de forma
 * asíncrona al terminar de cargar la fuente.
 */
export function ensureTextRaycastable(textEl) {
  if (!textEl) return;

  if (!textEl[BOUND_FLAG]) {
    textEl[BOUND_FLAG] = true;
    textEl.addEventListener('textfontset', () => {
      if (typeof textEl.getObject3D === 'function') {
        patchTextMesh(textEl.getObject3D('text'));
      }
    });
  }

  if (typeof textEl.getObject3D === 'function') {
    patchTextMesh(textEl.getObject3D('text'));
  }
}
