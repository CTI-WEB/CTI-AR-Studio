/**
 * Componente A-Frame `cti-gltf-anim`:
 * reproduce las animaciones embebidas en un modelo glTF/GLB cargado por el
 * componente nativo `gltf-model` de A-Frame 1.6 (que NO las reproduce por sí
 * solo; eso lo hace `animation-mixer` de aframe-extras, que no está cargado).
 *
 * A-Frame asigna `gltfModel.animations` al objeto `model` y emite
 * `model-loaded` con `{ model }`. Aquí creamos un THREE.AnimationMixer sobre
 * ese modelo y reproducimos su primer clip de animación (en bucle). El atributo
 * booleano del componente permite pausar/reanudar sin recargar el modelo:
 *   - Editor: activo solo en Modo Preview (y si el elemento lo permite).
 *   - Player: activo siempre (salvo que el elemento lo desactive).
 */

export const MODEL_ANIM_COMPONENT = 'cti-gltf-anim';

/**
 * Tamaño máximo (en unidades de escena) al que se ajusta un modelo al
 * cargarlo. Los GLB se exportan en escalas muy distintas (cm, mm, metros:
 * el Flamingo de ejemplo mide ~350 unidades); sin este ajuste un modelo podría
 * quedar fuera de cámara o envolver al usuario en AR. La escala del elemento
 * (gizmo/Inspector) se sigue aplicando encima desde la entidad raíz.
 */
export const MODEL_FIT_MAX_DIM = 1;

/**
 * Escala y centra un modelo recién cargado para que su caja envolvente mida
 * como máximo `MODEL_FIT_MAX_DIM` y su centro coincida con el origen de la
 * entidad (el gizmo queda en el centro del modelo). Solo se aplica una vez por
 * objeto de modelo (marca `__ctiFitted`), de modo que no pisa cambios
 * posteriores ni se vuelve a aplicar en cada sincronización.
 *
 * @param {THREE.Object3D} model
 * @returns {boolean} true si se ajustó
 */
export function fitModelToUnitSize(model) {
  if (!model || model.__ctiFitted) return false;
  const THREE = window.THREE;
  if (!THREE || typeof THREE.Box3 !== 'function') return false;

  model.__ctiFitted = true;

  try {
    // Caja en el espacio local del padre (la entidad visual), no en mundo:
    // así la escala/posición actual de la entidad no altera el cálculo.
    model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) return false;

    const parent = model.parent;
    if (parent && parent.matrixWorld) {
      box.applyMatrix4(new THREE.Matrix4().copy(parent.matrixWorld).invert());
    }

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(maxDim) || maxDim <= 0) return false;

    const factor = MODEL_FIT_MAX_DIM / maxDim;
    model.scale.multiplyScalar(factor);
    // Tras escalar, el centro de la caja se mueve a factor*(center - pos):
    // recolocar la posición para que vuelva a quedar en el origen.
    model.position.copy(model.position).sub(center).multiplyScalar(factor);
    model.updateMatrixWorld(true);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * Libera geometrías, materiales, texturas y esqueletos de un modelo GLTF.
 * Se llama cuando el modelo se reemplaza o la entidad se elimina.
 */
const disposeObject3D = (root) => {
  if (!root || typeof root.traverse !== 'function') return;

  const materials = new Set();

  root.traverse((obj) => {
    if (obj.geometry && typeof obj.geometry.dispose === 'function') {
      try { obj.geometry.dispose(); } catch (error) { /* noop */ }
    }

    if (obj.isSkinnedMesh && obj.skeleton && typeof obj.skeleton.dispose === 'function') {
      try { obj.skeleton.dispose(); } catch (error) { /* noop */ }
    }

    const list = Array.isArray(obj.material)
      ? obj.material
      : (obj.material ? [obj.material] : []);
    list.forEach((material) => { if (material) materials.add(material); });
  });

  materials.forEach((material) => {
    try {
      Object.keys(material).forEach((key) => {
        const value = material[key];
        if (value && value.isTexture && typeof value.dispose === 'function') {
          value.dispose();
        }
      });
      if (material.uniforms && typeof material.uniforms === 'object') {
        Object.values(material.uniforms).forEach((uniform) => {
          const value = uniform && uniform.value;
          if (value && value.isTexture && typeof value.dispose === 'function') {
            value.dispose();
          }
        });
      }
    } catch (error) { /* noop */ }

    try { material.dispose(); } catch (error) { /* noop */ }
  });
};

