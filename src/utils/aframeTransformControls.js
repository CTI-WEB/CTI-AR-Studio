import { TransformControls } from '../vendor/TransformControls.js';

const COMPONENT_NAME = 'transform-controls';
const VALID_MODES = ['translate', 'rotate', 'scale'];
export const DEFAULT_GIZMO_SIZE = 0.7;

const normalizeMode = (mode) => (VALID_MODES.includes(mode) ? mode : 'translate');
const roundTo = (value, decimals) => {
  const factor = 10 ** decimals;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const componentDefinition = {
  schema: {
    mode: { type: 'string', default: 'translate' },
    space: { type: 'string', default: 'world' },
    size: { type: 'number', default: DEFAULT_GIZMO_SIZE }
  },

  init() {
    this.controls = null;
    this.lockedCameraControls = null;
    this.usedSceneCameraHook = false;
    this.cameraEl = null;
    this.sceneEl = null;
    this.onObjectChange = this.onObjectChange.bind(this);
    this.onDraggingChanged = this.onDraggingChanged.bind(this);
    this.onWindowBlur = this.onWindowBlur.bind(this);
    this.onVisibilityChange = this.onVisibilityChange.bind(this);
    this.onPageHide = this.onPageHide.bind(this);

    const sceneEl = this.el.sceneEl;
    this.sceneEl = sceneEl;
    this.cameraEl = sceneEl ? sceneEl.querySelector('a-camera') : null;

    const camera = sceneEl && (
      sceneEl.camera
      || (this.cameraEl && this.cameraEl.components.camera && this.cameraEl.components.camera.camera)
    );
    const domElement = sceneEl && (
      sceneEl.canvas
      || (sceneEl.renderer && sceneEl.renderer.domElement)
    );

    if (!sceneEl || !camera || !domElement) {
      console.warn('[CTI-AR] transform-controls: la escena aún no tiene cámara o canvas; gizmo omitido.');
      return;
    }

    const controls = new TransformControls(camera, domElement);
    const initialMode = normalizeMode(this.data.mode);
    controls.setMode(initialMode);
    if (initialMode === 'scale') {
      console.log('Scale mode activated', controls.mode);
    }
    controls.setSpace(this.data.space === 'local' ? 'local' : 'world');
    const size = Number(this.data.size);
    controls.setSize(Number.isFinite(size) && size > 0 ? size : DEFAULT_GIZMO_SIZE);

    controls.addEventListener('objectChange', this.onObjectChange);
    controls.addEventListener('dragging-changed', this.onDraggingChanged);

    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    sceneEl.object3D.add(controls);
    controls.attach(this.resolveTarget());

    this.controls = controls;
    this.targetObject = controls.object || null;
  },

  /**
   * Objeto al que se adjunta el gizmo. Por defecto es el object3D de la
   * entidad raíz; en videos el Editor expone la malla del plano de video en
   * `__ctiGizmoTargetObject` para adjuntarlo directamente a esa malla.
   */
  resolveTarget() {
    return (this.el && this.el.__ctiGizmoTargetObject) || this.el.object3D;
  },

  isMeshTarget() {
    return Boolean(this.controls && this.targetObject && this.targetObject !== this.el.object3D);
  },

  reattachTarget() {
    const controls = this.controls;
    if (!controls || controls.dragging) return;
    const target = this.resolveTarget();
    if (!target || controls.object === target) return;
    try { controls.detach(); } catch (error) { /* noop */ }
    controls.attach(target);
    controls.axis = null;
    this.targetObject = target;
    this.resetMeshTarget();
  },

  resetMeshTarget() {
    if (!this.isMeshTarget()) return;
    const target = this.targetObject;
    if (!target) return;
    target.position.set(0, 0, 0);
    target.quaternion.identity();
    target.scale.set(1, 1, 1);
    target.updateMatrix();
  },

  /**
   * En videos el gizmo manipula la malla hija (targetObject) mientras la
   * entidad raíz conserva la transformación del store. Al iniciar el arrastre
   * se guarda la base de la raíz; al soltar se compone base × delta de la
   * malla, se aplica a la raíz y se devuelve la malla a identidad. Así la
   * escala del video (scale="x y z") se actualiza sin dobles transformaciones.
   */
  commitMeshTargetDrag() {
    if (!this.isMeshTarget()) return;
    const base = this.dragRootBase;
    const rootObject = this.el.object3D;
    const target = this.targetObject;
    this.dragRootBase = null;
    if (!base || !rootObject || !target) {
      this.resetMeshTarget();
      return;
    }

    const THREE = window.THREE || (window.AFRAME && window.AFRAME.THREE);
    if (!THREE) return;

    const baseMatrix = new THREE.Matrix4().compose(base.position, base.quaternion, base.scale);
    const deltaMatrix = new THREE.Matrix4().compose(target.position, target.quaternion, target.scale);
    const resultMatrix = new THREE.Matrix4().multiplyMatrices(baseMatrix, deltaMatrix);

    const newPosition = new THREE.Vector3();
    const newQuaternion = new THREE.Quaternion();
    const newScale = new THREE.Vector3();
    resultMatrix.decompose(newPosition, newQuaternion, newScale);

    rootObject.position.copy(newPosition);
    rootObject.quaternion.copy(newQuaternion);
    rootObject.scale.copy(newScale);
    rootObject.updateMatrix();
    this.resetMeshTarget();
  },

  update(oldData) {
    const controls = this.controls;
    if (!controls) return;

    if (!oldData || oldData.mode !== this.data.mode) {
      const mode = normalizeMode(this.data.mode);
      controls.setMode(mode);
      controls.axis = null;
      if (mode === 'scale') {
        console.log('Scale mode activated', controls.mode);
      }
    }

    if (!oldData || oldData.space !== this.data.space) {
      controls.setSpace(this.data.space === 'local' ? 'local' : 'world');
    }

    if (!oldData || oldData.size !== this.data.size) {
      const size = Number(this.data.size);
      controls.setSize(Number.isFinite(size) && size > 0 ? size : DEFAULT_GIZMO_SIZE);
    }
  },

  /**
   * TransformControls modifica directamente object3D (position/quaternion/scale).
   * Traducimos esos valores a unidades de A-Frame (rotación en grados) y los
   * emitimos como `object3DUpdated` para que el editor actualice el store.
   */
  emitObjectUpdate() {
    const object = this.el.object3D;
    if (!object) return;

    // En videos el mesh ya se ha compuesto sobre la raíz antes de emitir.
    if (this.isMeshTarget() && !this.dragRootBase) {
      this.resetMeshTarget();
    }

    const radToDeg = window.THREE && window.THREE.MathUtils
      ? window.THREE.MathUtils.radToDeg
      : (radians) => (radians * 180) / Math.PI;

    this.el.emit('object3DUpdated', {
      position: {
        x: roundTo(object.position.x, 3),
        y: roundTo(object.position.y, 3),
        z: roundTo(object.position.z, 3)
      },
      rotation: {
        x: roundTo(radToDeg(object.rotation.x), 2),
        y: roundTo(radToDeg(object.rotation.y), 2),
        z: roundTo(radToDeg(object.rotation.z), 2)
      },
      scale: {
        x: roundTo(object.scale.x, 3),
        y: roundTo(object.scale.y, 3),
        z: roundTo(object.scale.z, 3)
      }
    }, false);
  },

  onObjectChange() {
    // Mientras se arrastra un video, la malla hija es la que cambia; el store
    // se actualiza al soltar (dragging-changed) con la transform ya compuesta.
    if (this.isMeshTarget() && this.controls && this.controls.dragging) return;
    this.emitObjectUpdate();
  },

  /**
   * Mientras se toca un elemento o se arrastra un eje/anillo del gizmo,
   * look-controls y wasd-controls (mousedown/touchstart y teclas sobre el
   * canvas) también moverían la cámara. El editor expone un bloqueo central
   * que guarda el estado previo de ambos controles y los restaura al soltar
   * o tocar una zona vacía. Si por algún motivo no está disponible, aplicamos
   * el mismo bloqueo aquí como respaldo.
   */
  lockLookControls() {
    const sceneEl = this.sceneEl;

    if (sceneEl && typeof sceneEl.__ctiLockCameraControls === 'function') {
      sceneEl.__ctiLockCameraControls('gizmo');
      this.usedSceneCameraHook = true;
      return;
    }

    this.usedSceneCameraHook = false;
    if (this.lockedCameraControls) return;

    const cameraEl = this.cameraEl;
    if (!cameraEl) return;

    const look = cameraEl.getAttribute('look-controls');
    const wasd = cameraEl.getAttribute('wasd-controls');

    this.lockedCameraControls = {
      look: look && typeof look === 'object' ? { ...look } : look,
      wasd: wasd && typeof wasd === 'object' ? { ...wasd } : wasd
    };

    cameraEl.setAttribute('look-controls', {
      enabled: false,
      mouseEnabled: false,
      touchEnabled: false
    });
    cameraEl.setAttribute('wasd-controls', { enabled: false });
  },

  restoreLookControls() {
    const sceneEl = this.sceneEl;

    if (this.usedSceneCameraHook) {
      this.usedSceneCameraHook = false;
      if (sceneEl && typeof sceneEl.__ctiUnlockCameraControls === 'function') {
        sceneEl.__ctiUnlockCameraControls('gizmo');
      }
      return;
    }

    const previous = this.lockedCameraControls;
    this.lockedCameraControls = null;
    if (!previous) return;

    const cameraEl = this.cameraEl;
    if (!sceneEl || !cameraEl) return;

    // Si salimos de Modo Preview mientras se arrastraba, no reactivar la cámara.
    if (sceneEl.__ctiPreviewMode !== true) return;
    // El editor mantiene un bloqueo activo (p. ej. selección): no pisarlo.
    if (sceneEl.__ctiCameraLocked) return;
    if (!cameraEl.isConnected) return;

    if (previous.look && typeof previous.look === 'object') {
      cameraEl.setAttribute('look-controls', previous.look);
    } else if (typeof previous.look === 'string' && previous.look.trim()) {
      cameraEl.setAttribute('look-controls', previous.look);
    } else {
      cameraEl.setAttribute('look-controls', {
        enabled: true,
        mouseEnabled: true,
        touchEnabled: true
      });
    }

    if (previous.wasd && typeof previous.wasd === 'object') {
      cameraEl.setAttribute('wasd-controls', previous.wasd);
    } else if (typeof previous.wasd === 'string' && previous.wasd.trim()) {
      cameraEl.setAttribute('wasd-controls', previous.wasd);
    } else {
      cameraEl.setAttribute('wasd-controls', { enabled: true });
    }
  },

  onDraggingChanged(event) {
    const sceneEl = this.sceneEl || (this.el && this.el.sceneEl);
    const dragging = Boolean(event && event.value);

    if (sceneEl) {
      sceneEl.__ctiGizmoDragging = dragging;
      // Marca de "el siguiente click pertenece al gesto del gizmo". El editor
      // la limpia en el pointerdown de un clic nuevo, así que no bloquea
      // selecciones legítimas inmediatas (A -> B -> C).
      if (dragging) {
        sceneEl.__ctiGizmoDragEnded = false;
      } else {
        sceneEl.__ctiGizmoDragEnded = true;
      }
    }

    if (dragging) {
      if (this.isMeshTarget()) {
        const rootObject = this.el.object3D;
        const THREE = window.THREE || (window.AFRAME && window.AFRAME.THREE);
        this.dragRootBase = rootObject && THREE
          ? {
            position: rootObject.position.clone(),
            quaternion: rootObject.quaternion.clone(),
            scale: rootObject.scale.clone()
          }
          : null;
        this.resetMeshTarget();
      }
      this.lockLookControls();
      return;
    }

    // En videos: componer el delta de la malla sobre la base de la raíz.
    this.commitMeshTargetDrag();
    this.restoreLookControls();

    // Emitir el estado final con dragging=false para que la escena aplique
    // los valores redondeados al object3D y al store.
    this.emitObjectUpdate();
  },

  cancelActiveDrag() {
    if (this.controls && this.controls.dragging) {
      try { this.controls.cancelDrag(); } catch (error) { /* noop */ }
    }
  },

  onWindowBlur() {
    this.cancelActiveDrag();
  },

  onPageHide() {
    this.cancelActiveDrag();
  },

  onVisibilityChange() {
    if (document.hidden) this.cancelActiveDrag();
  },

  remove() {
    const controls = this.controls;
    this.controls = null;

    const sceneEl = this.sceneEl;
    const wasDragging = Boolean(controls && controls.dragging);
    this.restoreLookControls();

    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('pagehide', this.onPageHide);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);

    if (sceneEl) {
      sceneEl.__ctiGizmoDragging = false;
      if (wasDragging) sceneEl.__ctiGizmoDragEnded = true;
    }

    if (!controls) return;

    controls.removeEventListener('objectChange', this.onObjectChange);
    controls.removeEventListener('dragging-changed', this.onDraggingChanged);

    try { controls.cancelDrag(); } catch (error) { /* noop */ }
    // Si se retira el gizmo a mitad de un arrastre de video, descartar el
    // delta de la malla (la raíz conserva la transformación del store).
    this.dragRootBase = null;
    this.resetMeshTarget();
    try { controls.detach(); } catch (error) { /* noop */ }
    try { controls.enabled = false; } catch (error) { /* noop */ }

    if (controls.parent) controls.parent.remove(controls);

    // Liberar geometrías y materiales del gizmo (se recrean al volver a seleccionar)
    try { controls.dispose(); } catch (error) { /* noop */ }
  }
};

/**
 * Registra el componente A-Frame "transform-controls" una sola vez.
 * Se usa el THREE global de A-Frame, por lo que debe llamarse después de
 * cargar aframe.min.js (index.html lo carga antes de /src/main.js).
 */
export function ensureTransformControlsComponent() {
  const AFRAME = window.AFRAME;
  if (!AFRAME || !window.THREE) return false;
  if (AFRAME.components && AFRAME.components[COMPONENT_NAME]) return true;

  AFRAME.registerComponent(COMPONENT_NAME, componentDefinition);
  return true;
}

ensureTransformControlsComponent();
