import { SupabaseClient } from '@supabase/supabase-js';

export interface StartBackupResult {
  success: boolean;
  jobId?: string;
  reason?: string;
  message?: string;
  staleJobsCleaned?: number;
}

/**
 * Inicia de forma atómica un trabajo de respaldo mediante la RPC start_backup_job.
 * Garantiza exclusión mutua estricta a nivel relacional mediante el índice único parcial.
 * Si ya existe un trabajo activo, la RPC retorna reason: 'LOCKED'.
 * Se han eliminado todos los fallbacks de escritura directa para evitar condiciones de carrera.
 */
export async function startBackupJobAtomic(
  supabaseAdmin: SupabaseClient,
  params: {
    backupCode: string;
    backupType: 'technical_dump' | 'pre_restore_snapshot' | 'export_gestion';
    userId?: string | null;
    isPermanent?: boolean;
  }
): Promise<StartBackupResult> {
  const { backupCode, backupType, userId = null, isPermanent = false } = params;

  // Invocar RPC autorizada start_backup_job
  const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('start_backup_job', {
    p_backup_code: backupCode,
    p_backup_type: backupType,
    p_created_by: userId,
    p_is_permanent: isPermanent,
  });

  if (rpcErr) {
    console.error('Error al invocar RPC start_backup_job:', rpcErr);
    return {
      success: false,
      reason: 'RPC_ERROR',
      message: rpcErr.message || 'Error del servidor al iniciar el trabajo de respaldo.',
    };
  }

  if (rpcData && typeof rpcData === 'object') {
    if (!rpcData.success) {
      return {
        success: false,
        reason: rpcData.reason || 'LOCKED',
        message: rpcData.message || 'Un backup o exportación ya se encuentra en ejecución.',
      };
    }
    return {
      success: true,
      jobId: rpcData.job_id,
      staleJobsCleaned: 0,
    };
  }

  return {
    success: false,
    reason: 'INVALID_RESPONSE',
    message: 'Respuesta inválida de la base de datos al iniciar el trabajo.',
  };
}

/**
 * Completa o marca como fallido de forma atómica un trabajo de respaldo mediante la RPC finish_backup_job.
 * Requiere que el trabajo se encuentre en estado 'running'.
 * Si la RPC falla, propaga el error (fail-fast) sin realizar escrituras directas alternativas.
 */
export async function finishBackupJobAtomic(
  supabaseAdmin: SupabaseClient,
  params: {
    jobId: string;
    status: 'completed' | 'failed';
    sha256Checksum?: string | null;
    fileSizeBytes?: number | null;
    storagePath?: string | null;
    manifestJson?: Record<string, unknown> | null;
  }
): Promise<void> {
  const { jobId, status, sha256Checksum = null, fileSizeBytes = null, storagePath = null, manifestJson = null } = params;

  // Invocar RPC autorizada finish_backup_job
  const { error: rpcErr } = await supabaseAdmin.rpc('finish_backup_job', {
    p_job_id: jobId,
    p_status: status,
    p_sha256: sha256Checksum,
    p_file_size: fileSizeBytes,
    p_storage_path: storagePath,
    p_manifest: manifestJson,
  });

  if (rpcErr) {
    console.error('Error al invocar RPC finish_backup_job:', rpcErr);
    throw new Error(`Fallo al finalizar trabajo de respaldo en la base de datos: ${rpcErr.message}`);
  }
}

