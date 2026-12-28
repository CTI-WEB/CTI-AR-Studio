import {
  CSS_EFFECT_CLASSES,
  normalizeCssEffect,
  normalizeAnimation,
  buildNativeAnimationAttribute
} from './animationConfig';
import { ensureLottieComponent } from './aframeLottie';

// El componente de animación de modelos 3D se carga de forma diferida: solo
// se descarga su chunk cuando hay un modelo que animar.
const MODEL_ANIM_COMPONENT = 'cti-gltf-anim';
let modelAnimationModule = null;
let modelAnimationModulePromise = null;

const loadModelAnimationModule = () => {
  if (modelAnimationModule) return Promise.resolve(modelAnimationModule);
  if (!modelAnimationModulePromise) {
    modelAnimationModulePromise = import('./aframeModelAnimation')
      .then((module) => {
        modelAnimationModule = module;
        return module;
      })
      .catch((error) => {
        modelAnimationModulePromise = null;
        throw error;
      });
  }
  return modelAnimationModulePromise;
};

/**
 * Animaciones de escena A-Frame (CSS + nativas + Lottie).
 *
 * Cada elemento del editor/player se monta como:
 *
 *   root (a-entity, .cti-element-root, .editable en el editor)
 *     └─ nativeLayer (a-entity, atributo nativo `animation` de A-Frame)
 *          └─ cssLayer (a-entity, componente `cti-css-anim`)
 *               └─ visual (a-box / a-text / a-plane / a-video / cti-lottie)
 *
 * - root conserva la transformación base (store + gizmo).
 * - nativeLayer ejecuta la animación nativa A-Frame (property/to/dur/loop).
 * - cssLayer traduce el transform/opacity de las clases CSS `.anim-*`
 *   (aplicadas al root) al object3D y a la opacidad de los materiales.
 * Así las tres capas se componen sin pelearse con el gizmo ni con el store.
 */

const CSS_ANIM_COMPONENT = 'cti-css-anim';

const parseTransform = (value) => {
  const result = { sx: 1, sy: 1, tx: 0, ty: 0 };
  if (!value || value === 'none') return result;

  const matrix3d = value.match(/^matrix3d\((.+)\)$/);
  if (matrix3d) {
    const p = matrix3d[1].split(',').map(Number);
    if (p.length === 16 && p.every(Number.isFinite)) {
      result.sx = p[0];
      result.sy = p[5];
      result.tx = p[12];
      result.ty = p[13];
    }
    return result;
  }

  const matrix = value.match(/^matrix\((.+)\)$/);
  if (matrix) {
    const p = matrix[1].split(',').map(Number);
    if (p.length === 6 && p.every(Number.isFinite)) {
      result.sx = p[0];
      result.sy = p[3];
      result.tx = p[4];
      result.ty = p[5];
    }
  }
  return result;
};

const sanitizeScale = (value) => (
  Number.isFinite(value) && Math.abs(value) > 1e-6 ? value : 1
);

// Extrae el radio (px) de `filter: blur(...)` del estilo calculado.
const parseBlur = (value) => {
  if (typeof value !== 'string' || value === 'none') return 0;
  const match = value.match(/blur\(\s*(-?\d*\.?\d+)px\s*\)/);
  if (!match) return 0;
  const blur = parseFloat(match[1]);
  if (!Number.isFinite(blur) || blur <= 0) return 0;
  return Math.min(blur, 24);
};

// El shader MSDF/SDF de A-Frame no trae blur propio. Para el efecto Blur se
// inyecta un muestreo de 5x5 taps alrededor de vUV en el material del texto.
const TEXT_BLUR_SAMPLE_LINE = 'vec3 sampleColor = texture(map, vUV).rgb;';
const TEXT_BLUR_SHADER_BLOCK = `vec3 sampleColor = vec3(0.0);
  if (ctiBlur > 0.0001) {
    float ctiStep = ctiBlur * 0.0022;
    for (int ctiY = -2; ctiY <= 2; ctiY++) {
      for (int ctiX = -2; ctiX <= 2; ctiX++) {
        vec2 ctiOffset = vec2(float(ctiX), float(ctiY)) * ctiStep;
        sampleColor += texture(map, vUV + ctiOffset).rgb;
      }
    }
    sampleColor /= 25.0;
  } else {
    sampleColor = texture(map, vUV).rgb;
  }`;