const componentDefinition = {
  // Atributo de una sola propiedad: true = reproducir, false = pausar.
  schema: { default: false },

  init() {
    this.mixer = null;
    this.actions = [];
    this.model = null;

    this.onModelLoaded = this.onModelLoaded.bind(this);
    this.el.addEventListener('model-loaded', this.onModelLoaded);

    // Si el modelo ya estaba cargado antes de inicializar el componente.
    this.setupFromElement();
  },

  update() {
    if (!this.mixer) this.setupFromElement();
    this.syncPlayback();
  },

  setupFromElement() {
    const model = typeof this.el.getObject3D === 'function'
      ? this.el.getObject3D('mesh')
      : null;
    if (model) this.setup(model);
  },

  onModelLoaded(event) {
    const model = (event && event.detail && event.detail.model)
      || (typeof this.el.getObject3D === 'function' ? this.el.getObject3D('mesh') : null);
    this.setup(model);
    this.syncPlayback();
  },

  /**
   * Crea el mixer para `model` si aún no existe. Si el modelo cambió (nueva
   * URL en gltf-model), libera el anterior antes de montar el nuevo.
   */
  setup(model) {
    if (!model || typeof model !== 'object') return;

    const THREE = window.THREE;
    if (!THREE || typeof THREE.AnimationMixer !== 'function') return;

    if (this.model === model) return;

    // Modelo anterior (si lo había): detener y liberar sus recursos GPU.
    this.teardownMixer(true);

    this.model = model;

    // Normaliza tamaño/centro una sola vez por modelo cargado.
    fitModelToUnitSize(model);

    const clips = Array.isArray(model.animations) ? model.animations : [];
    if (!clips.length) return;

    // Se reproduce el primer clip en bucle (misma convención que el
    // animation-mixer de aframe-extras). Lanzar todos los clips a la vez haría
    // que sus tracks se pisaran (p. ej. RobotExpressive trae 14: Dance, Death,
    // Jump…). La propiedad del componente permite pausar/reanudar.
    const mixer = new THREE.AnimationMixer(model);
    const action = mixer.clipAction(clips[0]);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = false;
    action.play();
    action.paused = !this.data;
    this.actions = [action];
    this.mixer = mixer;

    // En mallas con skinning/morph targets el bounding sphere no se actualiza
    // con la animación y Three las descarta por frustum culling: desactivarlo.
    model.traverse((obj) => {
      if (obj && (obj.isSkinnedMesh || (obj.isMesh && obj.morphTargetInfluences))) {
        obj.frustumCulled = false;
      }
    });
  },

  syncPlayback() {
    if (!this.actions || !this.actions.length) return;
    const paused = !this.data;
    this.actions.forEach((action) => {
      if (action.paused !== paused) action.paused = paused;
    });
  },

  tick(time, delta) {
    if (!this.data || !this.mixer) return;
    const ms = Number(delta);
    if (!Number.isFinite(ms) || ms <= 0) return;
    // Evita saltos grandes al volver de una pestaña en segundo plano.
    this.mixer.update(Math.min(ms, 100) / 1000);
  },

  teardownMixer(disposeModel = false) {
    if (this.mixer) {
      try { this.mixer.stopAllAction(); } catch (error) { /* noop */ }
      if (this.model) {
        try { this.mixer.uncacheRoot(this.model); } catch (error) { /* noop */ }
      }
      this.mixer = null;
    }
    this.actions = [];

    if (disposeModel && this.model) {
      disposeObject3D(this.model);
      this.model = null;
    }
  },

  // Lo llama cleanupAnimationTree antes de retirar la entidad de la escena.
  teardown() {
    this.teardownMixer(true);
  },

  remove() {
    if (this.el && typeof this.el.removeEventListener === 'function') {
      this.el.removeEventListener('model-loaded', this.onModelLoaded);
    }
    this.teardown();
  }
};

/**
 * Registra el componente `cti-gltf-anim` una sola vez.
 * Debe llamarse después de cargar aframe.min.js.
 */
export function ensureModelAnimationComponent() {
  const AFRAME = window.AFRAME;
  if (!AFRAME) return false;
  if (AFRAME.components && AFRAME.components[MODEL_ANIM_COMPONENT]) return true;

  AFRAME.registerComponent(MODEL_ANIM_COMPONENT, componentDefinition);
  return true;
}

ensureModelAnimationComponent();

/**
 * Activa o pausa las animaciones embebidas de una entidad `<a-gltf-model>`.
 * Mantiene el componente montado en ambos estados para poder reanudar sin
 * recargar el modelo.
 *
 * @param {HTMLElement} entity Entidad visual del modelo (a-gltf-model)
 * @param {boolean} enabled
 */
export function applyModelAnimation(entity, enabled) {
  if (!entity) return;
  const active = Boolean(enabled);

  // Si el componente ya existe con el mismo estado no se toca el atributo
  // (evita updates innecesarios en cada sincronización de la escena).
  if (
    entity.__ctiModelAnimActive === active
    && entity.components
    && entity.components[MODEL_ANIM_COMPONENT]
  ) {
    return;
  }

  entity.__ctiModelAnimActive = active;
  entity.setAttribute(MODEL_ANIM_COMPONENT, active);
}
