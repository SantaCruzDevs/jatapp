-- ==============================================================================
-- ROLLBACK: 20261215000006_f03_e_fcm_transactional_outbox_rollback.sql
-- PURPOSE: Revertir completamente FASE 03 - BLOQUE E (FCM Transactional Outbox)
-- ==============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_enqueue_ride_fcm_outbox ON public.rides;
DROP FUNCTION IF EXISTS public.fn_enqueue_ride_fcm_outbox();

DROP FUNCTION IF EXISTS public.mark_notification_outbox_result(UUID, UUID, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.claim_notification_outbox_batch(INT, UUID);
DROP FUNCTION IF EXISTS public.deactivate_device_token_atomic(TEXT);
DROP FUNCTION IF EXISTS public.register_device_token_atomic(TEXT, TEXT, TEXT);

DROP POLICY IF EXISTS user_device_tokens_select_own ON public.user_device_tokens;
DROP TABLE IF EXISTS public.notification_outbox;
DROP TABLE IF EXISTS public.user_device_tokens;

DROP SEQUENCE IF EXISTS public.notification_outbox_event_seq;

COMMIT;