const patchTextMaterialForBlur = (material) => {
  if (!material || !material.isShaderMaterial || !material.uniforms) return false;
  if (material.userData && material.userData.ctiBlurPatched) return true;

  const fragment = material.fragmentShader;
  if (
    typeof fragment !== 'string'
    || !fragment.includes('uniform vec3 color;')
    || !fragment.includes(TEXT_BLUR_SAMPLE_LINE)
  ) {
    return false;
  }

  material.uniforms.ctiBlur = { value: 0 };
  material.fragmentShader = fragment
    .replace('uniform vec3 color;', 'uniform vec3 color;\nuniform float ctiBlur;')
    .replace(TEXT_BLUR_SAMPLE_LINE, TEXT_BLUR_SHADER_BLOCK);
  material.userData = material.userData || {};
  material.userData.ctiBlurPatched = true;
  material.needsUpdate = true;
  return true;
};

const cssAnimComponentDefinition = {
  // Componente de una sola propiedad: this.data es el booleano activo.
  schema: { default: false },

  init() {
    this.touched = new Map();
    this.touchedBlur = new Set();
    this.appliedTransform = false;
  },

  update() {
    if (!this.data) this.restore();
  },

  tick() {
    if (!this.data) return;

    const root = this.el.closest && this.el.closest('.cti-element-root');
    const hasEffectClass = root && root.classList && CSS_EFFECT_CLASSES.some(
      (className) => root.classList.contains(className)
    );

    if (!hasEffectClass) {
      this.restore();
      return;
    }

    const style = window.getComputedStyle(root);
    const { sx, sy, tx, ty } = parseTransform(style.transform);
    this.applyTransform(sx, sy, tx, ty);

    const rawOpacity = parseFloat(style.opacity);
    const alpha = Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(1, rawOpacity))
      : 1;
    this.applyOpacity(alpha);

    // `filter: blur(...)` de la animación CSS se traslada al shader del texto.
    const blur = parseBlur(style.filter);
    this.applyBlur(blur);
  },

  applyTransform(sx, sy, tx, ty) {
    const obj = this.el.object3D;
    if (!obj) return;

    const x = Number.isFinite(tx) ? tx / 100 : 0;
    // CSS +Y apunta hacia abajo; en la escena 3D +Y apunta hacia arriba.
    const y = Number.isFinite(ty) ? -ty / 100 : 0;

    obj.position.set(x, y, 0);
    obj.scale.set(sanitizeScale(sx), sanitizeScale(sy), 1);
    this.appliedTransform = true;
  },

  applyOpacity(alpha) {
    const rootObj = this.el.object3D;
    if (!rootObj) return;

    const meshes = [];
    rootObj.traverse((obj) => {
      if (obj.isMesh && obj.material) meshes.push(obj);
    });

    meshes.forEach((mesh) => {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      materials.forEach((material) => {
        if (!material) return;

        let base = this.touched.get(material);
        if (!base) {
          // Los shaders SDF/MSDF de texto no leen `material.opacity`, sino
          // el uniform `opacity`; se guarda también su valor base.
          const opacityUniform = material.uniforms && material.uniforms.opacity;
          const uniformOpacity = opacityUniform && Number.isFinite(opacityUniform.value)
            ? opacityUniform.value
            : null;
          base = { opacity: material.opacity, transparent: material.transparent, uniformOpacity };
          this.touched.set(material, base);
        }

        const targetOpacity = base.opacity * alpha;
        const targetTransparent = alpha < 0.999 ? true : base.transparent;

        if (Number.isFinite(targetOpacity) && Math.abs(material.opacity - targetOpacity) > 1e-4) {
          material.opacity = targetOpacity;
        }
        if (base.uniformOpacity !== null) {
          const opacityUniform = material.uniforms && material.uniforms.opacity;
          const targetUniform = base.uniformOpacity * alpha;
          if (opacityUniform && Math.abs(opacityUniform.value - targetUniform) > 1e-4) {
            opacityUniform.value = targetUniform;
          }
        }
        if (material.transparent !== targetTransparent) {
          material.transparent = targetTransparent;
          material.needsUpdate = true;
        }
      });
    });
  },

  applyBlur(blurPx) {
    const blur = Number.isFinite(blurPx) && blurPx > 0 ? blurPx : 0;

    // Al terminar/retirar el efecto, devolver a 0 los materiales ya parcheados.
    this.touchedBlur.forEach((material) => {
      const uniform = material && material.uniforms && material.uniforms.ctiBlur;
      if (uniform && Math.abs(uniform.value - blur) > 1e-3) uniform.value = blur;
    });
    if (blur <= 0) return;

    const rootObj = this.el.object3D;
    if (!rootObj) return;

    rootObj.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      materials.forEach((material) => {
        if (!patchTextMaterialForBlur(material)) return;
        this.touchedBlur.add(material);
        const uniform = material.uniforms && material.uniforms.ctiBlur;
        if (uniform && Math.abs(uniform.value - blur) > 1e-3) uniform.value = blur;
      });
    });
  },

  restore() {
    this.touched.forEach((base, material) => {
      try {
        if (Math.abs(material.opacity - base.opacity) > 1e-6) {
          material.opacity = base.opacity;
        }
        if (base.uniformOpacity !== null) {
          const opacityUniform = material.uniforms && material.uniforms.opacity;
          if (opacityUniform && Math.abs(opacityUniform.value - base.uniformOpacity) > 1e-6) {
            opacityUniform.value = base.uniformOpacity;
          }
        }
        if (material.transparent !== base.transparent) {
          material.transparent = base.transparent;
          material.needsUpdate = true;
        }
      } catch (error) {
        // Material ya liberado
      }
    });
    this.touched.clear();

    this.touchedBlur.forEach((material) => {
      try {
        const uniform = material && material.uniforms && material.uniforms.ctiBlur;
        if (uniform) uniform.value = 0;
      } catch (error) {
        // Material ya liberado
      }
    });

    if (this.appliedTransform) {
      const obj = this.el.object3D;
      if (obj) {
        obj.position.set(0, 0, 0);
        obj.scale.set(1, 1, 1);
      }
      this.appliedTransform = false;
    }
  },

  teardown() {
    this.restore();
  },

  remove() {
    this.restore();
  }
};

