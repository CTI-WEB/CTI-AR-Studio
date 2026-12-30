const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const MIN_PASSWORD_LENGTH = 6;

export function validateEmail(value) {
  const email = String(value || '').trim();
  if (!email) return 'El email es obligatorio.';
  if (!EMAIL_PATTERN.test(email)) return 'Email inválido.';
  return '';
}

export function validatePassword(value) {
  const password = String(value || '');
  if (!password) return 'La contraseña es obligatoria.';
  if (password.length < MIN_PASSWORD_LENGTH) {
    return 'Contraseña muy corta (mínimo 6 caracteres).';
  }
  return '';
}

export function validatePasswordConfirmation(password, confirmation) {
  if (!confirmation) return 'Confirma tu contraseña.';
  if (password !== confirmation) return 'Las contraseñas no coinciden.';
  return '';
}

/**
 * Solo permite redirecciones internas seguras (rutas hash que empiezan por /).
 */
export function resolveRedirectTarget(fallback = '/dashboard') {
  try {
    const hash = window.location.hash.slice(1) || '';
    const queryIndex = hash.indexOf('?');
    if (queryIndex === -1) return fallback;
    const params = new URLSearchParams(hash.slice(queryIndex + 1));
    const redirect = params.get('redirect') || '';
    if (!redirect.startsWith('/') || redirect.startsWith('//')) return fallback;
    if (redirect === '/login' || redirect === '/register') return fallback;
    return redirect;
  } catch (error) {
    return fallback;
  }
}
