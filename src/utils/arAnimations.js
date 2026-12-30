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

// Materiales de textura (imágenes PNG/WebP): se reemplaza el muestreo del mapa
// por una media 5x5 cuando `ctiBlur > 0` para que el efecto Blur/Enfocar
// también funcione sobre `a-plane`/`a-image`. Con ctiBlur = 0 el shader vuelve
// a muestrear un único texel, idéntico al material original.
const TEXTURE_BLUR_MAP_FRAGMENT = `#ifdef USE_MAP
  vec4 sampledDiffuseColor = vec4(0.0);
  if (ctiBlur > 0.0001) {
    float ctiStep = ctiBlur * 0.0016;
    for (int ctiY = -2; ctiY <= 2; ctiY++) {
      for (int ctiX = -2; ctiX <= 2; ctiX++) {
        vec2 ctiOffset = vec2(float(ctiX), float(ctiY)) * ctiStep;
        sampledDiffuseColor += texture2D(map, vMapUv + ctiOffset);
      }
    }
    sampledDiffuseColor /= 25.0;
  } else {
    sampledDiffuseColor = texture2D(map, vMapUv);
  }
  #ifdef DECODE_VIDEO_TEXTURE
    sampledDiffuseColor = vec4( mix( pow( sampledDiffuseColor.rgb * 0.9478672986 + vec3( 0.0521327014 ), vec3( 2.4 ) ), sampledDiffuseColor.rgb * 0.0773993808, vec3( lessThanEqual( sampledDiffuseColor.rgb, vec3( 0.04045 ) ) ) ), sampledDiffuseColor.w );
  #endif
  diffuseColor *= sampledDiffuseColor;
#endif`;

