import { createElement } from '@utils/dom';
import { View } from '@components/View';

export function TestVideoView() {
  const content = createElement('div', { 
    attributes: { style: 'height: 70vh; background: #000; position: relative;' }
  });

  const videoSrc = `${import.meta.env.BASE_URL}video/video.mp4`;

  // Escena A-Frame básica (sin MindAR, solo cámara y video)
  content.innerHTML = `
    <a-scene embedded renderer="colorManagement: true;">
      <a-assets>
        <!-- Precargamos el video local -->
        <video id="my-video" src="${videoSrc}" loop="true" muted="true" playsinline webkit-playsinline preload="auto"></video>
      </a-assets>

      <a-camera position="0 0 0"></a-camera>

      <!-- Pantalla de video flotando frente a ti -->
      <a-video id="video-screen" src="#my-video" position="0 1.6 -3" scale="4 2.25 1"></a-video>
      
      <!-- Un cubo para referencia -->
      <a-box position="-1 0.5 -3" rotation="0 45 0" color="#4CC3D9"></a-box>
    </a-scene>
  `;

  const scene = content.querySelector('a-scene');

  // Esperar a que A-Frame haya procesado la escena y sus assets
  scene.addEventListener('loaded', () => {
    const video = content.querySelector('#my-video');
    const screen = content.querySelector('#video-screen');
    if (!video || !screen) return;

    const startPlayback = async () => {
      video.muted = true;

      try {
        await video.play();
      } catch (error) {
        // Autoplay bloqueado por el navegador: esperar un gesto del usuario
        content.addEventListener('click', () => video.play().catch(() => {}), { once: true });
      }

      // Reasignar la textura cuando el video ya tiene fotogramas disponibles
      screen.setAttribute('src', '#my-video');
    };

    // Solo reproducir/asignar textura cuando readyState >= HAVE_CURRENT_DATA
    if (video.readyState >= 2) {
      startPlayback();
    } else {
      video.addEventListener('loadeddata', startPlayback, { once: true });
    }
  });

  return View({
    title: 'Prueba de Video Local',
    description: 'Si ves el video y el cubo, tu entorno está listo.',
    content
  });
}
