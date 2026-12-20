/**
 * services/supabaseStorageService.js
 * Backend Supabase Storage client for generating temporary signed upload URLs
 * and verifying uploaded objects without exposing service_role keys to the client.
 */

const { createClient } = require('@supabase/supabase-js');
const { STORAGE_CONFIG } = require('../constants/recordingConstants');

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
const supabaseServiceKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_KEY ||
  '';

let supabaseClient = null;

if (supabaseUrl && supabaseServiceKey) {
  try {
    supabaseClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    console.log('[SUPABASE STORAGE] Initialized Supabase Admin client for signed upload authorization.');
  } catch (err) {
    console.error('[SUPABASE STORAGE] Failed to initialize Supabase client:', err.message);
  }
} else {
  console.log('[SUPABASE STORAGE] Running in standard storage mode. (SUPABASE_URL / SERVICE_ROLE_KEY not configured in env).');
}

/**
 * Generate a temporary signed upload URL for a specific chunk storage path.
 * @param {Object} params
 * @param {string} params.bucketName
 * @param {string} params.storagePath
 * @param {number} [params.expiresInSeconds=900]
 * @returns {Promise<{ uploadUrl: string, token?: string, path: string }>}
 */
async function createSignedChunkUploadUrl({
  bucketName = STORAGE_CONFIG.DEFAULT_BUCKET,
  storagePath,
  expiresInSeconds = 900,
}) {
  if (!storagePath) {
    throw new Error('storagePath is required to generate signed upload URL');
  }

  if (supabaseClient) {
    const { data, error } = await supabaseClient.storage
      .from(bucketName)
      .createSignedUploadUrl(storagePath);

    if (error) {
      console.error(`[SUPABASE STORAGE] Error generating signed upload URL for ${storagePath}:`, error.message);
      throw new Error(`Supabase Storage signed URL creation failed: ${error.message}`);
    }

    // In Supabase JS, data contains signedUrl (and optionally token)
    return {
      uploadUrl: data.signedUrl,
      token: data.token || null,
      path: data.path || storagePath,
    };
  }

  // Development Fallback: Standard direct upload target URL
  const baseEndpoint = process.env.STORAGE_DIRECT_ENDPOINT || `${process.env.FRONTEND_URL || 'http://localhost:5173'}/storage/mock-upload`;
  const token = Buffer.from(`${bucketName}:${storagePath}:${Date.now() + expiresInSeconds * 1000}`).toString('base64url');
  const uploadUrl = `${baseEndpoint}?path=${encodeURIComponent(storagePath)}&token=${token}`;

  return {
    uploadUrl,
    token,
    path: storagePath,
  };
}

/**
 * Verify if a chunk object exists in storage.
 * @param {Object} params
 * @param {string} params.bucketName
 * @param {string} params.storagePath
 * @returns {Promise<boolean>}
 */
async function verifyStorageObjectExists({
  bucketName = STORAGE_CONFIG.DEFAULT_BUCKET,
  storagePath,
}) {
  if (!supabaseClient) {
    return true; // Assume valid in dev mode without direct connection
  }

  try {
    const dirPath = storagePath.substring(0, storagePath.lastIndexOf('/'));
    const fileName = storagePath.substring(storagePath.lastIndexOf('/') + 1);

    const { data, error } = await supabaseClient.storage
      .from(bucketName)
      .list(dirPath, { search: fileName });

    if (error || !Array.isArray(data)) {
      return false;
    }

    return data.some((item) => item.name === fileName);
  } catch (err) {
    console.warn(`[SUPABASE STORAGE] Object verification check warning for ${storagePath}:`, err.message);
    return true; // Fallback gracefully
  }
}

async function createSignedPlaybackUrl({
  bucketName = STORAGE_CONFIG.DEFAULT_BUCKET,
  storagePath,
  expiresInSeconds = 3600,
  downloadFileName = null,
}) {
  if (!supabaseClient || !storagePath) {
    return null;
  }

  try {
    const options = downloadFileName ? { download: downloadFileName } : undefined;
    const { data, error } = await supabaseClient.storage
      .from(bucketName)
      .createSignedUrl(storagePath, expiresInSeconds, options);

    if (error || !data?.signedUrl) {
      return null;
    }
    return data.signedUrl;
  } catch (err) {
    console.warn(`[SUPABASE STORAGE] Signed playback URL warning for ${storagePath}:`, err.message);
    return null;
  }
}

/**
 * Upload an in-memory file buffer to Supabase Storage if configured.
 * Returns the storage path on success, or null when unconfigured.
 */
async function uploadBufferObject({
  bucketName = STORAGE_CONFIG.DEFAULT_BUCKET,
  storagePath,
  buffer,
  contentType,
}) {
  if (!supabaseClient || !storagePath || !buffer) {
    return null;
  }
  try {
    const { error } = await supabaseClient.storage
      .from(bucketName)
      .upload(storagePath, buffer, {
        contentType: contentType || 'application/octet-stream',
        upsert: true,
      });
    if (error) {
      console.warn(`[SUPABASE STORAGE] Buffer upload warning for ${storagePath}:`, error.message);
      return null;
    }
    return storagePath;
  } catch (err) {
    console.warn(`[SUPABASE STORAGE] Buffer upload exception for ${storagePath}:`, err.message);
    return null;
  }
}

module.exports = {
  createSignedChunkUploadUrl,
  verifyStorageObjectExists,
  createSignedPlaybackUrl,
  uploadBufferObject,
  isSupabaseConfigured: () => !!supabaseClient,
};
