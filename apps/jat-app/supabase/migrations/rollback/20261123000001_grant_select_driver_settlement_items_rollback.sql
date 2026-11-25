-- Rollback: 20261123000001_grant_select_driver_settlement_items_rollback.sql
-- Description: Revierte exclusivamente el privilegio SELECT otorgado al rol
--   authenticated sobre public.driver_settlement_items sin alterar políticas RLS
--   ni privilegios preexistentes.

REVOKE SELECT ON public.driver_settlement_items FROM authenticated;