const ensureCssAnimComponent = () => {
  const AFRAME = window.AFRAME;
  if (!AFRAME) return false;
  if (AFRAME.components && AFRAME.components[CSS_ANIM_COMPONENT]) return true;

  AFRAME.registerComponent(CSS_ANIM_COMPONENT, cssAnimComponentDefinition);
  return true;
};

/**
 * Registra los componentes de animación ligeros (CSS y Lottie) una sola vez.
 */
export function ensureAnimationComponents() {
  ensureCssAnimComponent();
  ensureLottieComponent();
  return true;
}

ensureAnimationComponents();

/**
 * Carga y registra de forma diferida el componente `cti-gltf-anim`.
 * @returns {Promise<boolean>}
 */
export function ensureModelAnimationComponent() {
  return loadModelAnimationModule()
    .then((module) => module.ensureModelAnimationComponent())
    .catch((error) => {
      console.warn('[CTI-AR] No se pudo cargar el componente de animación de modelos 3D:', error);
      return false;
    });
}

/**
 * Construye la jerarquía de capas de animación dentro de `root`.
 * @param {HTMLElement} root Entidad raíz (id del elemento / transform base)
 * @param {HTMLElement} visual Entidad visual (geometría, texto, media o Lottie)
 */
export function createAnimationRig(root, visual) {
  const nativeLayer = document.createElement('a-entity');
  nativeLayer.classList.add('cti-anim-native');

  const cssLayer = document.createElement('a-entity');
  cssLayer.classList.add('cti-anim-css');
  cssLayer.setAttribute(CSS_ANIM_COMPONENT, 'false');

  cssLayer.appendChild(visual);
  nativeLayer.appendChild(cssLayer);
  root.appendChild(nativeLayer);

  return { root, nativeLayer, cssLayer, visual };
}

const resetLayerTransform = (layer) => {
  if (!layer) return;
  layer.setAttribute('position', '0 0 0');
  layer.setAttribute('rotation', '0 0 0');
  layer.setAttribute('scale', '1 1 1');
};

