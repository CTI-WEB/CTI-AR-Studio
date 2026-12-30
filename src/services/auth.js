import { supabase, isSupabaseConfigured } from '@core/database';
import { store } from '@core/Store';

/**
 * Servicio de autenticación con Supabase Auth.
 *
 * Supabase persiste la sesión en localStorage y refresca el token
 * automáticamente (persistSession + autoRefreshToken activos por defecto en
 * createClient). Este módulo mantiene sincronizado el usuario actual en el
 * store global para que el Router proteja las rutas y la UI lo muestre.
 */
export const isAuthConfigured = Boolean(isSupabaseConfigured && supabase && supabase.auth);

let initPromise = null;
let authSubscription = null;

const setAuthUser = (user) => {
  const nextUser = user || null;
  if (store.get('user') !== nextUser) {
    store.set('user', nextUser);
  }
  return nextUser;
};

/**
 * Traduce los errores más comunes de Supabase Auth a mensajes en español.
 */
export function translateAuthError(error) {
  if (!error) return '';
  const message = String(
    error.message || error.error_description || error.error || error || ''
  ).toLowerCase();

  if (message.includes('invalid login credentials')) {
    return 'Email o contraseña incorrectos.';
  }
  if (message.includes('email not confirmed')) {
    return 'Debes confirmar tu email antes de iniciar sesión.';
  }
  if (message.includes('user already registered') || message.includes('already been registered')) {
    return 'Este email ya está registrado.';
  }
  if (message.includes('invalid email') || message.includes('unable to validate email')) {
    return 'Email inválido.';
  }
  if (message.includes('password should be at least') || message.includes('password is too short')) {
    return 'Contraseña muy corta (mínimo 6 caracteres).';
  }
  if (message.includes('weak password') || message.includes('password strength')) {
    return 'La contraseña es demasiado débil. Usa al menos 6 caracteres.';
  }
  if (message.includes('rate limit') || message.includes('too many requests')) {
    return 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.';
  }
  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.';
  }
  if (message.includes('supabase no está configurado')) {
    return 'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env.';
  }

  return error.message || 'Ocurrió un error inesperado. Inténtalo de nuevo.';
}

const notConfiguredError = () => new Error(
  'Supabase no está configurado. Añade VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env.'
);

/**
 * Registra una cuenta nueva con email y contraseña.
 * @returns {Promise<{data: object|null, error: Error|null}>}
 */
export async function signUp(email, password) {
  if (!isAuthConfigured) {
    return { data: null, error: notConfiguredError() };
  }

  const redirectTo = `${window.location.origin}${window.location.pathname}#/login`;
  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: redirectTo }
    });

    // Si el proyecto no exige confirmación por correo, signUp ya devuelve
    // una sesión activa: se refleja de inmediato en el store.
    if (!error && data && data.session && data.user) {
      setAuthUser(data.user);
    }
    return { data, error };
  } catch (error) {
    return { data: null, error };
  }
}

/**
 * Inicia sesión con email y contraseña.
 * @returns {Promise<{data: object|null, error: Error|null}>}
 */
export async function signIn(email, password) {
  if (!isAuthConfigured) {
    return { data: null, error: notConfiguredError() };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (!error && data && data.user) {
      setAuthUser(data.user);
    }
    return { data, error };
  } catch (error) {
    return { data: null, error };
  }
}

/**
 * Cierra la sesión actual y limpia el usuario del store.
 * @returns {Promise<{error: Error|null}>}
 */
export async function signOut() {
  if (!isAuthConfigured) {
    setAuthUser(null);
    return { error: null };
  }

  try {
    const { error } = await supabase.auth.signOut();
    return { error: error || null };
  } catch (error) {
    return { error };
  } finally {
    // Aunque falle la petición remota, la sesión local se considera cerrada.
    setAuthUser(null);
  }
}

/**
 * Devuelve el usuario autenticado actual o null.
 */
export async function getUser() {
  if (!isAuthConfigured) return null;

  try {
    const { data, error } = await supabase.auth.getUser();
    if (!error && data && data.user) {
      setAuthUser(data.user);
      return data.user;
    }
  } catch (error) {
    // Se intenta recuperar la sesión local persistida más abajo.
  }

  // Si falla la validación remota (p. ej. sin red), conservar la sesión
  // persistida en localStorage para no cerrar sesión al recargar.
  const session = await getSession();
  if (session && session.user) {
    setAuthUser(session.user);
    return session.user;
  }
  return null;
}

/**
 * Devuelve la sesión actual desde el almacenamiento persistente de Supabase.
 */
export async function getSession() {
  if (!isAuthConfigured) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data || !data.session) return null;
    return data.session;
  } catch (error) {
    return null;
  }
}

/**
 * Inicializa la autenticación una sola vez:
 *  - escucha cambios de sesión de Supabase (login, logout, refresh),
 *  - restaura la sesión persistida al recargar la página.
 * Debe esperarse antes de decidir la ruta inicial (equivale a useEffect).
 */
export function initAuth() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!isAuthConfigured) {
      setAuthUser(null);
      store.set('authInitialized', true);
      return null;
    }

    if (!authSubscription) {
      try {
        const { data } = supabase.auth.onAuthStateChange((_event, session) => {
          setAuthUser(session && session.user ? session.user : null);
        });
        authSubscription = data && data.subscription ? data.subscription : null;
      } catch (error) {
        console.warn('[CTI-AR] No se pudo suscribir a los cambios de sesión:', error);
      }
    }

    let user = null;
    try {
      const session = await getSession();
      if (session && session.user) {
        user = session.user;
        // Validar/actualizar el usuario con el servidor; getUser conserva la
        // sesión local si la red falla.
        const verified = await getUser();
        if (verified) user = verified;
      }
    } catch (error) {
      console.warn('[CTI-AR] No se pudo restaurar la sesión:', error);
    }

    setAuthUser(user);
    store.set('authInitialized', true);
    return user;
  })();

  return initPromise;
}
