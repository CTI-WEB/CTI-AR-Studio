/**
 * Toast global de notificaciones breves (esquinas inferiores).
 * Reutiliza un único nodo en <body> para evitar duplicados entre vistas.
 */

const TOAST_DURATION_MS = 3200;

let activeToast = null;
let activeTimer = 0;

/**
 * Muestra un toast temporal con el mensaje indicado.
 * @param {string} message Texto a mostrar
 */
export function showToast(message) {
  if (typeof document === 'undefined' || !document.body) return;

  if (!activeToast || !activeToast.isConnected) {
    activeToast = document.createElement('div');
    activeToast.className = 'app-toast';
    activeToast.setAttribute('role', 'status');
    activeToast.setAttribute('aria-live', 'polite');
    document.body.appendChild(activeToast);
  }

  activeToast.textContent = message;
  activeToast.hidden = false;

  if (activeTimer) window.clearTimeout(activeTimer);
  activeTimer = window.setTimeout(() => {
    activeTimer = 0;
    if (activeToast) activeToast.hidden = true;
  }, TOAST_DURATION_MS);
}