const patchTextureMaterialForBlur = (material) => {
  if (!material || material.isShaderMaterial || !material.map) return false;
  material.userData = material.userData || {};
  if (material.userData.ctiBlurPatched) {
    return Boolean(material.userData.ctiBlurUniform);
  }

  const uniform = { value: 0 };
  const previousOnBeforeCompile = material.onBeforeCompile;
  material.userData.ctiBlurPatched = true;
  material.userData.ctiBlurUniform = uniform;

  material.onBeforeCompile = (shader, renderer) => {
    if (typeof previousOnBeforeCompile === 'function') {
      previousOnBeforeCompile.call(material, shader, renderer);
    }
    shader.uniforms.ctiBlur = uniform;
    if (typeof shader.fragmentShader === 'string') {
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform float ctiBlur;\nvoid main() {')
        .replace('#include <map_fragment>', TEXTURE_BLUR_MAP_FRAGMENT);
    }
  };
  material.customProgramCacheKey = () => 'cti-blur-texture';
  material.needsUpdate = true;
  return true;
};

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

    const getBlurUniform = (material) => {
      if (!material) return null;
      if (material.userData && material.userData.ctiBlurUniform) {
        return material.userData.ctiBlurUniform;
      }
      return material.uniforms && material.uniforms.ctiBlur;
    };

    // Al terminar/retirar el efecto, devolver a 0 los materiales ya parcheados.
    this.touchedBlur.forEach((material) => {
      const uniform = getBlurUniform(material);
      if (uniform && Math.abs(uniform.value - blur) > 1e-3) uniform.value = blur;
    });
    if (blur <= 0) return;

    const rootObj = this.el.object3D;
    if (!rootObj) return;

    // El blur de texturas (imágenes) solo se aplica a elementos de imagen para
    // no encarecer el shader de videos/Lottie/modelos.
    const rootEl = this.el.closest && this.el.closest('.cti-element-root');
    const isImageElement = Boolean(rootEl && rootEl.dataset && rootEl.dataset.elementType === 'image');

    rootObj.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      materials.forEach((material) => {
        const patchedText = patchTextMaterialForBlur(material);
        const patchedTexture = patchedText
          ? false
          : (isImageElement ? patchTextureMaterialForBlur(material) : false);
        if (!patchedText && !patchedTexture) return;
        this.touchedBlur.add(material);
        const uniform = getBlurUniform(material);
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
        const uniform = (material && material.userData && material.userData.ctiBlurUniform)
          || (material && material.uniforms && material.uniforms.ctiBlur);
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
  // Asegurar que los componentes estén registrados aunque A-Frame se haya
  // cargado de forma diferida después de importar este módulo (Player).
  ensureAnimationComponents();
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

// Animaciones nativas A-Frame equivalentes a cada efecto CSS. Se aplican
// sobre la entidad visual (que sí tiene material/geometría) para que el efecto
// se renderice en WebGL; la clase CSS se conserva como marcador y para blur.
const CSS_NATIVE_ANIMATIONS = {
  'anim-pulse': 'property: scale; from: 1 1 1; to: 1.1 1.1 1.1; dir: alternate; dur: 1000; easing: easeInOutQuad; loop: true; autoplay: true',
  'anim-blink': 'property: material.opacity; from: 1; to: 0.3; dir: alternate; dur: 500; easing: linear; loop: true; autoplay: true',
  'anim-fade-in': 'property: material.opacity; from: 0; to: 1; dur: 900; easing: easeOutQuad; loop: false; autoplay: true',
  'anim-slide-up': 'property: position; from: 0 -0.2 0; to: 0 0 0; dur: 800; easing: easeOutQuad; loop: false; autoplay: true'
};

/**
 * Indica si el efecto CSS tiene una animación nativa A-Frame equivalente.
 */
export function hasNativeCssEffect(effect) {
  const normalized = normalizeCssEffect(effect);
  return Boolean(normalized && CSS_NATIVE_ANIMATIONS[normalized]);
}

/**
 * Aplica el efecto CSS como animación nativa A-Frame sobre la entidad visual.
 * Si el efecto no tiene equivalente nativo (p. ej. blur), no toca `animation`.
 *
 * @param {HTMLElement} target Entidad visual A-Frame
 * @param {string} effect Clase de efecto ('anim-pulse', ...)
 * @param {boolean} enabled
 */
export function applyCssEffectNativeAnimation(target, effect, enabled = true) {
  if (!target) return;

  const normalized = enabled ? normalizeCssEffect(effect) : '';
  const baseAttribute = CSS_NATIVE_ANIMATIONS[normalized] || '';
  const isOpacityEffect = normalized === 'anim-blink' || normalized === 'anim-fade-in';
  // <a-text> usa un shader MSDF/SDF que no responde a `material.opacity`;
  // su opacidad se controla con el atributo directo `opacity`.
  const isTextEntity = target.tagName === 'A-TEXT';
  const finalAttribute = (isOpacityEffect && isTextEntity)
    ? baseAttribute.replace('property: material.opacity', 'property: opacity')
    : baseAttribute;

  if (target.__ctiCssNativeSig === finalAttribute) {
    // Sin animación nativa asociada: nada que rehacer. Con animación: solo
    // salir si el atributo `animation` sigue siendo exactamente el nuestro
    // (pudo ser pisado por la animación nativa propia o por A-Frame al
    // inicializar la entidad; en ese caso hay que reaplicarlo).
    if (!finalAttribute) return;
    const currentAttribute = typeof target.getAttribute === 'function'
      ? target.getAttribute('animation')
      : null;
    if (currentAttribute === finalAttribute) return;
  }
  target.__ctiCssNativeSig = finalAttribute;

  if (!finalAttribute) {
    // Solo retirar si esta animación fue puesta por un efecto CSS; así no se
    // pisa la animación nativa propia del elemento (el.animation).
    if (typeof target.removeAttribute === 'function') {
      target.removeAttribute('animation');
    }
    target.__ctiAnimSig = undefined;
    return;
  }

  // FIX CRÍTICO: Asegurar transparencia y propiedad correcta según el tipo
  // de entidad para las animaciones de opacidad.
  if (isOpacityEffect) {
    if (isTextEntity) {
      // Textos: usar `opacity` directo y asegurar el atributo base.
      const currentOpacity = target.getAttribute('opacity');
      if (currentOpacity === null || currentOpacity === undefined) {
        target.setAttribute('opacity', 1);
      }
    } else {
      // Imágenes/videos/planos: material transparente (sin transparent: true,
      // Three.js no aplica el canal alfa). Se fusiona con el material actual
      // para no borrar color, textura u otras propiedades.
      const currentMaterial = typeof target.getAttribute === 'function'
        ? target.getAttribute('material')
        : null;
      const alreadyTransparent = currentMaterial
        && typeof currentMaterial === 'object'
        && currentMaterial.transparent === true;
      if (!alreadyTransparent) {
        target.setAttribute('material', { transparent: true });
      }
    }
  }

  target.setAttribute('animation', finalAttribute);
  // Fuerza a applyNativeAnimation a reescribir si luego se quita el efecto.
  target.__ctiAnimSig = undefined;
}

/**
 * Aplica el efecto CSS al elemento raíz (clase .anim-*) y activa/desactiva
 * el puente `cti-css-anim` que lo traslada a la escena WebGL.
 *
 * @param {HTMLElement} root Entidad raíz del elemento
 * @param {HTMLElement} cssLayer Capa CSS (hija de la capa nativa)
 * @param {string} effect Clase de efecto ('anim-pulse', ...)
 * @param {boolean} enabled Si las animaciones están activas (Preview/Player)
 * @param {HTMLElement|null} visual Entidad visual (a-plane/a-image/a-text/...).
 *   Recibe también la clase de animación para que imágenes PNG y textos usen
 *   exactamente la misma lógica.
 */
export function applyCssEffect(root, cssLayer, effect, enabled, visual = null) {
  if (!root) return;

  const target = enabled ? normalizeCssEffect(effect) : '';

  const syncEffectClasses = (node, cacheKey) => {
    if (!node) return;
    if (node[cacheKey] === target) return;

    // Mantener SIEMPRE las clases existentes (clickable, editable,
    // cti-element-root, cti-visual, etc.) y reemplazar solo las anim-*.
    if (node.classList && typeof node.classList.add === 'function') {
      CSS_EFFECT_CLASSES.forEach((className) => node.classList.remove(className));
      if (target) node.classList.add(target);
    } else {
      const currentClasses = typeof node.className === 'string'
        ? node.className
        : (typeof node.getAttribute === 'function' ? node.getAttribute('class') : '') || '';
      const baseClasses = String(currentClasses)
        .split(/\s+/)
        .filter((className) => className && !className.startsWith('anim-'));
      if (target) baseClasses.push(target);
      const finalClass = baseClasses.join(' ').trim();
      if (typeof node.setAttribute === 'function') {
        if (finalClass) node.setAttribute('class', finalClass);
        else node.removeAttribute('class');
      }
    }
    node[cacheKey] = target;
  };

  syncEffectClasses(root, '__ctiCssEffect');
  // La entidad visual (p. ej. a-plane de una imagen o a-text) lleva la misma
  // clase .anim-* que la raíz. El puente cti-css-anim sigue leyendo el estilo
  // calculado de la raíz, por lo que no se duplica la animación.
  syncEffectClasses(visual, '__ctiCssEffect');

  if (!cssLayer) return;
  // Los efectos con animación nativa A-Frame se renderizan en WebGL mediante
  // `animation`; no se activa el puente CSS para no duplicar el movimiento.
  // Blur (y cualquier efecto sin equivalente nativo) sigue usando el puente.
  const active = Boolean(target) && !hasNativeCssEffect(target);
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
