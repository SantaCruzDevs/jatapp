import { createClient as createBrowserClient } from '@/lib/supabase/client';
import {
  assertSafeSupabaseUrl,
  PROD_SUPABASE_HOST,
  STAGING_SUPABASE_HOST,
} from '@/lib/supabase/env-guard';
import { updateProfile } from './users';

const BUCKET_NAME = 'avatars';
const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const AUTHORIZED_EXTERNAL_AVATAR_HOSTS = new Set(['images.unsplash.com']);
const KNOWN_SUPABASE_AVATAR_HOSTS = new Set([PROD_SUPABASE_HOST, STAGING_SUPABASE_HOST]);
const AVATARS_PUBLIC_PREFIX = '/storage/v1/object/public/avatars/';

/**
 * Resuelve `avatar_url` (ruta relativa o URL absoluta legacy de Supabase) al entorno activo
 * validado por `assertSafeSupabaseUrl()`, evitando peticiones a Producción desde desarrollo/Staging.
 */
export function resolveAvatarUrl(
  rawAvatarUrl: string | null | undefined,
  rawBaseSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder-project.supabase.co'
): string {
  if (typeof rawAvatarUrl !== 'string') return '';
  const trimmed = rawAvatarUrl.trim();
  if (!trimmed) return '';

  const buildPublicAvatarUrl = (relativePath: string, versionParam: string | null): string => {
    const cleanPath = relativePath.replace(/^\/+/, '').replace(/^avatars\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) return '';
    const safeBase = assertSafeSupabaseUrl(rawBaseSupabaseUrl, 'resolveAvatarUrl').replace(/\/+$/, '');
    const suffix = versionParam ? `?v=${encodeURIComponent(versionParam)}` : '';
    return `${safeBase}${AVATARS_PUBLIC_PREFIX}${cleanPath}${suffix}`;
  };

  if (trimmed.includes('://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return '';
    }

    if (parsed.protocol !== 'https:') {
      return '';
    }

    const host = parsed.hostname.toLowerCase();
    if (AUTHORIZED_EXTERNAL_AVATAR_HOSTS.has(host)) {
      return trimmed;
    }

    if (KNOWN_SUPABASE_AVATAR_HOSTS.has(host) && parsed.pathname.startsWith(AVATARS_PUBLIC_PREFIX)) {
      const objectPath = parsed.pathname.slice(AVATARS_PUBLIC_PREFIX.length);
      return buildPublicAvatarUrl(objectPath, parsed.searchParams.get('v'));
    }

    return '';
  }

  const [pathPart, queryPart] = trimmed.split('?');
  const searchParams = queryPart ? new URLSearchParams(queryPart) : null;
  return buildPublicAvatarUrl(pathPart, searchParams?.get('v') ?? null);
}

/**
 * Validates file type and size.
 */
export function validateAvatarFile(file: File): { valid: boolean; error?: string } {
  if (!ALLOWED_TYPES.includes(file.type)) {
    return {
      valid: false,
      error: 'Formato de imagen no soportado. Por favor suba una imagen JPG, PNG o WEBP.',
    };
  }
  if (file.size > MAX_FILE_SIZE) {
    return {
      valid: false,
      error: 'El archivo excede el tamaño máximo permitido (2 MB).',
    };
  }
  return { valid: true };
}

/**
 * Normalizes an image File into a WebP Blob with maximum 500x500 dimensions.
 */
export async function convertImageToWebp(file: File, maxSize = 500): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let width = img.width;
      let height = img.height;

      if (width > height) {
        if (width > maxSize) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        }
      } else {
        if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('No se pudo inicializar el contexto del canvas'));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Falló la conversión de la imagen a WebP'));
          }
        },
        'image/webp',
        0.85
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('No se pudo procesar la imagen seleccionada.'));
    };

    img.src = objectUrl;
  });
}

/**
 * Normalizes and uploads a user profile avatar to Supabase Storage at avatars/{userId}/profile.webp,
 * then updates public.profiles.avatar_url with a cache-busting timestamp.
 */
export async function uploadAvatar(userId: string, file: File): Promise<string> {
  const validation = validateAvatarFile(file);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const webpBlob = await convertImageToWebp(file);
  const filePath = `${userId}/profile.webp`;

  const supabase = createBrowserClient();
  const { error: uploadError } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(filePath, webpBlob, {
      contentType: 'image/webp',
      upsert: true,
    });

  if (uploadError) {
    console.error('Error uploading avatar to storage:', uploadError);
    throw new Error(`Error al subir la foto de perfil: ${uploadError.message}`);
  }

  // Original:
  // const { data: publicUrlData } = supabase.storage.from(BUCKET_NAME).getPublicUrl(filePath);
  // const publicUrl = publicUrlData.publicUrl;
  // const avatarUrlWithCacheBuster = `${publicUrl}?v=${Date.now()}`;
  // await updateProfile(userId, { avatar_url: avatarUrlWithCacheBuster });
  // return avatarUrlWithCacheBuster;
  // Motivo del reemplazo: guardar únicamente la ruta relativa en `profiles.avatar_url` para portabilidad entre Desarrollo, Staging y Producción, devolviendo la URL resuelta del entorno activo para la UI.
  const relativeAvatarPath = `${filePath}?v=${Date.now()}`;

  // Update profiles table
  await updateProfile(userId, { avatar_url: relativeAvatarPath });

  return resolveAvatarUrl(relativeAvatarPath);
}

/**
 * Removes the avatar for userId from avatars bucket and resets profile avatar_url to null.
 */
export async function deleteAvatar(userId: string): Promise<void> {
  const supabase = createBrowserClient();
  const filePath = `${userId}/profile.webp`;

  const { error: deleteStorageError } = await supabase.storage
    .from(BUCKET_NAME)
    .remove([filePath]);

  if (deleteStorageError) {
    console.warn('Warning: Storage removal error (file may not exist):', deleteStorageError.message);
  }

  // Reset profiles.avatar_url to null
  await updateProfile(userId, { avatar_url: null });
}
