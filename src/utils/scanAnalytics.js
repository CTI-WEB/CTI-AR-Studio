import { recordProjectScan } from '@core/database';

/**
 * Analíticas de escaneos del Player.
 *
 * - Debounce por proyecto en sessionStorage: si el mismo visitante recarga el
 *   Player varias veces en la misma pestaña/sesión, solo cuenta un escaneo
 *   cada `SCAN_DEBOUNCE_MS` (30 min). Si sessionStorage no está disponible
 *   (modo privado muy restrictivo), se usa solo el guard en memoria.
 * - País: detección best-effort por IP con timeout corto y caché de sesión;
 *   si falla o no se puede determinar, se guarda `null`.
 */

export const SCAN_DEBOUNCE_MS = 30 * 60 * 1000;
export const GEO_LOOKUP_URL = 'https://ipwho.is/?fields=country_code';
export const GEO_LOOKUP_TIMEOUT_MS = 2500;

const SCAN_STORAGE_PREFIX = 'cti-ar-scan:';
const GEO_STORAGE_KEY = 'cti-ar-geo-country';

// Guard en memoria (protege también si sessionStorage falla) y llamadas en vuelo.
const memoryScans = new Map();
const pendingScans = new Set();

const readStorage = (key) => {
  try {
    return window.sessionStorage.getItem(key);
  } catch (error) {
    return null;
  }
};

const writeStorage = (key, value) => {
  try {
    window.sessionStorage.setItem(key, value);
  } catch (error) {
    // sessionStorage lleno o bloqueado: el guard en memoria sigue funcionando.
  }
};

export const normalizeCountryCode = (value) => {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
};

const getLastScanAt = (projectId) => {
  const stored = Number(readStorage(`${SCAN_STORAGE_PREFIX}${projectId}`)) || 0;
  const memory = Number(memoryScans.get(projectId)) || 0;
  return Math.max(stored, memory);
};

const wasRecentlyCounted = (projectId, now) => {
  const last = getLastScanAt(projectId);
  return Boolean(last) && (now - last) < SCAN_DEBOUNCE_MS && (now - last) >= 0;
};

const markCounted = (projectId, now) => {
  memoryScans.set(projectId, now);
  writeStorage(`${SCAN_STORAGE_PREFIX}${projectId}`, String(now));
};

let geoLookupPromise = null;

/**
 * Devuelve el código ISO-3166 alfa-2 del país (p. ej. "ES") o null.
 * Best-effort: nunca lanza y no bloquea más de GEO_LOOKUP_TIMEOUT_MS.
 */
export const detectCountryCode = () => {
  if (geoLookupPromise) return geoLookupPromise;

  const cached = readStorage(GEO_STORAGE_KEY);
  if (cached) {
    return Promise.resolve(normalizeCountryCode(cached));
  }

  geoLookupPromise = (async () => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), GEO_LOOKUP_TIMEOUT_MS) : null;

    try {
      const response = await fetch(GEO_LOOKUP_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller ? controller.signal : undefined
      });
      if (!response.ok) return null;

      const data = await response.json();
      const code = normalizeCountryCode(data && (data.country_code || data.countryCode));
      // Cachear también el "sin país" para no repetir la petición en cada recarga.
      writeStorage(GEO_STORAGE_KEY, code || 'NONE');
      return code;
    } catch (error) {
      // Sin red, timeout o bloqueo de terceros: el escaneo se registra sin país.
      return null;
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  })();

  return geoLookupPromise;
};

/**
 * Registra un escaneo del proyecto si no se registró ya en la ventana de
 * debounce. No lanza: los fallos se registran como aviso en consola para no
 * interrumpir nunca la experiencia AR.
 *
 * @param {string} projectId
 * @returns {Promise<{ counted: boolean, reason?: string, scanCount?: number|null }>}
 */
export async function trackProjectScan(projectId) {
  const id = String(projectId || '').trim();
  if (!id) return { counted: false, reason: 'invalid-project' };

  if (wasRecentlyCounted(id, Date.now()) || pendingScans.has(id)) {
    return { counted: false, reason: 'debounced' };
  }

  pendingScans.add(id);
  try {
    const countryCode = await detectCountryCode();

    // Otra pestaña/llamada pudo registrarlo mientras detectábamos el país.
    if (wasRecentlyCounted(id, Date.now())) {
      return { counted: false, reason: 'debounced' };
    }

    const scanCount = await recordProjectScan(id, countryCode);
    if (scanCount === null || scanCount === undefined) {
      return { counted: false, reason: 'not-found' };
    }

    markCounted(id, Date.now());
    return { counted: true, scanCount };
  } catch (error) {
    console.warn(
      '[CTI-AR] No se pudo registrar el escaneo. ' +
      'Ejecuta supabase/add_analytics.sql en Supabase si aún no lo has hecho.',
      error
    );
    return { counted: false, reason: 'error', error };
  } finally {
    pendingScans.delete(id);
  }
}
