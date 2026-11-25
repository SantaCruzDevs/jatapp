-- ==============================================================================
-- MIGRATION: 20261016000000_h01_backup_security_and_concurrency.sql
-- PURPOSE: Remediación H-01 - Seguridad de funciones de respaldo y control atómico de concurrencia
-- AUTHORIZED: Implementación Local H-01 (Sin ejecución en remoto / producción)
-- ==============================================================================

-- 1. Transacción y exclusión atómica sobre system_backups
-- Adquirir bloqueo exclusivo para garantizar que ningún proceso inserte o modifique durante la migración
LOCK TABLE public.system_backups IN ACCESS EXCLUSIVE MODE;

-- 2. Guarda Pre-Migración: verificar que no existan trabajos en ejecución o pendientes
-- Si existe algún trabajo activo, abortar la transacción inmediatamente para proteger el proceso en curso
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.system_backups 
    WHERE status IN ('running', 'pending')
  ) THEN
    RAISE EXCEPTION 'Abortando migración H-01: Existen trabajos en estado running o pending en public.system_backups. Espere a que finalicen antes de migrar.'
      USING ERRCODE = '55000'; -- object_not_in_prerequisite_state
  END IF;
END $$;

-- 3. Actualizar la restricción CHECK de backup_type para admitir export_gestion
-- Localizar y remover dinámicamente cualquier restricción CHECK preexistente sobre backup_type
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN (
    SELECT conname 
    FROM pg_catalog.pg_constraint 
    WHERE conrelid = 'public.system_backups'::regclass 
      AND contype = 'c' 
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%backup_type%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.system_backups DROP CONSTRAINT ' || pg_catalog.quote_ident(v_conname);
  END LOOP;
END $$;

ALTER TABLE public.system_backups 
  ADD CONSTRAINT system_backups_backup_type_check 
  CHECK (backup_type IN ('technical_dump', 'administrative_export', 'pre_restore_snapshot', 'export_gestion'));

-- 4. Índice único parcial para exclusión mutua determinista a nivel relacional
-- Protegido por el LOCK TABLE previo y la comprobación de 0 registros activos
DROP INDEX IF EXISTS public.idx_system_backups_single_active_job;

CREATE UNIQUE INDEX idx_system_backups_single_active_job
  ON public.system_backups ((true))
  WHERE status IN ('running', 'pending');

-- 5. Función: try_acquire_backup_lock (SECURITY INVOKER, search_path = '')
CREATE OR REPLACE FUNCTION public.try_acquire_backup_lock()
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN pg_catalog.pg_try_advisory_lock(74618277);
END;
$$;

-- 6. Función: release_backup_lock (SECURITY INVOKER, search_path = '')
CREATE OR REPLACE FUNCTION public.release_backup_lock()
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN pg_catalog.pg_advisory_unlock(74618277);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;

-- 7. Función: start_backup_job (SECURITY INVOKER, search_path = '')
CREATE OR REPLACE FUNCTION public.start_backup_job(
  p_backup_code text,
  p_backup_type text,
  p_created_by uuid DEFAULT NULL,
  p_is_permanent boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_new_job_id uuid;
  v_constraint_name text;
BEGIN
  -- Guarda de Defensa en Profundidad:
  -- En llamadas PostgREST, exige claim role = 'service_role'.
  -- En conexiones directas (psql/migraciones), exige current_user administrativo.
  IF (auth.jwt() IS NOT NULL AND auth.jwt() ->> 'role' != 'service_role')
     OR (current_user NOT IN ('service_role', 'postgres', 'supabase_admin')) THEN
    RAISE EXCEPTION 'Acceso denegado: start_backup_job requiere privilegios de service_role.'
      USING ERRCODE = '42501'; -- insufficient_privilege
  END IF;

  -- Pre-comprobación de trabajo activo:
  IF EXISTS (
    SELECT 1 FROM public.system_backups 
    WHERE status IN ('running', 'pending')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'reason', 'LOCKED',
      'message', 'Un backup o exportación ya se encuentra en ejecución en el sistema.'
    );
  END IF;

  -- Inserción atómica protegida por el índice único parcial
  BEGIN
    INSERT INTO public.system_backups (
      backup_code,
      backup_type,
      status,
      sha256_checksum,
      is_permanent,
      created_by
    ) VALUES (
      p_backup_code,
      p_backup_type,
      'running',
      NULL,
      p_is_permanent,
      p_created_by
    )
    RETURNING id INTO v_new_job_id;
  EXCEPTION 
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      -- Aislar la colisión del índice único de concurrencia de cualquier otra restricción de unicidad
      IF pg_catalog.lower(v_constraint_name) = 'idx_system_backups_single_active_job' THEN
        RETURN pg_catalog.jsonb_build_object(
          'success', false,
          'reason', 'LOCKED',
          'message', 'Conflicto de concurrencia: Ya existe un backup activo en la base de datos.'
        );
      ELSE
        -- Si la violación de unicidad corresponde a backup_code o primary key, propagar el error real
        RAISE;
      END IF;
    WHEN OTHERS THEN
      RAISE;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'job_id', v_new_job_id
  );
END;
$$;

-- 8. Función: finish_backup_job (SECURITY INVOKER, search_path = '')
CREATE OR REPLACE FUNCTION public.finish_backup_job(
  p_job_id uuid,
  p_status text,
  p_sha256 text DEFAULT NULL,
  p_file_size bigint DEFAULT NULL,
  p_storage_path text DEFAULT NULL,
  p_manifest jsonb DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row_count integer;
BEGIN
  -- Guarda de Defensa en Profundidad:
  IF (auth.jwt() IS NOT NULL AND auth.jwt() ->> 'role' != 'service_role')
     OR (current_user NOT IN ('service_role', 'postgres', 'supabase_admin')) THEN
    RAISE EXCEPTION 'Acceso denegado: finish_backup_job requiere privilegios de service_role.'
      USING ERRCODE = '42501'; -- insufficient_privilege
  END IF;

  -- Validación explícita del estado final solicitado
  IF p_status NOT IN ('completed', 'failed') THEN
    RAISE EXCEPTION 'Estado final inválido: %. Solo se admite completed o failed.', p_status
      USING ERRCODE = '22023'; -- invalid_parameter_value
  END IF;

  -- Actualización condicionada estrictamente a registros en estado 'running'
  -- Nótese: COALESCE es palabra clave de la sintaxis SQL estándar y NO se califica con esquema.
  IF p_status = 'completed' THEN
    UPDATE public.system_backups
    SET status = 'completed',
        sha256_checksum = p_sha256,
        file_size_bytes = p_file_size,
        storage_path = p_storage_path,
        manifest_json = p_manifest
    WHERE id = p_job_id AND status = 'running';
  ELSE
    UPDATE public.system_backups
    SET status = 'failed',
        manifest_json = COALESCE(p_manifest, pg_catalog.jsonb_build_object('error', 'Error en el procesamiento del backup.'))
    WHERE id = p_job_id AND status = 'running';
  END IF;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count = 0 THEN
    RAISE EXCEPTION 'No se pudo finalizar el trabajo %: el registro no existe o no se encuentra en estado running.', p_job_id
      USING ERRCODE = 'P0002'; -- no_data_found
  END IF;

  -- Liberación complementaria inofensiva de advisory lock
  PERFORM pg_catalog.pg_advisory_unlock(74618277);
  RETURN true;
END;
$$;

-- 9. Revocación de privilegios predeterminados y concesiones explícitas
REVOKE ALL ON FUNCTION public.try_acquire_backup_lock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_backup_lock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_backup_job(text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_backup_job(uuid, text, text, bigint, text, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.try_acquire_backup_lock() TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.release_backup_lock() TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.start_backup_job(text, text, uuid, boolean) TO service_role, postgres;
GRANT EXECUTE ON FUNCTION public.finish_backup_job(uuid, text, text, bigint, text, jsonb) TO service_role, postgres;

-- 10. Notificar recarga de esquema a PostgREST
NOTIFY pgrst, 'reload schema';
