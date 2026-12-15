-- ==============================================================================
-- ROLLBACK FUNCIONAL SEGURO: 20261215000001_f03_a_reactivate_driver_hardening_rollback.sql
-- PURPOSE:
--   Restaurar la definición SQL funcional previa de public.reactivate_driver(UUID)
--   desde 20261006000000_movil_reuse_and_baja_status.sql:64-131, con owner
--   postgres y SET search_path = public, pg_temp, SIN reabrir SEC-F02-01.
--
-- MATRIZ DE PERMISOS POST-ROLLBACK FUNCIONAL SEGURO:
--   - PUBLIC:        DENEGADO
--   - anon:          DENEGADO
--   - authenticated: DENEGADO (la definición histórica no valida auth.uid(),
--                    is_active_account() ni el rol del invocador)
--   - service_role:  PERMITIDO
--
-- ADVERTENCIA DE SEGURIDAD (RESTAURACIÓN HISTÓRICA EXACTA EXCEPCIONAL):
--   NO conceder EXECUTE a PUBLIC ni a authenticated sobre esta definición
--   histórica. Si en una contingencia excepcional se ejecutara:
--     GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO PUBLIC;
--   se reabriría de inmediato la vulnerabilidad crítica SEC-F02-01.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.reactivate_driver(p_driver_id UUID)
RETURNS public.drivers AS $$
DECLARE
    v_driver public.drivers%ROWTYPE;
    v_old_movil INT;
    v_is_old_taken BOOLEAN;
    v_next_movil INT;
BEGIN
    -- Advisory lock to serialize movil assignment and reactivation across concurrent transactions
    PERFORM pg_advisory_xact_lock(987654321);

    SELECT * INTO v_driver
    FROM public.drivers
    WHERE id = p_driver_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Motoquero no encontrado.';
    END IF;

    IF v_driver.status != 'baja' THEN
        RAISE EXCEPTION 'El motoquero no se encuentra en estado BAJA.';
    END IF;

    v_old_movil := v_driver.movil_number;

    -- Check if old movil number is currently taken by any active driver (status != 'baja')
    SELECT EXISTS (
        SELECT 1
        FROM public.drivers
        WHERE movil_number = v_old_movil
          AND status != 'baja'
          AND id != p_driver_id
    ) INTO v_is_old_taken;

    IF NOT v_is_old_taken AND v_old_movil IS NOT NULL AND v_old_movil > 0 THEN
        -- Case A: Old movil is still free -> Recover old movil
        v_next_movil := v_old_movil;
    ELSE
        -- Case B: Old movil is taken -> Find lowest available positive integer candidate
        SELECT MIN(t.candidate) INTO v_next_movil
        FROM (
            SELECT 1 AS candidate
            UNION ALL
            SELECT movil_number + 1 AS candidate
            FROM public.drivers
            WHERE status != 'baja' AND id != p_driver_id
        ) t
        WHERE t.candidate NOT IN (
            SELECT movil_number
            FROM public.drivers
            WHERE status != 'baja' AND id != p_driver_id
        ) AND t.candidate > 0;

        IF v_next_movil IS NULL THEN
            v_next_movil := 1;
        END IF;
    END IF;

    UPDATE public.drivers
    SET status = 'available',
        movil_number = v_next_movil,
        updated_at = now()
    WHERE id = p_driver_id
    RETURNING * INTO v_driver;

    RETURN v_driver;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

ALTER FUNCTION public.reactivate_driver(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.reactivate_driver(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reactivate_driver(UUID) TO service_role;

COMMIT;
