-- ==============================================================================
-- MIGRACIÓN CORRECTIVA: 20261029000001_harden_rides_rls_security.sql
-- PROPÓSITO: Blindaje estricto de seguridad RLS e integridad en public.rides.
--   1. Impide a CLIENT_USER la inserción y actualización directa vía PostgREST.
--   2. Aísla la lectura de CLIENT_USER estrictamente a empresas de company_users.
--   3. Elimina fugas entre empresas provocadas por 'OR created_by = auth.uid()'.
--   4. Preserva la lectura legítima de clientes particulares, conductores y Central.
--   5. Preserva la creación manual en Central vía createRide (roles internos).
--   6. Preserva la creación autoritativa del portal vía API (service_role).
--   7. Centraliza la solicitud de sobrecargos en la RPC canónica request_ride_surcharge_atomic:
--      valida montos, motivos, identidad, asignación, estados previos y registra
--      atómicamente la solicitud y el evento en ride_timeline (solución canónica SEC-05).
--   8. Restringe el UPDATE directo en public.rides exclusivamente a personal de Central,
--      impidiendo la manipulación de tarifas o estados por clientes o conductores vía REST,
--      y eliminando triggers que interfieran con update_ride_status_atomic o requieran PG_CONTEXT.
--   9. Bloquea la eliminación física (DELETE) para todos los roles de aplicación,
--      garantizando la inmutabilidad y auditoría de los expedientes de carrera.
--  10. Preserva intactas todas las RPCs atómicas aprobadas de Stage 2.
--
-- REVERSIBILIDAD:
-- Consultar el script ejecutable dedicado en rollback/20261029000001_harden_rides_rls_security_rollback.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. POLÍTICA DE SELECCIÓN (SELECT)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS rides_select_policy ON public.rides;

