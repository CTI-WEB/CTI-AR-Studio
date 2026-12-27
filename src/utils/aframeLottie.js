/**
 * Componente A-Frame `cti-lottie`:
 * renderiza una animación Lottie (.json) con lottie-web (renderer canvas) en
 * un contenedor oculto y usa ese <canvas> como textura de un plano 2D
 * (THREE.Mesh con PlaneGeometry + MeshBasicMaterial).
 *
 * Equivale a aframe-lottie-component (no publicado en npm) pero adaptado a
 * A-Frame 1.6 / Three r164 y con limpieza completa de recursos.
 *
 * Carga diferida: lottie-web (pesado) se importa dinámicamente la primera vez
 * que aparece un elemento Lottie, para no bloquear el arranque de la app.
 */

const COMPONENT_NAME = 'cti-lottie';
export const LOTTIE_HOST_CLASS = 'cti-lottie-host';
const TEXTURE_SIZE = 512;

let lottieModule = null;
let lottieModulePromise = null;

const loadLottie = () => {
  if (lottieModule) return Promise.resolve(lottieModule);
  if (!lottieModulePromise) {
    lottieModulePromise = import('lottie-web/build/player/esm/lottie_canvas.min.js')
      .then((module) => {
        lottieModule = module && module.default ? module.default : module;
        return lottieModule;
      })
      .catch((error) => {
        lottieModulePromise = null;
        throw error;
      });
  }
  return lottieModulePromise;
};

