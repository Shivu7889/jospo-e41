import { normalizePlant, DEFAULT_PLANT_ID } from '@/lib/plants';

export const MATERIAL_BILL_BUCKET = 'material-bills';
export const MAX_BILL_UPLOAD_BYTES = 4.2 * 1024 * 1024;
export const ALLOWED_BILL_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

let bucketReadyPromise = null;

export function getPlantStorageSlug(plant) {
  const norm = normalizePlant(plant || DEFAULT_PLANT_ID);
  if (norm === 'E41 G2') return 'E41_G2';
  if (norm === 'D4') return 'D4';
  if (norm === 'C116') return 'C116';
  if (norm === 'F37') return 'F37';
  return 'E41_G2';
}

export function resolvePlantFromStorageSlug(slug) {
  const clean = String(slug || '').trim().toUpperCase();
  if (clean === 'E41_G2') return 'E41 G2';
  if (clean === 'D4') return 'D4';
  if (clean === 'C116') return 'C116';
  if (clean === 'F37') return 'F37';
  return null;
}

const VALID_BILL_PATH_RE = /^(E41_G2|D4|C116|F37)\/\d{4}-\d{2}-\d{2}\/[a-zA-Z0-9._-]+$/;

export function isValidBillStoragePath(path) {
  return typeof path === 'string' && VALID_BILL_PATH_RE.test(path.trim());
}

export async function ensureMaterialBillBucket(adminDb) {
  if (!adminDb?.storage) {
    throw new Error('Supabase Storage admin client is not configured.');
  }
  if (!bucketReadyPromise) {
    bucketReadyPromise = (async () => {
      const { error: getErr } = await adminDb.storage.getBucket(MATERIAL_BILL_BUCKET);
      if (!getErr) return true;

      const { error: createErr } = await adminDb.storage.createBucket(MATERIAL_BILL_BUCKET, {
        public: false,
        fileSizeLimit: 6 * 1024 * 1024,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      });
      if (createErr && !/already exists/i.test(createErr.message || '')) {
        throw createErr;
      }
      return true;
    })().catch((err) => {
      bucketReadyPromise = null;
      throw err;
    });
  }
  return bucketReadyPromise;
}

export function getExtensionFromMime(mimeType = '', fileName = '') {
  const lowerMime = String(mimeType || '').toLowerCase();
  if (lowerMime.includes('png')) return 'png';
  if (lowerMime.includes('webp')) return 'webp';
  if (lowerMime.includes('pdf')) return 'pdf';
  if (lowerMime.includes('jpeg') || lowerMime.includes('jpg')) return 'jpg';

  const ext = String(fileName || '').split('.').pop()?.toLowerCase();
  if (['jpg', 'jpeg', 'png', 'webp', 'pdf'].includes(ext)) {
    return ext === 'jpeg' ? 'jpg' : ext;
  }
  return 'jpg';
}

export function getMimeFromPath(path = '') {
  const ext = String(path).split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'pdf') return 'application/pdf';
  return 'image/jpeg';
}