CREATE POLICY rides_select_policy ON public.rides
  FOR SELECT USING (
    -- 1.1 Personal interno de Central (administración, supervisión y despacho)
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')

    -- 1.2 Conductores: carreras pendientes para asignación o asignadas a su móvil
    OR (status = 'pending' AND public.get_user_role() = 'DRIVER')
    OR driver_id IN (
      SELECT d.id FROM public.drivers d WHERE d.profile_id = auth.uid()
    )

    -- 1.3 Clientes corporativos (CLIENT_USER): aislamiento estricto por empresa
    -- Solo pueden leer carreras que pertenezcan a una empresa vinculada en company_users.
    -- Se elimina la cláusula incondicional 'created_by = auth.uid()' para evitar filtración
    -- entre distintas empresas o carreras huérfanas.
    OR (
      public.get_user_role() = 'CLIENT_USER'
      AND company_id IS NOT NULL
      AND company_id IN (
        SELECT cu.company_id
        FROM public.company_users cu
        WHERE cu.profile_id = auth.uid()
      )
    )

    -- 1.4 Pasajeros particulares individuales (clientes retail directos sin empresa)
    OR (
      public.get_user_role() NOT IN ('CLIENT_USER', 'DRIVER', 'OPERATOR', 'SUPERVISOR', 'ADMIN', 'SUPERADMIN')
      AND (
        created_by = auth.uid()
        OR customer_id IN (
          SELECT c.id FROM public.customers c WHERE c.user_id = auth.uid()
        )
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 2. POLÍTICA DE INSERCIÓN (INSERT)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS rides_insert_policy ON public.rides;

CREATE POLICY rides_insert_policy ON public.rides
  FOR INSERT WITH CHECK (
    -- Únicamente personal interno autorizado de Central puede insertar vía cliente REST directo.
    -- Toda solicitud de CLIENT_USER debe canalizarse obligatoriamente por la API del backend
    -- (POST /api/company/rides) utilizando el cliente service_role con validación estricta
    -- de sesión, empresa, tarifario contractual y auditoría de ciclo de vida.
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
  );

-- ------------------------------------------------------------------------------
-- 3. POLÍTICA DE ACTUALIZACIÓN (UPDATE)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS rides_update_policy ON public.rides;

CREATE POLICY rides_update_policy ON public.rides
  FOR UPDATE USING (
    -- Únicamente personal interno autorizado de Central puede actualizar vía REST directo.
    -- Los conductores gestionan el ciclo de vida e incidencias exclusivamente a través
    -- de las RPCs atómicas SECURITY DEFINER correspondientes (update_ride_status_atomic
    -- y request_ride_surcharge_atomic), cerrando toda superficie de ataque directo sobre tarifas o estados.
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
  ) WITH CHECK (
    public.get_user_role() IN ('SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR')
  );

-- ------------------------------------------------------------------------------
-- 4. POLÍTICA DE ELIMINACIÓN (DELETE): BLOQUEO TOTAL PARA APLICACIÓN
-- ------------------------------------------------------------------------------
-- Las carreras son expedientes auditables con historial contable y de despacho.
-- Se bloquea la eliminación física desde el cliente para todos los roles de aplicación.
-- Las cancelaciones operativas se gestionan formalmente mediante update_ride_status_atomic.
DROP POLICY IF EXISTS rides_delete_policy ON public.rides;

CREATE POLICY rides_delete_policy ON public.rides
  FOR DELETE USING (
    false
  );

-- ------------------------------------------------------------------------------
-- 5. RPC ATÓMICA DE SOLICITUD DE SOBRECARGOS (SOLUCIÓN CANÓNICA SEC-05)
-- ------------------------------------------------------------------------------
-- Se eliminan triggers y funciones anteriores que dependían de PG_CONTEXT o interferían con update_ride_status_atomic
DROP TRIGGER IF EXISTS trg_driver_surcharge_integrity ON public.rides;
DROP FUNCTION IF EXISTS public.trg_enforce_driver_update_integrity();

CREATE OR REPLACE FUNCTION public.request_ride_surcharge_atomic(
    p_ride_id UUID,
    p_amount NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_user_role VARCHAR(50);
    v_driver_id UUID;
    v_ride RECORD;
    v_clean_reason TEXT;
BEGIN
    -- 1. Verificación de autenticación de sesión
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'No autenticado. Por favor inicie sesión.');
    END IF;

    -- 2. Verificación de rol autoritativo
    SELECT role INTO v_user_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_user_role IS DISTINCT FROM 'DRIVER' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Operación no autorizada: Solo los conductores pueden solicitar sobrecargos.');
    END IF;

    -- 3. Resolución de identidad del conductor asignado
    SELECT id INTO v_driver_id
    FROM public.drivers
    WHERE profile_id = v_user_id;

    IF v_driver_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Perfil de conductor no encontrado para el usuario actual.');
    END IF;

    -- 4. Validación estricta de parámetros de entrada
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El monto del sobrecargo debe ser un valor positivo mayor a 0.');
    END IF;

    IF p_amount > 5000.00 THEN
        RETURN jsonb_build_object('success', false, 'error', 'El monto del sobrecargo excede el límite máximo permitido por operación (Bs. 5,000.00).');
    END IF;

    v_clean_reason := TRIM(COALESCE(p_reason, ''));
    IF v_clean_reason = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Debe especificar un motivo válido para el sobrecargo solicitado.');
    END IF;

    -- 5. Bloqueo pesimista de fila y lectura del expediente de la carrera
    SELECT * INTO v_ride
    FROM public.rides
    WHERE id = p_ride_id
    FOR UPDATE;

    IF v_ride.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'La carrera no existe.');
    END IF;

    -- 6. Verificación de asignación del móvil a la carrera
    IF v_ride.driver_id IS DISTINCT FROM v_driver_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Operación no autorizada: El conductor no está asignado a esta carrera.');
    END IF;

    -- 7. Verificación del ciclo de vida de la carrera (solo en ejecución activa)
    IF v_ride.status NOT IN ('assigned', 'ontheway') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Solo se pueden solicitar sobrecargos en carreras activas (asignadas o en camino).');
    END IF;

    -- 8. Control estricto de transición de estado de sobrecargo (sin solicitudes concurrentes ni auto-aprobación)
    IF v_ride.surcharge_status = 'pending' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Ya existe una solicitud de sobrecargo pendiente de resolución por Central.');
    ELSIF v_ride.surcharge_status = 'approved' THEN
        RETURN jsonb_build_object('success', false, 'error', 'El sobrecargo de esta carrera ya fue aprobado por Central y no puede ser modificado.');
    ELSIF v_ride.surcharge_status = 'rejected' THEN
        RETURN jsonb_build_object('success', false, 'error', 'La solicitud de sobrecargo anterior fue rechazada por Central. No se puede solicitar otro recargo por esta vía.');
    ELSIF v_ride.surcharge_status IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Estado previo de sobrecargo no válido para una nueva solicitud.');
    END IF;

    -- 9. Mutación atómica en public.rides
    UPDATE public.rides
    SET
        surcharge_amount = p_amount,
        surcharge_reason = v_clean_reason,
        surcharge_status = 'pending',
        updated_at = NOW()
    WHERE id = p_ride_id;

    -- 10. Inserción atómica del evento de auditoría en ride_timeline
    INSERT INTO public.ride_timeline (
        ride_id,
        status_from,
        status_to,
        event_title,
        event_description,
        actor_id,
        created_at
    ) VALUES (
        p_ride_id,
        v_ride.status,
        v_ride.status,
        'Sobrecargo Solicitado',
        FORMAT('Solicitado sobrecargo de Bs. %s — Motivo: %s', TO_CHAR(p_amount, 'FM999999990.00'), v_clean_reason),
        v_user_id,
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Sobrecargo solicitado exitosamente.',
        'ride_id', p_ride_id,
        'surcharge_amount', p_amount,
        'surcharge_status', 'pending'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. GESTIÓN DE PRIVILEGIOS SQL (GRANTS Y REVOKES)
-- ------------------------------------------------------------------------------
-- Revocación total preventiva en public.rides para roles no administrativos (elimina DELETE, TRUNCATE, REFERENCES, TRIGGER)
REVOKE ALL ON TABLE public.rides FROM PUBLIC, anon, authenticated;

-- Concesión mínima y estricta de DML a authenticated (gobernados por las políticas RLS)
GRANT SELECT, INSERT, UPDATE ON TABLE public.rides TO authenticated;

-- Acceso total administrativo para service_role (operaciones backend autorizadas)
GRANT ALL ON TABLE public.rides TO service_role;

-- Privilegios de ejecución de la nueva RPC canónica de sobrecargos
REVOKE ALL ON FUNCTION public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_ride_surcharge_atomic(UUID, NUMERIC, TEXT) TO authenticated, service_role;
