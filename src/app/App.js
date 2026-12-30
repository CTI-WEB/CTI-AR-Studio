import { AppShell } from '@layout/AppShell';
import { router } from './Router';
import { store } from '@core/Store';
import { runViewCleanups } from '@core/lifecycle';
import { stopAllCameraStreams } from '@utils/arTeardown';
import { logger } from '@core/Logger';
import { initAuth } from '@services/auth';
export class App {
  constructor() { this.container = document.getElementById('app'); this.init(); }
  async init() {
    logger.info('Iniciando CTI AR Studio...');
    document.documentElement.setAttribute('data-theme', store.get('theme'));
    this.container.appendChild(AppShell());

    // Equivalente a useEffect al cargar la app: restaurar la sesión
    // persistida de Supabase Auth antes de resolver la ruta protegida.
    try {
      await initAuth();
    } catch (error) {
      console.warn('[CTI-AR] No se pudo inicializar la autenticación:', error);
    }

    // El router se instancia al importar el módulo, antes de que exista
    // #main-content. Volvemos a resolver la ruta ahora que el shell está
    // montado para que los enlaces directos (#/editor/<id>, #/player/<id>)
    // y las recargas funcionen.
    router.handleRoute();

    // Liberar cámara/MindAR/streams al cerrar, recargar o enviar la página
    // a la caché de atrás/adelante. Evita que la webcam quede encendida.
    const releaseResources = () => {
      runViewCleanups();
      stopAllCameraStreams();
    };
    window.addEventListener('pagehide', releaseResources);
    window.addEventListener('beforeunload', releaseResources);

    // Si el navegador restaura la página desde bfcache, la escena se liberó
    // en pagehide: volver a montar la vista actual.
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) router.handleRoute();
    });

    logger.success('CTI AR Studio iniciado correctamente');
  }
}