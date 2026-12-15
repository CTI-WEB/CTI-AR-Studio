import { createElement } from '@utils/dom';
import { View } from '@components/View';

export function EditorView() {
  const content = createElement('div', { 
    attributes: { style: 'height: 70vh; background: #000; border-radius: var(--radius-xl); overflow: hidden; position: relative;' }
  });

  const sceneContainer = createElement('div');
  sceneContainer.style.width = '100%';
  sceneContainer.style.height = '100%';

  // Rutas CORRECTAS y verificadas del repositorio oficial de MindAR
  const targetSrc = 'https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.mind';
  const textureSrc = 'https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.png';

  sceneContainer.innerHTML = `
    <a-scene 
  mindar-image="imageTargetSrc: https://raw.githubusercontent.com/hiukim/mind-ar-js/master/examples/image-tracking/assets/card-example/card.mind;" 
  embedded 
  renderer="alpha: true; colorManagement: true;" 
  vr-mode-ui="enabled: false" 
  device-orientation-permission-ui="enabled: false">
      
      <a-assets>
        <img id="card-texture" src="${textureSrc}" crossorigin="anonymous" />
      </a-assets>

      <a-camera position="0 0 0" look-controls="enabled: false"></a-camera>

      <a-entity mindar-image-target="targetIndex: 0">
        <!-- Usamos la textura real ahora que la URL es correcta -->
        <a-plane src="#card-texture" position="0 0 0" height="0.552" width="1" rotation="0 0 0"></a-plane>
        
        <!-- Un cubo rojo extra para asegurar que veas algo si la textura falla -->
        <a-box position="0 0 0.6" scale="0.2 0.2 0.2" color="#FF0000"></a-box>
      </a-entity>
    </a-scene>
  `;

  content.appendChild(sceneContainer);

  // Forzar resize para webcams
  setTimeout(() => {
    const scene = sceneContainer.querySelector('a-scene');
    if (scene) {
      window.dispatchEvent(new Event('resize'));
      scene.resize();
    }
  }, 1000);

  return View({
    title: 'Editor de Escena AR',
    description: 'Apunta a la imagen "card.png" en tu teléfono',
    content
  });
}