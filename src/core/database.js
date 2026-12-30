import { createClient } from '@supabase/supabase-js';
import JSZip from 'jszip';
import FileSaver from 'file-saver';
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

// PostgREST/PostgreSQL devuelven estos códigos cuando una columna aún no
// existe (p. ej. si falta ejecutar una migración SQL).
function isMissingColumnError(error, columnName = '') {
  const code = String(error && error.code || '').toUpperCase();
  const message = String(error && (error.message || error.details || error.hint) || '').toLowerCase();

  const isMissing = code === '42703'
    || code === 'PGRST204'
    || message.includes('schema cache')
    || (message.includes('column') && message.includes('does not exist'));

  if (!isMissing) return false;
  if (!columnName) return true;
  return message.includes(columnName.toLowerCase()) || code === '42703' || code === 'PGRST204';
}

// Marca de URL pública de Supabase Storage (assets/targets subidos).
const STORAGE_OBJECT_MARKER = '/storage/v1/object/';

// Indica si un valor (p. ej. scene_data) referencia algún archivo almacenado
// en Supabase Storage.
function containsStoredAsset(value) {
  if (value === null || value === undefined) return false;
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    return typeof serialized === 'string' && serialized.includes(STORAGE_OBJECT_MARKER);
  } catch (error) {
    return false;
  }
}

/**
 * Actualiza `projects.has_assets` sin bloquear la operación principal. Si la
 * columna todavía no existe (migración pendiente) se ignora el error.
 */
async function markProjectHasAssets(projectId, hasAssets = true) {
  if (!projectId) return;
  try {
    const { error } = await getClient()
      .from(TABLES.projects)
      .update({ has_assets: Boolean(hasAssets) })
      .eq('id', projectId);

    if (error && !isMissingColumnError(error, 'has_assets')) {
      console.warn('[markProjectHasAssets] No se pudo actualizar has_assets:', error);
    }
  } catch (error) {
    if (!isMissingColumnError(error, 'has_assets')) {
      console.warn('[markProjectHasAssets] No se pudo actualizar has_assets:', error);
    }
  }
}

// Inserta un proyecto con has_assets; si la columna aún no existe reintenta
// sin ella para no romper la creación.
async function insertProjectRow(client, payload) {
  let { data, error } = await client
    .from(TABLES.projects)
    .insert(payload)
    .select()
    .single();

  if (error && Object.prototype.hasOwnProperty.call(payload, 'has_assets') && isMissingColumnError(error, 'has_assets')) {
    const fallback = { ...payload };
    delete fallback.has_assets;
    ({ data, error } = await client
      .from(TABLES.projects)
      .insert(fallback)
      .select()
      .single());
  }

  if (error) throw error;
  return data;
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
 * Obtiene el usuario autenticado actual desde Supabase Auth.
 * Lanza un error si no hay sesión para evitar consultas con user nulo.
 */
export async function getAuthenticatedUser() {
  const client = getClient();
  const { data: authData, error: authError } = await client.auth.getUser();
  const user = authData && authData.user;
  console.log('UID del usuario actual:', user?.id);

  if (authError) throw authError;
  if (!user || !user.id) {
    throw new Error('No hay un usuario autenticado. Inicia sesión para ver tus proyectos.');
  }
  return user;
}

/**
 * Crea un proyecto nuevo.
 * @param {string} name
 * @param {Array} sceneData
 * @returns {Promise<object>} Registro creado (incluye id, created_at, etc.)
 */
export async function createProject(name, sceneData = []) {
  const client = getClient();
  const user = await getAuthenticatedUser();
  const { data, error } = await client
    .from(TABLES.projects)
    .insert({ name, scene_data: sceneData, user_id: user.id })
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
 * Marca o desmarca un proyecto como plantilla reutilizable.
 * Requiere la columna `is_template` en la tabla projects
 * (ver supabase/add_templates.sql).
 *
 * @param {string} projectId UUID del proyecto
 * @param {boolean} isTemplate true para guardar como plantilla, false para quitarla
 */
export async function markAsTemplate(projectId, isTemplate) {
  if (!projectId) {
    throw new Error('Falta el ID del proyecto para actualizar la plantilla.');
  }

  const { error } = await getClient()
    .from(TABLES.projects)
    .update({ is_template: Boolean(isTemplate) })
    .eq('id', projectId);

  if (error) throw error;
}

/**
 * Devuelve únicamente los proyectos marcados como plantilla, del más reciente
 * al más antiguo.
 *
 * @returns {Promise<Array>}
 */
export async function getTemplates() {
  const client = getClient();
  const user = await getAuthenticatedUser();
  const { data, error } = await client
    .from(TABLES.projects)
    .select('*')
    .eq('user_id', user.id)
    .eq('is_template', true)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return data ?? [];
}

/**
 * Crea un proyecto nuevo clonando la escena y la configuración de marca de
 * una plantilla existente. El nuevo proyecto nunca se marca como plantilla.
 *
 * @param {string} templateId UUID del proyecto plantilla
 * @param {string} newProjectName Nombre del nuevo proyecto
 * @returns {Promise<object>} Registro creado
 */
export async function createProjectFromTemplate(templateId, newProjectName) {
  const name = typeof newProjectName === 'string' ? newProjectName.trim() : '';
  if (!templateId) {
    throw new Error('Falta el ID de la plantilla.');
  }
  if (!name) {
    throw new Error('El nombre del nuevo proyecto es obligatorio.');
  }

  const user = await getAuthenticatedUser();
  const template = await getProject(templateId);
  const hasAssets = Boolean(template.has_assets)
    || containsStoredAsset(template.scene_data)
    || containsStoredAsset(template.brand_logo_url);

  return insertProjectRow(getClient(), {
    name,
    scene_data: template.scene_data ?? [],
    brand_name: template.brand_name ?? null,
    brand_logo_url: template.brand_logo_url ?? null,
    is_template: false,
    has_assets: hasAssets,
    user_id: user.id
  });
}

/**
 * Guarda el estado de la escena (array editorElements) en scene_data (JSONB).
 * @param {string} id UUID del proyecto
 * @param {Array} sceneData
 */
export async function saveProjectScene(id, sceneData) {
  const client = getClient();

  // Normalizar scene_data a JSON puro: elimina undefined, funciones y
  // cualquier valor no serializable, y evita errores 400 por estructuras
  // cíclicas o tipos inválidos en la columna JSONB. Supabase-js serializa el
  // objeto automáticamente en el cuerpo de la petición, por lo que para JSONB
  // debe enviarse como objeto/array (no como string entrecomillado).
  let updatedSceneData = [];
  try {
    const raw = Array.isArray(sceneData) ? sceneData : [];
    updatedSceneData = JSON.parse(JSON.stringify(raw));
  } catch (serializationError) {
    console.error('Detalle del error de Supabase:', serializationError);
    throw new Error('No se pudo serializar la escena para guardarla.');
  }

  // Actualización limpia: solo scene_data y updated_at. No se envía
  // has_assets ni ningún otro campo que pueda no existir en la tabla.
  const payload = {
    scene_data: updatedSceneData,
    updated_at: new Date().toISOString()
  };

  console.log('Payload a guardar:', payload);
  console.log('Ejecutando update en Supabase con:', payload);

  // Sin .select(): el UPDATE no necesita devolver columnas.
  const { error } = await client
    .from(TABLES.projects)
    .update(payload)
    .eq('id', id);

  if (error) {
    console.error('Detalle del error de Supabase:', error);
    console.error('❌ Error al guardar:', error);
    throw error;
  }
  console.log('✅ Guardado exitoso');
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
  const client = getClient();

  const payload = {
    brand_name: name || null,
    brand_logo_url: logoUrl || null,
    updated_at: new Date().toISOString()
  };

  // Sin .select(): UPDATE directo por las mismas razones que saveProjectScene.
  const { error } = await client
    .from(TABLES.projects)
    .update(payload)
    .eq('id', id);

  if (error) {
    console.error('Detalle del error de Supabase:', error);
    throw error;
  }
}

/**
 * Lista los proyectos del usuario autenticado, del más reciente al más
 * antiguo. Obtiene primero el usuario de Supabase Auth para no consultar
 * nunca con un user nulo y filtra estrictamente por `user_id`.
 *
 * @returns {Promise<Array>}
 */
export async function listProjects() {
  const client = getClient();
  const user = await getAuthenticatedUser();
  const { data, error } = await client
    .from(TABLES.projects)
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false });

  console.log('Proyectos encontrados:', data, 'Error:', error);

  if (error) throw error;
  return data ?? [];
}

