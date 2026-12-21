/**
 * Registro de limpieza de la vista activa.
 *
 * Las vistas (Editor, Player, ...) registran aquí sus funciones de limpieza.
 * El Router las ejecuta antes de cambiar de ruta y App.js las ejecuta en
 * `pagehide` / `beforeunload`. Así la cámara, los streams de video y los
 * subscribers del store se liberan siempre, aunque la navegación ocurra por
 * un enlace, por el historial o al recargar la página.
 */
const cleanups = new Set();

/**
 * Registra una función que se ejecutará al abandonar la vista actual.
 * @param {Function} fn
 * @returns {Function} Función para cancelar el registro
 */
export function onViewCleanup(fn) {
  if (typeof fn !== 'function') return () => {};

  cleanups.add(fn);
  return () => cleanups.delete(fn);
}

/**
 * Ejecuta y vacía todas las limpiezas pendientes.
 * Es idempotente: si ya se ejecutaron, no hace nada.
 */
export function runViewCleanups() {
  if (!cleanups.size) return;

  const pending = Array.from(cleanups);
  cleanups.clear();

  pending.forEach((fn) => {
    try {
      fn();
    } catch (error) {
      console.error('[CTI-AR] Error liberando recursos de la vista:', error);
    }
  });
}
