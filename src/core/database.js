import { createClient } from '@supabase/supabase-js';
import { getTargetReferenceUrl } from '@utils/mindarTargetCompiler';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

/**
 * Solo se crea el cliente si ambas variables están definidas.
 * Esto evita que createClient lance una excepción al arrancar con el .env vacío.
 */
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

const TABLES = { projects: 'projects', analytics: 'project_analytics' };
const TARGET_BUCKET = 'ar-targets';
const ASSET_BUCKET = 'ar-assets';
const STORAGE_BUCKETS = [ASSET_BUCKET, TARGET_BUCKET];
// Tamaño de página de storage.list (Supabase devuelve 100 por defecto).
const STORAGE_LIST_PAGE_SIZE = 100;

const MIME_BY_EXTENSION = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  json: 'application/json',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  mind: 'application/octet-stream'
};

function resolveContentType(file) {
  if (file.type) return file.type;

  const extension = file.name.toLowerCase().split('.').pop();
  return MIME_BY_EXTENSION[extension] || 'application/octet-stream';
}

function isBucketMissingError(error) {
  const code = String(error && error.code || '').toLowerCase();
  const message = String(error && (error.message || error.error) || '').toLowerCase();

  return code === 'nosuchbucket'
    || message.includes('bucket not found')
    || message.includes('nosuchbucket');
}

// PostgREST devuelve PGRST202 cuando la función RPC aún no está en su caché
// de esquema; PostgreSQL usa 42883 si la función no existe.
function isMissingFunctionError(error) {
  const code = String(error && error.code || '').toUpperCase();
  const message = String(error && (error.message || error.details || error.hint) || '').toLowerCase();

  return code === 'PGRST202'
    || code === '42883'
    || code === '404'
    || message.includes('could not find the function')
    || message.includes('record_project_scan');
}