/**
 * Lista todas las entradas (archivos y carpetas) de una carpeta de Storage,
 * paginando hasta agotar los resultados.
 *
 * @param {object} client Cliente de Supabase
 * @param {string} bucket Nombre del bucket
 * @param {string} folder Ruta de la carpeta ('' para la raíz)
 * @returns {Promise<Array>}
 */
async function listStorageFolderEntries(client, bucket, folder) {
  const entries = [];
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

    const page = Array.isArray(data) ? data : [];
    entries.push(...page);

    if (page.length < STORAGE_LIST_PAGE_SIZE) break;
    offset += page.length;
  }

  return entries;
}

/**
 * Recorre recursivamente todas las carpetas de un bucket y suma el tamaño
 * (metadata.size) de sus archivos. Las carpetas de Supabase Storage llegan
 * con `id: null`; los archivos siempre tienen id y metadata.
 *
 * Las carpetas de un mismo nivel se listan en paralelo (Promise.all) para
 * evitar una cadena de latencia secuencial por cada proyecto/carpeta.
 *
 * @param {object} client Cliente de Supabase
 * @param {string} bucket Nombre del bucket
 * @returns {Promise<number>} Bytes usados en el bucket
 */
async function getBucketUsage(client, bucket) {
  let pendingFolders = [''];
  const visitedFolders = new Set();
  let totalBytes = 0;

  while (pendingFolders.length > 0) {
    const batch = pendingFolders.filter((folder) => !visitedFolders.has(folder));
    batch.forEach((folder) => visitedFolders.add(folder));
    pendingFolders = [];

    if (!batch.length) break;

    const folderEntries = await Promise.all(
      batch.map(async (folder) => ({
        folder,
        entries: await listStorageFolderEntries(client, bucket, folder)
      }))
    );

    folderEntries.forEach(({ folder, entries }) => {
      entries.forEach((entry) => {
        if (!entry || !entry.name) return;

        // Archivo marcador que Supabase crea en carpetas vacías.
        if (entry.name === '.emptyFolderPlaceholder') return;

        const childPath = folder ? `${folder}/${entry.name}` : entry.name;

        // Las carpetas no tienen id ni metadata: se listan en el siguiente nivel.
        if (entry.id == null) {
          pendingFolders.push(childPath);
          return;
        }

        const size = Number(entry.metadata && entry.metadata.size);
        if (Number.isFinite(size) && size > 0) totalBytes += size;
      });
    });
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
  const client = getClient();
  const user = await getAuthenticatedUser();
  const { count, error } = await client
    .from(TABLES.projects)
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id);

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
 * Lista recursivamente todas las rutas de archivo dentro de una carpeta de
 * Supabase Storage (incluidos los archivos en subcarpetas y los marcadores de
 * carpeta vacía, para que la carpeta desaparezca al eliminarlos).
 *
 * @param {object} client Cliente de Supabase
 * @param {string} bucket Bucket de Storage
 * @param {string} folder Carpeta raíz (p. ej. el id del proyecto)
 * @returns {Promise<string[]>} Rutas completas de los archivos
 */
async function listFolderFilePaths(client, bucket, folder) {
  const pendingFolders = [folder];
  const visitedFolders = new Set();
  const filePaths = [];

  while (pendingFolders.length > 0) {
    const current = pendingFolders.shift();
    if (visitedFolders.has(current)) continue;
    visitedFolders.add(current);

    let offset = 0;

    while (true) {
      const { data, error } = await client.storage
        .from(bucket)
        .list(current, {
          limit: STORAGE_LIST_PAGE_SIZE,
          offset,
          sortBy: { column: 'name', order: 'asc' }
        });

      if (error) throw error;

      const entries = Array.isArray(data) ? data : [];

      entries.forEach((entry) => {
        if (!entry || !entry.name) return;
        const childPath = `${current}/${entry.name}`;

        // Marcador que Supabase crea en carpetas vacías: se incluye para
        // eliminarlo y que la carpeta desaparezca por completo.
        if (entry.name === '.emptyFolderPlaceholder') {
          filePaths.push(childPath);
          return;
        }

        // Las carpetas no tienen id: se recorren para listar su contenido.
        if (entry.id == null) {
          pendingFolders.push(childPath);
          return;
        }

        filePaths.push(childPath);
      });

      if (entries.length < STORAGE_LIST_PAGE_SIZE) break;
      offset += entries.length;
    }
  }

  return filePaths;
}

// Máximo de rutas por llamada a Storage.remove (se trocea si hay más).
const STORAGE_REMOVE_BATCH_SIZE = 100;

// Errores de Storage que indican que el archivo/carpeta/bucket no existe y
// pueden ignorarse al limpiar targets opcionales.
function isStorageNotFoundError(error) {
  const code = String(
    (error && (error.statusCode || error.status || error.code)) || ''
  ).toLowerCase();
  const message = String(
    (error && (error.message || error.error || error.name)) || ''
  ).toLowerCase();

  return code === '404'
    || code === 'not_found'
    || code === 'nosuchbucket'
    || code === 'nosuchkey'
    || message.includes('not found')
    || message.includes('no such file')
    || message.includes('no such object')
    || message.includes('does not exist')
    || message.includes('bucket not found');
}

/**
 * Extrae la ruta dentro de un bucket a partir de una URL pública/firmada de
 * Supabase Storage o de una ruta relativa guardada en `target_src`.
 * Devuelve '' si el valor no pertenece al bucket indicado.
 */
function resolveStoragePathFromTargetSrc(targetSrc, bucket) {
  if (typeof targetSrc !== 'string') return '';
  const raw = targetSrc.trim();
  if (!raw) return '';

  let pathPart = '';

  // URL tipo .../storage/v1/object/public/<bucket>/<ruta>,
  // .../object/sign/<bucket>/<ruta> o .../object/authenticated/<bucket>/<ruta>.
  try {
    const marker = new RegExp(`/object/(?:(?:public|sign|authenticated)/)?${bucket}/([^?#]+)`);
    const match = raw.match(marker);
    if (match) pathPart = match[1];
  } catch (error) {
    // Si la expresión fallara, se intenta con la ruta relativa.
  }

  if (!pathPart) {
    const cleaned = raw.split(/[?#]/)[0].replace(/^\/+/, '');
    const prefix = `${bucket}/`;
    if (cleaned.startsWith(prefix)) {
      pathPart = cleaned.slice(prefix.length);
    } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned) && cleaned.endsWith('.mind')) {
      // Algunos proyectos guardan directamente la ruta relativa del bucket.
      pathPart = cleaned;
    }
  }

  if (!pathPart) return '';

  try {
    return decodeURIComponent(pathPart).replace(/^\/+/, '');
  } catch (error) {
    return pathPart.replace(/^\/+/, '');
  }
}

// Deriva la ruta de la imagen de referencia `.ref.jpg` a partir del `.mind`.
function getTargetReferencePath(targetPath) {
  if (!targetPath) return '';
  if (/\.mind$/i.test(targetPath)) return targetPath.replace(/\.mind$/i, '.ref.jpg');
  if (/\.ref\.jpg$/i.test(targetPath)) return targetPath;
  return `${targetPath}.ref.jpg`;
}

async function safeListFolderFilePaths(client, bucket, folder) {
  try {
    return await listFolderFilePaths(client, bucket, folder);
  } catch (error) {
    if (isStorageNotFoundError(error)) return [];
    throw error;
  }
}

async function safeListRootProjectFiles(client, bucket, projectId) {
  try {
    return await listRootProjectFiles(client, bucket, projectId);
  } catch (error) {
    if (isStorageNotFoundError(error)) return [];
    throw error;
  }
}

/**
 * Lista en la raíz del bucket los archivos sueltos que pertenecen a un
 * proyecto (por si algún archivo antiguo quedó fuera de la carpeta projectId).
 * Se consideran del proyecto los nombres que contienen su UUID.
 *
 * @param {object} client Cliente de Supabase
 * @param {string} bucket Bucket de Storage
 * @param {string} projectId UUID del proyecto
 * @returns {Promise<string[]>} Rutas de archivos sueltos en la raíz
 */
async function listRootProjectFiles(client, bucket, projectId) {
  const rootPaths = [];
  let offset = 0;

  while (true) {
    const { data, error } = await client.storage
      .from(bucket)
      .list('', {
        limit: STORAGE_LIST_PAGE_SIZE,
        offset,
        sortBy: { column: 'name', order: 'asc' }
      });

    if (error) throw error;

    const entries = Array.isArray(data) ? data : [];

    entries.forEach((entry) => {
      if (!entry || !entry.name) return;
      // Las carpetas se recorren por separado (la carpeta del proyecto ya se
      // lista con listFolderFilePaths); aquí solo interesan archivos raíz.
      if (entry.id == null) return;
      if (entry.name.includes(projectId)) rootPaths.push(entry.name);
    });

    if (entries.length < STORAGE_LIST_PAGE_SIZE) break;
    offset += entries.length;
  }

  return rootPaths;
}

// ---------------------------------------------------------------------------
// Exportación de proyectos a ZIP
// ---------------------------------------------------------------------------

function isPlaceholderStoragePath(filePath) {
  return /(^|\/)\.emptyFolderPlaceholder$/i.test(String(filePath || ''));
}

function getArchiveRelativePath(filePath, projectFolder) {
  const prefix = `${projectFolder}/`;
  if (filePath.startsWith(prefix)) return filePath.slice(prefix.length);
  const segments = filePath.split('/');
  return segments[segments.length - 1] || filePath;
}

function getUniqueArchivePath(archivePath, usedPaths) {
  if (!usedPaths.has(archivePath.toLowerCase())) {
    usedPaths.add(archivePath.toLowerCase());
    return archivePath;
  }

  const slash = archivePath.lastIndexOf('/');
  const dir = slash >= 0 ? archivePath.slice(0, slash + 1) : '';
  const fileName = slash >= 0 ? archivePath.slice(slash + 1) : archivePath;
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';

  let counter = 2;
  let candidate = '';
  do {
    candidate = `${dir}${base}-${counter}${ext}`;
    counter += 1;
  } while (usedPaths.has(candidate.toLowerCase()));

  usedPaths.add(candidate.toLowerCase());
  return candidate;
}

function sanitizeFileNamePart(value, fallback = 'sin-nombre') {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return normalized || fallback;
}

function getExportDateStamp(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function downloadStorageBlob(client, bucket, filePath, { optional = false } = {}) {
  const { data, error } = await client.storage.from(bucket).download(filePath);

  if (error) {
    if (optional && isStorageNotFoundError(error)) {
      console.warn(
        `[exportProjectAsZip] Archivo no encontrado en "${bucket}", se omite: ${filePath}`,
        error
      );
      return null;
    }
    throw error;
  }

  if (!data) {
    if (optional) {
      console.warn(`[exportProjectAsZip] Archivo vacío o inexistente en "${bucket}", se omite: ${filePath}`);
      return null;
    }
    throw new Error(`No se pudo descargar el archivo "${filePath}" de "${bucket}".`);
  }

  return data;
}

async function toZipContent(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }
  if (data && typeof data.arrayBuffer === 'function') {
    return data.arrayBuffer();
  }
  return data;
}

function saveZipBlob(blob, fileName) {
  const saveAs = FileSaver && typeof FileSaver.saveAs === 'function'
    ? FileSaver.saveAs
    : FileSaver && FileSaver.default && typeof FileSaver.default.saveAs === 'function'
      ? FileSaver.default.saveAs
      : null;

  if (!saveAs) {
    throw new Error('No se pudo iniciar la descarga del archivo ZIP.');
  }

  saveAs(blob, fileName);
}

/**
 * Exporta un proyecto completo a un archivo ZIP y lo descarga en el navegador.
 *
 * Contenido del ZIP:
 * - project.json: registro completo del proyecto (metadata de la tabla projects)
 * - assets/...: todos los archivos del proyecto en el bucket ar-assets
 * - target/...: archivos del proyecto en ar-targets (target .mind y .ref.jpg)
 *
 * @param {string} projectId UUID del proyecto
 * @returns {Promise<{ fileName: string, blob: Blob, project: object, assets: Array, targets: Array }>}
 */
export async function exportProjectAsZip(projectId) {
  if (!projectId) {
    throw new Error('Falta el ID del proyecto para exportar.');
  }

  const client = getClient();
  const project = await getProject(projectId);
  const projectFolder = String(project.id || projectId);

  // Assets: carpeta del proyecto + archivos sueltos en la raíz que lo incluyan.
  const [assetFolderFiles, assetRootFiles] = await Promise.all([
    safeListFolderFilePaths(client, ASSET_BUCKET, projectFolder),
    safeListRootProjectFiles(client, ASSET_BUCKET, projectFolder)
  ]);
  const assetPaths = Array.from(new Set([...assetFolderFiles, ...assetRootFiles]))
    .filter((filePath) => !isPlaceholderStoragePath(filePath));

  // Targets: carpeta del proyecto + ruta de target_src + su .ref.jpg.
  const [targetFolderFiles, targetRootFiles] = await Promise.all([
    safeListFolderFilePaths(client, TARGET_BUCKET, projectFolder),
    safeListRootProjectFiles(client, TARGET_BUCKET, projectFolder)
  ]);
  const targetPaths = new Set([...targetFolderFiles, ...targetRootFiles]);

  if (project.target_src) {
    const targetPath = resolveStoragePathFromTargetSrc(project.target_src, TARGET_BUCKET);
    if (targetPath) {
      targetPaths.add(targetPath);
      const referencePath = getTargetReferencePath(targetPath);
      if (referencePath) targetPaths.add(referencePath);
    } else {
      console.warn(
        `[exportProjectAsZip] target_src no pertenece a "${TARGET_BUCKET}", se ignora:`,
        project.target_src
      );
    }
  }

  const targetPathsList = Array.from(targetPaths)
    .filter((filePath) => !isPlaceholderStoragePath(filePath));

  const zip = new JSZip();
  zip.file('project.json', JSON.stringify(project, null, 2));
  zip.folder('assets');
  zip.folder('target');

  const usedArchivePaths = new Set(['project.json']);
  const exportedAssets = [];
  const exportedTargets = [];

  for (const filePath of assetPaths) {
    const data = await downloadStorageBlob(client, ASSET_BUCKET, filePath, { optional: true });
    if (!data) continue;

    const relativePath = getArchiveRelativePath(filePath, projectFolder);
    const archivePath = getUniqueArchivePath(`assets/${relativePath}`, usedArchivePaths);
    zip.file(archivePath, await toZipContent(data));
    exportedAssets.push({ source: filePath, path: archivePath });
  }

  for (const filePath of targetPathsList) {
    const data = await downloadStorageBlob(client, TARGET_BUCKET, filePath, { optional: true });
    if (!data) continue;

    const relativePath = getArchiveRelativePath(filePath, projectFolder);
    const archivePath = getUniqueArchivePath(`target/${relativePath}`, usedArchivePaths);
    zip.file(archivePath, await toZipContent(data));
    exportedTargets.push({ source: filePath, path: archivePath });
  }

  console.log(
    `[exportProjectAsZip] Proyecto ${projectFolder}: ${exportedAssets.length} asset(s) y ` +
    `${exportedTargets.length} archivo(s) de target incluidos en el ZIP.`
  );

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
  const fileName = `proyecto-${sanitizeFileNamePart(project.name)}-${getExportDateStamp()}.zip`;
  saveZipBlob(blob, fileName);

  return {
    fileName,
    blob,
    project,
    assets: exportedAssets,
    targets: exportedTargets
  };
}

// ---------------------------------------------------------------------------
// Importación de proyectos desde ZIP
// ---------------------------------------------------------------------------

function createImportError(message, cause) {
  const error = new Error(message);
  error.name = 'ProjectImportError';
  if (cause) error.cause = cause;
  return error;
}

function generateUuid() {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  // Versión 4 y variante RFC 4122
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getRandomToken(length = 6) {
  let token = '';
  while (token.length < length) {
    token += Math.random().toString(36).slice(2);
  }
  return token.slice(0, length);
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    return value;
  }
}

function resolveContentTypeByName(fileName) {
  const extension = String(fileName || '').toLowerCase().split('.').pop();
  return MIME_BY_EXTENSION[extension] || 'application/octet-stream';
}

function sanitizeStorageFileName(fileName, fallback = 'archivo') {
  const baseName = String(fileName || '').split('/').pop() || '';
  const safe = baseName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return safe || fallback;
}

function getUniqueFileName(fileName, usedNames) {
  const safe = sanitizeStorageFileName(fileName);
  if (!usedNames.has(safe.toLowerCase())) {
    usedNames.add(safe.toLowerCase());
    return safe;
  }

  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';

  let counter = 2;
  let candidate = '';
  do {
    candidate = `${base}-${counter}${ext}`;
    counter += 1;
  } while (usedNames.has(candidate.toLowerCase()));

  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function resolveUniqueProjectName(projectName, existingNames) {
  const baseName = (typeof projectName === 'string' ? projectName.trim() : '') || 'Proyecto importado';
  const used = new Set(
    (existingNames || [])
      .map((name) => String(name || '').trim().toLowerCase())
      .filter(Boolean)
  );

  if (!used.has(baseName.toLowerCase())) return baseName;

  let candidate = `${baseName}-importado`;
  if (!used.has(candidate.toLowerCase())) return candidate;

  let counter = 2;
  do {
    candidate = `${baseName}-importado-${counter}`;
    counter += 1;
  } while (used.has(candidate.toLowerCase()));

  return candidate;
}

async function uploadImportedEntry(client, bucket, storagePath, zipEntry, fileName) {
  const content = await zipEntry.async('blob');

  const { error } = await client.storage
    .from(bucket)
    .upload(storagePath, content, {
      contentType: resolveContentTypeByName(fileName),
      cacheControl: '3600',
      upsert: false
    });

  if (error) throw error;

  const { data } = client.storage.from(bucket).getPublicUrl(storagePath);
  return data.publicUrl;
}

async function removeUploadedFilesBestEffort(client, bucket, paths) {
  if (!Array.isArray(paths) || paths.length === 0) return;

  for (let i = 0; i < paths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
    const batch = paths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
    try {
      await client.storage.from(bucket).remove(batch);
    } catch (error) {
      console.warn(`[importProjectFromZip] No se pudieron limpiar archivos temporales en "${bucket}":`, error);
    }
  }
}

/**
 * Importa un proyecto completo desde un archivo ZIP exportado por
 * exportProjectAsZip:
 * - project.json: metadata del proyecto (name, scene_data, brand_name, brand_logo_url, target_src)
 * - assets/...: archivos multimedia que se suben a ar-assets/<nuevoId>/
 * - target/...: target .mind + .ref.jpg que se suben a ar-targets/<nuevoId>/
 *
 * Genera un ID nuevo, resuelve conflictos de nombre con sufijo "-importado"
 * y actualiza las URLs de los assets dentro de scene_data.
 *
 * @param {File|Blob} file Archivo ZIP
 * @param {{ onProgress?: (status: string) => void }} [options]
 * @returns {Promise<object>} Proyecto creado
 */
export async function importProjectFromZip(file, options = {}) {
  const reportProgress = (status) => {
    if (typeof options.onProgress !== 'function') return;
    try {
      options.onProgress(status);
    } catch (error) {
      console.warn('[importProjectFromZip] Error en onProgress:', error);
    }
  };

  if (!file) {
    throw createImportError('Archivo inválido');
  }
  if (typeof file.name === 'string' && file.name.trim() && !/\.zip$/i.test(file.name.trim())) {
    throw createImportError('Archivo inválido');
  }

  reportProgress('Leyendo archivo...');

  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (error) {
    console.error('[importProjectFromZip] No se pudo leer el ZIP:', error);
    throw createImportError('Archivo inválido', error);
  }

  const projectJsonEntry = zip.file('project.json');
  if (!projectJsonEntry) {
    console.error('[importProjectFromZip] El ZIP no contiene project.json en la raíz.');
    throw createImportError('Archivo inválido');
  }

  let parsed;
  try {
    parsed = JSON.parse(await projectJsonEntry.async('string'));
  } catch (error) {
    console.error('[importProjectFromZip] project.json no es un JSON válido:', error);
    throw createImportError('Archivo inválido', error);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createImportError('Archivo inválido');
  }

  const assetEntries = [];
  const targetEntries = [];

  zip.forEach((relativePath, entry) => {
    if (!entry || entry.dir) return;
    const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.startsWith('__MACOSX/')) return;

    if (normalized.startsWith('assets/')) {
      const relPath = normalized.slice('assets/'.length);
      if (!relPath || isPlaceholderStoragePath(relPath)) return;
      assetEntries.push({ entry, relPath });
      return;
    }

    if (normalized.startsWith('target/')) {
      const relPath = normalized.slice('target/'.length);
      if (!relPath || isPlaceholderStoragePath(relPath)) return;
      targetEntries.push({ entry, relPath });
    }
  });

  assetEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  targetEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const client = getClient();

  let existingProjects;
  try {
    existingProjects = await listProjects();
  } catch (error) {
    console.error('[importProjectFromZip] No se pudo consultar los proyectos existentes:', error);
    throw createImportError('Error al crear el proyecto', error);
  }

  const projectName = resolveUniqueProjectName(
    parsed.name,
    (Array.isArray(existingProjects) ? existingProjects : []).map((project) => project && project.name)
  );
  const newProjectId = generateUuid();
  const uploadToken = `${Date.now()}-${getRandomToken()}`;
  const uploadedAssetPaths = [];
  const uploadedTargetPaths = [];
  const assetUrlByKey = new Map();
  const targetUrlByRelPath = new Map();

  const registerAssetKey = (key, url) => {
    const cleanKey = String(key || '').replace(/^\/+/, '').toLowerCase();
    if (cleanKey && !assetUrlByKey.has(cleanKey)) assetUrlByKey.set(cleanKey, url);
  };

  // -------------------------------------------------------------------------
  // Subida de archivos (assets + targets) a las carpetas del nuevo proyecto
  // -------------------------------------------------------------------------
  reportProgress('Subiendo assets...');

  try {
    const usedAssetNames = new Set();
    for (let index = 0; index < assetEntries.length; index += 1) {
      const { entry, relPath } = assetEntries[index];
      const baseName = sanitizeStorageFileName(relPath);
      const uniqueName = getUniqueFileName(`${uploadToken}-${index}-${baseName}`, usedAssetNames);
      const storagePath = `${newProjectId}/${uniqueName}`;

      const publicUrl = await uploadImportedEntry(client, ASSET_BUCKET, storagePath, entry, baseName);
      uploadedAssetPaths.push(storagePath);

      // Claves para remapear URLs antiguas: ruta relativa completa,
      // ruta sin la primera carpeta (projectId antiguo) y basename.
      registerAssetKey(relPath, publicUrl);
      const segments = relPath.split('/').filter(Boolean);
      if (segments.length > 1) registerAssetKey(segments.slice(1).join('/'), publicUrl);
      if (segments.length > 0) registerAssetKey(segments[segments.length - 1], publicUrl);
    }
  } catch (error) {
    console.error('[importProjectFromZip] Error subiendo assets:', error);
    await removeUploadedFilesBestEffort(client, ASSET_BUCKET, uploadedAssetPaths);
    throw createImportError('Error al subir assets', error);
  }

  let newTargetSrc = null;
  try {
    // Determinar qué archivo del ZIP corresponde al target principal.
    let primaryTargetEntry = null;
    if (parsed.target_src) {
      const oldTargetPath = resolveStoragePathFromTargetSrc(parsed.target_src, TARGET_BUCKET);
      if (oldTargetPath) {
        const decodedPath = safeDecodeURIComponent(oldTargetPath).replace(/^\/+/, '');
        const segs = decodedPath.split('/').filter(Boolean);
        const candidates = new Set([
          decodedPath.toLowerCase(),
          segs.length > 1 ? segs.slice(1).join('/').toLowerCase() : '',
          segs.length > 0 ? segs[segs.length - 1].toLowerCase() : ''
        ]);
        candidates.delete('');

        primaryTargetEntry = targetEntries.find(({ relPath }) => (
          /\.mind$/i.test(relPath) && candidates.has(relPath.toLowerCase())
        )) || null;
      }
    }
    if (!primaryTargetEntry) {
      primaryTargetEntry = targetEntries.find(({ relPath }) => /\.mind$/i.test(relPath)) || null;
    }

    const usedTargetNames = new Set();
    for (const { entry, relPath } of targetEntries) {
      const baseName = sanitizeStorageFileName(relPath);
      const uniqueName = getUniqueFileName(`${uploadToken}-${baseName}`, usedTargetNames);
      const storagePath = `${newProjectId}/${uniqueName}`;

      const publicUrl = await uploadImportedEntry(client, TARGET_BUCKET, storagePath, entry, baseName);
      uploadedTargetPaths.push(storagePath);
      targetUrlByRelPath.set(relPath, publicUrl);
    }

    if (primaryTargetEntry) {
      newTargetSrc = targetUrlByRelPath.get(primaryTargetEntry.relPath) || null;
    }
  } catch (error) {
    console.error('[importProjectFromZip] Error subiendo targets:', error);
    await removeUploadedFilesBestEffort(client, ASSET_BUCKET, uploadedAssetPaths);
    await removeUploadedFilesBestEffort(client, TARGET_BUCKET, uploadedTargetPaths);
    throw createImportError('Error al subir el target', error);
  }

  // -------------------------------------------------------------------------
  // Remapeo de URLs de assets en scene_data (y logo de marca si aplica)
  // -------------------------------------------------------------------------
  const resolveNewAssetUrl = (value) => {
    if (typeof value !== 'string') return value;

    const raw = value.trim();
    if (!raw) return value;

    const candidates = [];
    const addCandidate = (candidatePath) => {
      const clean = String(candidatePath || '').replace(/^\/+/, '').split(/[?#]/)[0];
      if (!clean) return;
      const decoded = safeDecodeURIComponent(clean);
      candidates.push(decoded);
      const segments = decoded.split('/').filter(Boolean);
      if (segments.length > 1) candidates.push(segments.slice(1).join('/'));
      if (segments.length > 0) candidates.push(segments[segments.length - 1]);
    };

    const storagePath = resolveStoragePathFromTargetSrc(raw, ASSET_BUCKET);
    if (storagePath) addCandidate(storagePath);

    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      const clean = raw.split(/[?#]/)[0].replace(/^\/+/, '');
      if (clean.startsWith(`${ASSET_BUCKET}/`)) {
        addCandidate(clean.slice(ASSET_BUCKET.length + 1));
      } else {
        addCandidate(clean);
      }
    }

    for (const candidate of candidates) {
      const mapped = assetUrlByKey.get(candidate.toLowerCase());
      if (mapped) return mapped;
    }

    return value;
  };

  const remapSceneData = (value) => {
    if (typeof value === 'string') return resolveNewAssetUrl(value);
    if (Array.isArray(value)) return value.map(remapSceneData);
    if (value && typeof value === 'object') {
      const result = {};
      Object.keys(value).forEach((key) => {
        result[key] = remapSceneData(value[key]);
      });
      return result;
    }
    return value;
  };

  const sourceSceneData = Array.isArray(parsed.scene_data) ? parsed.scene_data : [];
  const remappedSceneData = remapSceneData(sourceSceneData);
  const brandLogoUrl = typeof parsed.brand_logo_url === 'string' && parsed.brand_logo_url.trim()
    ? resolveNewAssetUrl(parsed.brand_logo_url)
    : (parsed.brand_logo_url ?? null);

  // -------------------------------------------------------------------------
  // Creación del proyecto con el nuevo ID y las URLs actualizadas
  // -------------------------------------------------------------------------
  reportProgress('Creando proyecto...');

  let createdProject;
  try {
    const user = await getAuthenticatedUser();
    createdProject = await insertProjectRow(client, {
      id: newProjectId,
      name: projectName,
      scene_data: remappedSceneData,
      brand_name: parsed.brand_name ?? null,
      brand_logo_url: brandLogoUrl,
      target_src: newTargetSrc,
      is_template: false,
      has_assets: uploadedAssetPaths.length > 0
        || containsStoredAsset(remappedSceneData)
        || containsStoredAsset(brandLogoUrl),
      user_id: user.id
    });
  } catch (error) {
    console.error('[importProjectFromZip] Error creando el proyecto en Supabase:', error);
    await removeUploadedFilesBestEffort(client, ASSET_BUCKET, uploadedAssetPaths);
    await removeUploadedFilesBestEffort(client, TARGET_BUCKET, uploadedTargetPaths);
    throw createImportError('Error al crear el proyecto', error);
  }

  console.log(
    `[importProjectFromZip] Proyecto "${projectName}" (${newProjectId}) importado con ` +
    `${uploadedAssetPaths.length} asset(s) y ${uploadedTargetPaths.length} archivo(s) de target.`
  );

  return createdProject;
}

/**
 * Elimina un proyecto y todos los archivos asociados:
 * - ar-assets: carpeta `<projectId>/` (y archivos sueltos en la raíz que
 *   contengan el projectId).
 * - ar-targets: carpeta `<projectId>/`, ruta indicada por `target_src` y su
 *   imagen de referencia `.ref.jpg` (más archivos sueltos en la raíz).
 *
 * Si falla la eliminación de archivos o targets se registra el error, pero el
 * proyecto se elimina igualmente.
 *
 * @param {string} projectId UUID del proyecto
 * @returns {Promise<{ deletedFiles: number, filesError: Error|null, deletedTargetFiles: number, targetsError: Error|null }>}
 */
export async function deleteProjectWithAssets(projectId) {
  if (!projectId) {
    throw new Error('Falta el ID del proyecto para eliminar.');
  }

  const client = getClient();
  const projectFolder = String(projectId);
  let deletedFiles = 0;
  let filesError = null;
  let deletedTargetFiles = 0;
  let targetsError = null;

  // Leer target_src antes de borrar la fila para localizar el .mind y su .ref.jpg.
  let targetSrc = '';
  try {
    const { data: projectRow, error: targetRowError } = await client
      .from(TABLES.projects)
      .select('target_src')
      .eq('id', projectId)
      .maybeSingle();

    if (targetRowError) {
      console.error(
        `[deleteProjectWithAssets] No se pudo leer target_src del proyecto ${projectId}:`,
        targetRowError
      );
    } else if (projectRow && typeof projectRow.target_src === 'string') {
      targetSrc = projectRow.target_src;
    }
  } catch (error) {
    console.error(
      `[deleteProjectWithAssets] Error leyendo target_src del proyecto ${projectId}:`,
      error
    );
  }

  try {
    // Estructura esperada: ar-assets/<projectId>/<archivo>. Se lista esa
    // carpeta de forma recursiva y, como respaldo, se buscan archivos sueltos
    // en la raíz del bucket que contengan el projectId en su nombre.
    const folderFiles = await listFolderFilePaths(client, ASSET_BUCKET, projectFolder);
    const rootFiles = await listRootProjectFiles(client, ASSET_BUCKET, projectFolder);
    const filePaths = Array.from(new Set([...folderFiles, ...rootFiles]));

    console.log(
      `[deleteProjectWithAssets] Proyecto ${projectFolder}: carpeta esperada "${projectFolder}/" en "${ASSET_BUCKET}". ` +
      `Encontrados ${folderFiles.length} archivo(s) en la carpeta y ${rootFiles.length} en la raíz del bucket.`
    );
    console.log(`[deleteProjectWithAssets] Archivos encontrados:`, filePaths);
    if (rootFiles.length > 0) {
      console.log(
        `[deleteProjectWithAssets] Archivos en la raíz del bucket asociados al proyecto:`,
        rootFiles
      );
    }

    for (let i = 0; i < filePaths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
      const batch = filePaths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
      console.log(`[deleteProjectWithAssets] Eliminando archivos:`, batch);

      const { data, error } = await client.storage.from(ASSET_BUCKET).remove(batch);
      console.log(
        `[deleteProjectWithAssets] Resultado de eliminar ${batch.length} archivo(s):`,
        { eliminados: data, error: error || null }
      );

      if (error) throw error;
      deletedFiles += batch.length;
    }

    if (filePaths.length === 0) {
      console.log(`[deleteProjectWithAssets] No hay archivos que eliminar para el proyecto ${projectFolder}.`);
    }
  } catch (error) {
    filesError = error;
    console.error(
      `Error eliminando los archivos del proyecto ${projectId} en "${ASSET_BUCKET}"; se continuará con la eliminación del proyecto:`,
      error
    );
  }

  // -----------------------------------------------------------------------
  // Targets: ar-targets/<projectId>/... y/o ruta de target_src (+ .ref.jpg)
  // -----------------------------------------------------------------------
  try {
    const folderTargetFiles = await safeListFolderFilePaths(client, TARGET_BUCKET, projectFolder);
    const rootTargetFiles = await safeListRootProjectFiles(client, TARGET_BUCKET, projectFolder);
    const targetPaths = new Set([...folderTargetFiles, ...rootTargetFiles]);

    if (targetSrc) {
      const targetPath = resolveStoragePathFromTargetSrc(targetSrc, TARGET_BUCKET);
      if (targetPath) {
        targetPaths.add(targetPath);
        const referencePath = getTargetReferencePath(targetPath);
        if (referencePath) targetPaths.add(referencePath);
      } else {
        console.log(
          `[deleteProjectWithAssets] target_src no pertenece a "${TARGET_BUCKET}" (se ignora):`,
          targetSrc
        );
      }
    }

    const targetFilePaths = Array.from(targetPaths);

    console.log(
      `[deleteProjectWithAssets] Targets encontrados para el proyecto ${projectFolder} en "${TARGET_BUCKET}":`,
      targetFilePaths
    );

    for (let i = 0; i < targetFilePaths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
      const batch = targetFilePaths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
      console.log(`[deleteProjectWithAssets] Eliminando targets:`, batch);

      try {
        const { data, error } = await client.storage.from(TARGET_BUCKET).remove(batch);

        if (error) {
          if (isStorageNotFoundError(error)) {
            console.log(
              `[deleteProjectWithAssets] Targets no encontrados (404 ignorado) en "${TARGET_BUCKET}":`,
              { solicitados: batch, error: error.message || error }
            );
            continue;
          }
          throw error;
        }

        const removedTargets = Array.isArray(data) && data.length > 0
          ? data.map((item) => (item && (item.name || item.path || item.id)) || item)
          : batch;

        console.log(
          `[deleteProjectWithAssets] Targets eliminados de "${TARGET_BUCKET}":`,
          removedTargets
        );
        deletedTargetFiles += batch.length;
      } catch (removeError) {
        if (isStorageNotFoundError(removeError)) {
          console.log(
            `[deleteProjectWithAssets] Targets no encontrados (404 ignorado) en "${TARGET_BUCKET}":`,
            { solicitados: batch, error: removeError.message || removeError }
          );
          continue;
        }
        throw removeError;
      }
    }

    if (targetFilePaths.length === 0) {
      console.log(
        `[deleteProjectWithAssets] No hay archivos de target para el proyecto ${projectFolder} en "${TARGET_BUCKET}".`
      );
    }
  } catch (error) {
    if (isStorageNotFoundError(error)) {
      console.log(
        `[deleteProjectWithAssets] Sin targets para el proyecto ${projectFolder} en "${TARGET_BUCKET}" (404 ignorado).`
      );
    } else {
      targetsError = error;
      console.error(
        `Error eliminando los targets del proyecto ${projectId} en "${TARGET_BUCKET}"; se continuará con la eliminación del proyecto:`,
        error
      );
    }
  }

  const { error: projectError } = await client
    .from(TABLES.projects)
    .delete()
    .eq('id', projectId);

  if (projectError) throw projectError;

  return { deletedFiles, filesError, deletedTargetFiles, targetsError };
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

  let publicUrl;
  try {
    publicUrl = await uploadToStorage(ASSET_BUCKET, file, projectId);
  } catch (error) {
    // Si el bucket dedicado aún no existe, usar el de targets para que la
    // app siga funcionando. Ejecuta supabase/add_asset_bucket.sql para crearlo.
    if (!isBucketMissingError(error)) throw error;

    console.warn(
      'El bucket "ar-assets" no existe todavía. El archivo se guardará en "ar-targets". ' +
      'Ejecuta supabase/add_asset_bucket.sql en Supabase para usar el bucket dedicado.'
    );

    publicUrl = await uploadToStorage(TARGET_BUCKET, file, projectId);
  }

  // El proyecto ya tiene al menos un asset subido.
  await markProjectHasAssets(projectId, true);
  return publicUrl;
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