/**
 * Aplica/actualiza la animación nativa A-Frame (atributo `animation`) en la
 * capa nativa del elemento. Solo reescribe el atributo si la configuración
 * cambió, evitando reinicios innecesarios durante el autoguardado.
 *
 * @param {HTMLElement} layer Capa nativa (nativeLayer)
 * @param {object|null} animation Configuración {property,to,dur,loop}
 * @param {boolean} enabled Si las animaciones están activas (Preview/Player)
 */
export function applyNativeAnimation(layer, animation, enabled) {
  if (!layer) return;

  const config = enabled ? normalizeAnimation(animation) : null;
  const sig = config ? JSON.stringify(config) : '';
  if (layer.__ctiAnimSig === sig) return;
  layer.__ctiAnimSig = sig;

  if (!config) {
    if (typeof layer.removeAttribute === 'function') {
      layer.removeAttribute('animation');
    }
    resetLayerTransform(layer);
    return;
  }

  const attribute = buildNativeAnimationAttribute(config);
  if (!attribute) {
    resetLayerTransform(layer);
    return;
  }

  layer.setAttribute('animation', attribute);
}

/**
 * Aplica el efecto CSS al elemento raíz (clase .anim-*) y activa/desactiva
 * el puente `cti-css-anim` que lo traslada a la escena WebGL.
 *
 * @param {HTMLElement} root Entidad raíz del elemento
 * @param {HTMLElement} cssLayer Capa CSS (hija de la capa nativa)
 * @param {string} effect Clase de efecto ('anim-pulse', ...)
 * @param {boolean} enabled Si las animaciones están activas (Preview/Player)
 */
export function applyCssEffect(root, cssLayer, effect, enabled) {
  if (!root) return;

  const target = enabled ? normalizeCssEffect(effect) : '';

  if (root.__ctiCssEffect !== target) {
    CSS_EFFECT_CLASSES.forEach((className) => {
      if (className !== target) root.classList.remove(className);
    });
    if (target) root.classList.add(target);
    root.__ctiCssEffect = target;
  }

  if (!cssLayer) return;
  const active = Boolean(target);
  if (cssLayer.__ctiCssActive !== active) {
    cssLayer.setAttribute(CSS_ANIM_COMPONENT, active ? 'true' : 'false');
    cssLayer.__ctiCssActive = active;
  }
}

/**
 * Limpia los componentes de animación de un árbol de entidades antes de
 * eliminarlo del DOM (Lottie destruye su animación y su host offscreen,
 * CSS restaura transforms/materiales). Idempotente.
 */
export function cleanupAnimationTree(root) {
  if (!root) return;

  const nodes = [root];
  if (typeof root.querySelectorAll === 'function') {
    nodes.push(...root.querySelectorAll('*'));
  }

  nodes.forEach((node) => {
    const components = node.components;
    if (!components) return;

    const lottie = components['cti-lottie'];
    if (lottie && typeof lottie.teardown === 'function') {
      try { lottie.teardown(); } catch (error) { /* noop */ }
    }

    const modelAnim = components[MODEL_ANIM_COMPONENT];
    if (modelAnim && typeof modelAnim.teardown === 'function') {
      try { modelAnim.teardown(); } catch (error) { /* noop */ }
    }

    const cssAnim = components[CSS_ANIM_COMPONENT];
    if (cssAnim && typeof cssAnim.teardown === 'function') {
      try { cssAnim.teardown(); } catch (error) { /* noop */ }
    }
  });
}

/**
 * Activa o pausa las animaciones embebidas de un modelo 3D. El módulo
 * `cti-gltf-anim` se descarga de forma diferida la primera vez que se usa.
 *
 * @param {HTMLElement} entity Entidad visual del modelo (a-gltf-model)
 * @param {boolean} enabled
 */
export function applyModelAnimation(entity, enabled) {
  if (!entity) return;

  const active = Boolean(enabled);
  entity.__ctiModelAnimActive = active;

  const applyWithModule = (module) => {
    // El estado o la entidad pudieron cambiar mientras cargaba el chunk.
    if (entity.__ctiModelAnimActive !== active) return;
    if (!entity.isConnected) return;
    module.applyModelAnimation(entity, active);
  };

  if (modelAnimationModule) {
    applyWithModule(modelAnimationModule);
    return;
  }

  loadModelAnimationModule()
    .then(applyWithModule)
    .catch((error) => {
      console.warn('[CTI-AR] No se pudo cargar el componente de animación de modelos 3D:', error);
    });
}