async function uploadToStorage(bucket, file, projectId) {
  const client = getClient();
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${projectId}/${Date.now()}-${safeName}`;

  const { error } = await client.storage
    .from(bucket)
    .upload(path, file, {
      contentType: resolveContentType(file),
      cacheControl: '3600',
      upsert: false
    });

  if (error) throw error;

  const { data } = client.storage.from(bucket).getPublicUrl(path);
  return data.publicUrl;
}

function getClient() {
  if (!supabase) {
    throw new Error(
      'Supabase no está configurado. Define VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en el archivo .env y reinicia Vite.'
    );
  }
  return supabase;
}

/**
 * Crea un proyecto nuevo.
 * @param {string} name
 * @param {Array} sceneData
 * @returns {Promise<object>} Registro creado (incluye id, created_at, etc.)
 */
export async function createProject(name, sceneData = []) {
  const { data, error } = await getClient()
    .from(TABLES.projects)
    .insert({ name, scene_data: sceneData })
    .select()
    .single();

  if (error) throw error;
  return data;
}

/**
 * Obtiene un proyecto por ID.
 * @param {string} id UUID del proyecto
 * @returns {Promise<object>}
 */
export async function getProject(id) {
  const { data, error } = await getClient()
    .from(TABLES.projects)
    .select('*')
    .eq('id', id)
    .single();

  if (error) throw error;
  return data;
}

/**
 * Guarda el estado de la escena (array editorElements) en scene_data (JSONB).
 * @param {string} id UUID del proyecto
 * @param {Array} sceneData
 */
export async function saveProjectScene(id, sceneData) {
  // Sin .select(): el UPDATE no necesita devolver columnas y así evitamos
  // errores de caché de esquema (PGRST204) por columnas no reconocidas.
  const { error } = await getClient()
    .from(TABLES.projects)
    .update({
      scene_data: sceneData,
      updated_at: new Date().toISOString()
    })
    .eq('id', id);

  if (error) throw error;
}

/**
 * Guarda la configuración de marca del proyecto (columnas brand_name y
 * brand_logo_url de la tabla projects).
 * @param {string} id UUID del proyecto
 * @param {{ brandName?: string, brandLogoUrl?: string }} branding
 */
export async function saveProjectBranding(id, { brandName = '', brandLogoUrl = '' } = {}) {
  const name = typeof brandName === 'string' ? brandName.trim() : '';
  const logoUrl = typeof brandLogoUrl === 'string' ? brandLogoUrl.trim() : '';

  // Sin .select(): UPDATE directo por las mismas razones que saveProjectScene.
  const { error } = await getClient()
    .from(TABLES.projects)
    .update({
      brand_name: name || null,
      brand_logo_url: logoUrl || null,
      updated_at: new Date().toISOString()
    })
    .eq('id', id);

  if (error) throw error;
}

/**
 * Lista todos los proyectos, del más reciente al más antiguo.
 * @returns {Promise<Array>}
 */
export async function listProjects() {
  const { data, error } = await getClient()
    .from(TABLES.projects)
    .select('*')
    .order('created_at', { ascending: false });

  if (error) throw error;
  return data ?? [];
}

/**
 * Recorre recursivamente todas las carpetas de un bucket y suma el tamaño
 * (metadata.size) de sus archivos. Las carpetas de Supabase Storage llegan
 * con `id: null`; los archivos siempre tienen id y metadata.
 *
 * @param {object} client Cliente de Supabase
 * @param {string} bucket Nombre del bucket
 * @returns {Promise<number>} Bytes usados en el bucket
 */
async function getBucketUsage(client, bucket) {
  const pendingFolders = [''];
  const visitedFolders = new Set();
  let totalBytes = 0;

  while (pendingFolders.length > 0) {
    const folder = pendingFolders.shift();
    if (visitedFolders.has(folder)) continue;
    visitedFolders.add(folder);

    let offset = 0;

    while (true) {
      const { data, error } = await client.storage
        .from(bucket)
        .list(folder, {
          limit: STORAGE_LIST_PAGE_SIZE,
          offset,
          sortBy: { column: 'name', order: 'asc' }
        });

      if (error) throw error;

      const entries = Array.isArray(data) ? data : [];

      entries.forEach((entry) => {
        if (!entry || !entry.name) return;

        // Archivo marcador que Supabase crea en carpetas vacías.
        if (entry.name === '.emptyFolderPlaceholder') return;

        const childPath = folder ? `${folder}/${entry.name}` : entry.name;

        // Las carpetas no tienen id ni metadata: se listan más adelante.
        if (entry.id == null) {
          pendingFolders.push(childPath);
          return;
        }

        const size = Number(entry.metadata && entry.metadata.size);
        if (Number.isFinite(size) && size > 0) totalBytes += size;
      });

      if (entries.length < STORAGE_LIST_PAGE_SIZE) break;
      offset += entries.length;
    }
  }

  return totalBytes;
}

/**
 * Calcula el almacenamiento total usado en los buckets de la aplicación
 * (ar-assets y ar-targets). Suma metadata.size de todos los archivos,
 * recorriendo las carpetas por proyecto. Si un bucket todavía no existe se
 * cuenta como 0 bytes.
 *
 * @returns {Promise<number>} Total de bytes usados
 */
export async function getStorageUsage() {
  const client = getClient();

  const bucketTotals = await Promise.all(
    STORAGE_BUCKETS.map(async (bucket) => {
      try {
        return await getBucketUsage(client, bucket);
      } catch (error) {
        if (isBucketMissingError(error)) return 0;
        throw error;
      }
    })
  );

  return bucketTotals.reduce((total, bytes) => total + bytes, 0);
}

/**
 * Cuenta las filas de la tabla projects sin descargar los registros
 * (head: true solo solicita el contador exacto).
 *
 * @returns {Promise<number>}
 */
export async function getProjectCount() {
  const { count, error } = await getClient()
    .from(TABLES.projects)
    .select('*', { count: 'exact', head: true });

  if (error) throw error;
  return Math.max(0, Number(count) || 0);
}

/**
 * Elimina un proyecto por ID.
 * @param {string} id UUID del proyecto
 */
export async function deleteProject(id) {
  const { error } = await getClient()
    .from(TABLES.projects)
    .delete()
    .eq('id', id);

  if (error) throw error;
}

/**
 * Actualiza el target MindAR (.mind) asociado a un proyecto.
 * Pasar null restablece el target de ejemplo.
 * @param {string} id UUID del proyecto
 * @param {string|null} targetSrc URL pública del archivo .mind
 */
export async function updateProjectTarget(id, targetSrc) {
  const { error } = await getClient()
    .from(TABLES.projects)
    .update({
      target_src: targetSrc,
      updated_at: new Date().toISOString()
    })
    .eq('id', id);

  if (error) throw error;
}

/**
 * Sube un archivo .mind a Supabase Storage y devuelve su URL pública.
 * @param {File} file
 * @param {string} projectId
 * @returns {Promise<string>}
 */
export async function uploadTargetFile(file, projectId) {
  if (!file) throw new Error('No se seleccionó ningún archivo.');
  if (!file.name.toLowerCase().endsWith('.mind')) {
    throw new Error('El archivo debe tener extensión .mind.');
  }

  return uploadToStorage(TARGET_BUCKET, file, projectId);
}

/**
 * Sube la imagen de referencia del target (.ref.jpg) junto al archivo .mind
 * en el bucket "ar-targets", usando el mismo nombre base que `targetSrc`.
 * El Editor la carga en Modo Preview como guía visual del target.
 *
 * @param {Blob} blob Imagen JPEG normalizada
 * @param {string} targetSrc URL pública del archivo .mind
 * @returns {Promise<string>} URL pública de la imagen de referencia
 */
export async function uploadTargetReference(blob, targetSrc) {
  if (!blob) throw new Error('No hay imagen de referencia para subir.');

  const referenceUrl = getTargetReferenceUrl(targetSrc);
  if (!referenceUrl) {
    throw new Error('El target debe ser un archivo .mind para asociarle una imagen de referencia.');
  }

  const marker = `/object/public/${TARGET_BUCKET}/`;
  const markerIndex = referenceUrl.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error('La URL del target no pertenece al bucket de targets.');
  }

  const path = decodeURIComponent(referenceUrl.slice(markerIndex + marker.length).split(/[?#]/)[0]);
  const client = getClient();

  const { error } = await client.storage
    .from(TARGET_BUCKET)
    .upload(path, blob, {
      contentType: 'image/jpeg',
      cacheControl: '3600',
      upsert: true
    });

  if (error) throw error;

  const { data } = client.storage.from(TARGET_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/**
 * Sube una imagen, un video, una animación Lottie (.json) o un modelo 3D
 * (.glb/.gltf) a Supabase Storage y devuelve su URL pública.
 * @param {File} file
 * @param {string} projectId
 * @returns {Promise<string>}
 */
export async function uploadAssetFile(file, projectId) {
  if (!file) throw new Error('No se seleccionó ningún archivo.');

  const name = file.name.toLowerCase();
  const type = String(file.type || '').toLowerCase();
  const isImage = file.type.startsWith('image/')
    || /\.(png|jpe?g|gif|webp|avif|svg)$/.test(name);
  const isVideo = file.type.startsWith('video/')
    || /\.(mp4|webm|mov|m4v|ogv)$/.test(name);
  const isLottie = name.endsWith('.json');
  const isModel = /\.(glb|gltf)$/.test(name)
    || type === 'model/gltf-binary'
    || type === 'model/gltf+json';

  if (!isImage && !isVideo && !isLottie && !isModel) {
    throw new Error('El archivo debe ser una imagen, un video, una animación Lottie (.json) o un modelo 3D (.glb/.gltf).');
  }

  try {
    return await uploadToStorage(ASSET_BUCKET, file, projectId);
  } catch (error) {
    // Si el bucket dedicado aún no existe, usar el de targets para que la
    // app siga funcionando. Ejecuta supabase/add_asset_bucket.sql para crearlo.
    if (!isBucketMissingError(error)) throw error;

    console.warn(
      'El bucket "ar-assets" no existe todavía. El archivo se guardará en "ar-targets". ' +
      'Ejecuta supabase/add_asset_bucket.sql en Supabase para usar el bucket dedicado.'
    );

    return uploadToStorage(TARGET_BUCKET, file, projectId);
  }
}

/**
 * Registra un escaneo del Player: incrementa projects.scan_count y añade una
 * fila a project_analytics. Usa la función SQL atómica `record_project_scan`
 * (recomendado, requiere supabase/add_analytics.sql) y, si todavía no existe,
 * hace un fallback con update + insert directos.
 *
 * @param {string} projectId UUID del proyecto
 * @param {string|null} countryCode Código ISO-3166 alfa-2 (p. ej. "ES") o null
 * @returns {Promise<number|null>} Nuevo total de escaneos (null si el proyecto no existe)
 */
export async function recordProjectScan(projectId, countryCode = null) {
  if (!projectId) throw new Error('Falta el ID del proyecto para registrar el escaneo.');

  const client = getClient();
  const country = typeof countryCode === 'string' && /^[A-Za-z]{2}$/.test(countryCode)
    ? countryCode.toUpperCase()
    : null;

  const { data, error } = await client.rpc('record_project_scan', {
    p_project_id: projectId,
    p_country_code: country
  });

  if (!error) return data;
  if (!isMissingFunctionError(error)) throw error;

  // Fallback sin función SQL (menos estricto con peticiones concurrentes).
  const { data: current, error: readError } = await client
    .from(TABLES.projects)
    .select('scan_count')
    .eq('id', projectId)
    .maybeSingle();

  if (readError) throw readError;
  if (!current) return null;

  const nextCount = (Number(current.scan_count) || 0) + 1;

  const { error: updateError } = await client
    .from(TABLES.projects)
    .update({ scan_count: nextCount })
    .eq('id', projectId);

  if (updateError) throw updateError;

  const { error: analyticsError } = await client
    .from(TABLES.analytics)
    .insert({ project_id: projectId, country_code: country });

  if (analyticsError) throw analyticsError;

  return nextCount;
}

/**
 * Devuelve los últimos escaneos registrados de un proyecto, del más reciente
 * al más antiguo.
 *
 * @param {string} projectId UUID del proyecto
 * @param {number} [limit=10] Número máximo de registros
 * @returns {Promise<Array<{ id: string, scanned_at: string, country_code: string|null }>>}
 */
export async function listProjectScans(projectId, limit = 10) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 10));

  const { data, error } = await getClient()
    .from(TABLES.analytics)
    .select('id, scanned_at, country_code')
    .eq('project_id', projectId)
    .order('scanned_at', { ascending: false })
    .limit(safeLimit);

  if (error) throw error;
  return data ?? [];
}
