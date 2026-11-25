-- Migration: 20261123000001_grant_select_driver_settlement_items.sql
-- Description: Otorga exclusivamente privilegio SELECT al rol authenticated sobre
--   public.driver_settlement_items para habilitar la consulta de snapshots de
--   liquidación manteniendo intactas todas las políticas RLS existentes.

GRANT SELECT ON public.driver_settlement_items TO authenticated;