const componentDefinition = {
  schema: {
    src: { type: 'string', default: '' },
    width: { type: 'number', default: 1 },
    height: { type: 'number', default: 1 }
  },

  init() {
    this.animation = null;
    this.host = null;
    this.texture = null;
    this.material = null;
    this.geometry = null;
    this.mesh = null;
    this.currentSig = '';
    this.loadToken = 0;
    this.onEnterFrame = this.onEnterFrame.bind(this);
    this.onDataReady = this.onDataReady.bind(this);
    this.onDataFailed = this.onDataFailed.bind(this);
  },

  update() {
    const src = String(this.data.src || '').trim();
    const width = Number(this.data.width) > 0 ? Number(this.data.width) : 1;
    const height = Number(this.data.height) > 0 ? Number(this.data.height) : 1;
    const sig = src ? `${src}|${width}|${height}` : '';

    if (sig === this.currentSig) return;
    this.currentSig = sig;
    this.teardown();

    if (!src) return;
    this.setup(src, width, height);
  },

  setup(src, width, height) {
    const token = (this.loadToken || 0) + 1;
    this.loadToken = token;

    loadLottie()
      .then((lottie) => {
        // El elemento pudo actualizarse/eliminarse mientras cargaba el chunk.
        if (token !== this.loadToken) return;
        if (!this.el || (typeof this.el.isConnected === 'boolean' && !this.el.isConnected)) return;
        this.createAnimation(lottie, src, width, height);
      })
      .catch((error) => {
        if (token !== this.loadToken) return;
        console.warn('[CTI-AR] cti-lottie: no se pudo cargar lottie-web:', error);
      });
  },

  createAnimation(lottie, src, width, height) {
    const THREE = window.THREE;
    if (!THREE) {
      console.warn('[CTI-AR] cti-lottie: THREE no está disponible; Lottie omitido.');
      return;
    }

    try {
      // Contenedor fuera de pantalla donde lottie-web dibuja su <canvas>
      const host = document.createElement('div');
      host.className = LOTTIE_HOST_CLASS;
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = [
        'position: fixed',
        'left: -10000px',
        'top: 0',
        `width: ${TEXTURE_SIZE}px`,
        `height: ${TEXTURE_SIZE}px`,
        'overflow: hidden',
        'pointer-events: none',
        'opacity: 0',
        'z-index: -1'
      ].join(';');
      document.body.appendChild(host);
      this.host = host;

      this.geometry = new THREE.PlaneGeometry(width, height);
      this.material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      });
      this.mesh = new THREE.Mesh(this.geometry, this.material);
      this.mesh.visible = false;
      this.mesh.frustumCulled = false;
      this.el.setObject3D('mesh', this.mesh);

      const animation = lottie.loadAnimation({
        container: host,
        renderer: 'canvas',
        loop: true,
        autoplay: true,
        path: src,
        rendererSettings: {
          clearCanvas: true,
          preserveAspectRatio: 'xMidYMid meet',
          progressiveLoad: false
        }
      });
      this.animation = animation;

      animation.addEventListener('DOMLoaded', this.onDataReady);
      animation.addEventListener('enterFrame', this.onEnterFrame);
      animation.addEventListener('data_failed', this.onDataFailed);

      // Puede haber datos en caché y canvas listo de forma síncrona
      this.attachTexture();
    } catch (error) {
      console.warn('[CTI-AR] cti-lottie: no se pudo crear la animación Lottie:', error);
      this.teardown();
    }
  },

  attachTexture() {
    if (this.texture || !this.host) return;
    const canvas = this.host.querySelector('canvas');
    if (!canvas) return;

    const THREE = window.THREE;
    if (!THREE) return;

    const texture = new THREE.CanvasTexture(canvas);
    if ('colorSpace' in texture && THREE.SRGBColorSpace) {
      texture.colorSpace = THREE.SRGBColorSpace;
    }
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;

    this.texture = texture;
    if (this.material) {
      this.material.map = texture;
      this.material.needsUpdate = true;
    }
    if (this.mesh) {
      this.mesh.visible = canvas.width > 0 && canvas.height > 0;
    }
  },

  markTextureDirty() {
    this.attachTexture();
    if (!this.texture) return;
    this.texture.needsUpdate = true;
    if (this.mesh && !this.mesh.visible) this.mesh.visible = true;
  },

  onEnterFrame() {
    this.markTextureDirty();
  },

  onDataReady() {
    this.markTextureDirty();
  },

  onDataFailed(event) {
    console.warn(
      '[CTI-AR] cti-lottie: no se pudo cargar el JSON Lottie:',
      this.data && this.data.src,
      event && event.detail ? event.detail : ''
    );
  },

  teardown() {
    // Invalida cualquier carga diferida de lottie-web aún pendiente.
    this.loadToken = (this.loadToken || 0) + 1;

    if (this.animation) {
      try { this.animation.removeEventListener('DOMLoaded', this.onDataReady); } catch (error) { /* noop */ }
      try { this.animation.removeEventListener('enterFrame', this.onEnterFrame); } catch (error) { /* noop */ }
      try { this.animation.removeEventListener('data_failed', this.onDataFailed); } catch (error) { /* noop */ }
      try { this.animation.destroy(); } catch (error) { /* noop */ }
      this.animation = null;
    }

    if (this.host && this.host.parentNode) {
      this.host.parentNode.removeChild(this.host);
    }
    this.host = null;

    if (this.texture) {
      if (this.material && this.material.map === this.texture) {
        this.material.map = null;
        this.material.needsUpdate = true;
      }
      try { this.texture.dispose(); } catch (error) { /* noop */ }
      this.texture = null;
    }

    if (this.geometry) {
      try { this.geometry.dispose(); } catch (error) { /* noop */ }
      this.geometry = null;
    }

    if (this.material) {
      try { this.material.dispose(); } catch (error) { /* noop */ }
      this.material = null;
    }

    if (this.mesh) {
      try { this.el.removeObject3D('mesh'); } catch (error) { /* noop */ }
      this.mesh = null;
    }
  },

  remove() {
    this.teardown();
  }
};

/**
 * Registra el componente `cti-lottie` una sola vez.
 * Debe llamarse después de cargar aframe.min.js.
 */
export function ensureLottieComponent() {
  const AFRAME = window.AFRAME;
  if (!AFRAME) return false;
  if (AFRAME.components && AFRAME.components[COMPONENT_NAME]) return true;

  AFRAME.registerComponent(COMPONENT_NAME, componentDefinition);
  return true;
}

ensureLottieComponent();
