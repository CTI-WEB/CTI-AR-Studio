import { createElement } from '@utils/dom';
import { View } from '@components/View';
import { Button } from '@components/Button';
import { ElementInspector } from './ElementInspector';
import { editorActions } from './store/editorStore';
import { store } from '@core/Store';

export function EditorView() {
  const mainContainer = createElement('div', {
    attributes: { style: 'display: flex; height: calc(100vh - 112px); gap: 1px; background: var(--border-primary);' }
  });

  const canvasArea = createElement('div', {
    attributes: { style: 'flex: 1; background: #000; position: relative; overflow: hidden;' }
  });
  
  const sceneWrapper = createElement('div', { attributes: { id: 'ar-scene-container', style: 'width: 100%; height: 100%;' } });
  canvasArea.appendChild(sceneWrapper);

  // Toolbar
  const toolbar = createElement('div', {
    attributes: { style: 'position: absolute; top: 1rem; left: 1rem; display: flex; gap: 0.5rem; z-index: 10;' }
  });
  
  toolbar.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Cubo', onClick: () => editorActions.addElement('box') }));
  toolbar.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Texto', onClick: () => editorActions.addElement('text') }));
  toolbar.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Imagen', onClick: () => editorActions.addElement('image') }));
  toolbar.appendChild(Button({ variant: 'primary', size: 'sm', label: '+ Video', onClick: () => editorActions.addElement('video') }));
  
  canvasArea.appendChild(toolbar);
  mainContainer.appendChild(canvasArea);
  mainContainer.appendChild(ElementInspector());

  let sceneReady = false;

  const initScene = () => {
    if (sceneWrapper.innerHTML !== '') return;
    
    sceneWrapper.innerHTML = `
      <a-scene mindar-image="imageTargetSrc: https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.mind;" embedded renderer="alpha: true; colorManagement: true;" vr-mode-ui="enabled: false">
        <a-assets></a-assets>
        <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>
        <a-entity id="target-root" mindar-image-target="targetIndex: 0"></a-entity>
      </a-scene>
    `;
    
    const scene = sceneWrapper.querySelector('a-scene');
    scene.addEventListener('loaded', () => {
      console.log('A-Scene lista');
      sceneReady = true;
      syncScene();
    });
  };

  const syncScene = () => {
    if (!sceneReady) return;
    const targetRoot = sceneWrapper.querySelector('#target-root');
    const assetsRoot = sceneWrapper.querySelector('a-assets');
    if (!targetRoot || !assetsRoot) return;

    // Limpiar solo las entidades del target, no los assets
    while (targetRoot.firstChild) {
      targetRoot.removeChild(targetRoot.firstChild);
    }

    const elements = store.get('editorElements');

    elements.forEach(el => {
      let tagName = 'a-entity';
      if (el.type === 'box') tagName = 'a-box';
      else if (el.type === 'text') tagName = 'a-text';
      else if (el.type === 'image') tagName = 'a-plane';
      else if (el.type === 'video') tagName = 'a-video';

      const entity = document.createElement(tagName);
      entity.setAttribute('id', el.id);
      entity.setAttribute('position', `${el.position.x} ${el.position.y} ${el.position.z}`);
      entity.setAttribute('scale', `${el.scale.x} ${el.scale.y} ${el.scale.z}`);

      if (el.type === 'box') {
        entity.setAttribute('color', el.color || '#FF0000');
      } else if (el.type === 'text') {
        entity.setAttribute('value', el.value || 'Text');
        entity.setAttribute('color', el.color || '#FFF');
        entity.setAttribute('align', 'center');
      } else if (el.type === 'image' || el.type === 'video') {
        const assetId = `asset-${el.id}`;
        let asset = assetsRoot.querySelector(`#${assetId}`);

        // Crear dinámicamente el <video> o <img> nativo dentro de <a-assets>
        if (!asset) {
          asset = document.createElement(el.type === 'video' ? 'video' : 'img');
          asset.id = assetId;
          asset.setAttribute('src', el.src);

          if (el.type === 'video') {
            asset.setAttribute('loop', '');
            asset.setAttribute('muted', '');
            asset.setAttribute('playsinline', '');
            asset.setAttribute('preload', 'auto');
            asset.muted = true;
            asset.playsInline = true;
          }

          assetsRoot.appendChild(asset);
        }

        const applyTexture = () => {
          // Asignar el recurso a la entidad 3D mediante selector
          entity.setAttribute('src', `#${assetId}`);

          if (el.type === 'video') {
            entity.setAttribute('width', el.width || 1.6);
            entity.setAttribute('height', el.height || 0.9);
            asset.play().catch(() => {
              // Autoplay bloqueado: se reanudará con un gesto del usuario
            });
          } else {
            entity.setAttribute('width', el.width || 1);
            entity.setAttribute('height', el.height || 1);
          }
        };

        const isVideo = el.type === 'video';
        const isReady = isVideo
          ? asset.readyState >= 2
          : (asset.complete && asset.naturalWidth > 0);

        // Esperar a que el asset tenga datos antes de crear la textura WebGL
        if (isReady) {
          applyTexture();
        } else {
          asset.addEventListener(isVideo ? 'loadeddata' : 'load', applyTexture, { once: true });
        }
      }

      entity.addEventListener('click', (e) => {
        e.stopPropagation();
        editorActions.selectElement(el.id);
      });

      targetRoot.appendChild(entity);
    });
  };

  store.subscribe('editorElements', syncScene);
  store.subscribe('selectedElementId', syncScene);

  initScene();

  return View({
    title: 'Editor Visual AR',
    description: 'Soporta Cubos, Texto, Imágenes y Videos',
    content: mainContainer
  });
}
