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

  const toolbar = createElement('div', {
    attributes: { style: 'position: absolute; top: 1rem; left: 1rem; display: flex; gap: 0.5rem; z-index: 10;' }
  });
  
  // Al hacer clic, mostramos un log en consola para depurar
  toolbar.appendChild(Button({ 
    variant: 'primary', size: 'sm', label: '+ Cubo', 
    onClick: () => {
      console.log('Botón Cubo presionado');
      editorActions.addElement('box', { color: '#FF0000' });
    } 
  }));
  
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
      console.log('A-Scene cargada y lista');
      sceneReady = true;
      syncScene();
    });
  };

  const syncScene = () => {
    console.log('Sincronizando escena... Elementos en memoria:', store.get('editorElements').length);
    
    if (!sceneReady) {
      console.log('Escena no lista aún, esperando...');
      return;
    }

    const targetRoot = document.getElementById('target-root');
    if (!targetRoot) {
      console.error('No se encontró el target-root en el DOM');
      return;
    }

    const elements = store.get('editorElements');
    
    // 1. Limpieza: Eliminar elementos del DOM que ya no están en memoria
    const domIds = Array.from(targetRoot.children).map(c => c.id);
    domIds.forEach(id => {
      if (!elements.find(e => e.id === id)) {
        const elToRemove = document.getElementById(id);
        if (elToRemove) {
          console.log('Eliminando elemento del DOM:', id);
          targetRoot.removeChild(elToRemove);
        }
      }
    });

    // 2. Creación/Actualización
    elements.forEach(el => {
      let entity = document.getElementById(el.id);
      
      if (!entity) {
        console.log('Creando nueva entidad:', el.type, el.id);
        const tagName = el.type === 'box' ? 'a-box' : 'a-text';
        entity = document.createElement(tagName);
        entity.setAttribute('id', el.id);
        
        // Importante: Añadir al DOM antes de setear atributos complejos
        targetRoot.appendChild(entity);
        
        entity.addEventListener('click', (e) => {
          e.stopPropagation();
          editorActions.selectElement(el.id);
        });
      }

      // Actualizar atributos
      if (el.type === 'box') {
        entity.setAttribute('position', `${el.position.x} ${el.position.y} ${el.position.z}`);
        entity.setAttribute('scale', `${el.scale.x} ${el.scale.y} ${el.scale.z}`);
        entity.setAttribute('color', el.color || '#FF0000');
      } else if (el.type === 'text') {
        entity.setAttribute('value', el.value || 'Text');
        entity.setAttribute('position', `${el.position.x} ${el.position.y} ${el.position.z}`);
        entity.setAttribute('scale', '0.5 0.5 0.5');
        entity.setAttribute('color', el.color || '#FFF');
        entity.setAttribute('align', 'center');
      }
    });
  };

  store.subscribe('editorElements', syncScene);
  store.subscribe('selectedElementId', syncScene);

  initScene();

  return View({
    title: 'Editor Visual AR',
    description: 'Monitoriza la consola (F12) para ver el proceso de creación',
    content: mainContainer
  });
}