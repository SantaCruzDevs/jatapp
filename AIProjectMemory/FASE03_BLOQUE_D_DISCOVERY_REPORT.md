# FASE 03 — BLOQUE D: Discovery, Impacto y Diseño de Realtime

- **Fecha:** `2026-12-15`
- **Rama y HEAD:** `staging` @ `77868b5b1b03df3a11934d1570a26f8d3124f59c` *(con B2 y C validados localmente sin commit/push)*
- **Ambiente auditado (`BEGIN READ ONLY`):** Supabase Staging **`sfasatzcowqwrtgsbagh`**. Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos.
- **Conclusión:** **`READY_FOR_LOCAL_IMPLEMENTATION`**

---

## 1. Alcance Original de BLOQUE D

Recuperado de `FASE03_REMEDIATION_DESIGN.md` (§4, §7), `FASE03_REMEDIATION_TEST_PLAN.md` (§1 Bloque D) y `REALTIME_ARCHITECTURE_DISCOVERY.md`:
1. Versionar en migración SQL idempotente la inclusión exclusiva de **`public.rides`** en la publicación **`supabase_realtime`** manteniendo **`REPLICA IDENTITY DEFAULT`**.
2. **No publicar** `public.user_permissions`, `public.drivers` ni `public.ride_timeline`.
3. Alinear `apps/jat-app/app/(dashboard)/operations/page.tsx` retirando la suscripción `postgres_changes` sobre `public.user_permissions` (conservando `loadSettings()` al montar, en `SUBSCRIBED` y en `visibilitychange`).
4. Incluir rollback verificable en PG17 (`DB_RB`) que retire `public.rides` de `supabase_realtime`.

---

## 2. Hallazgos Confirmados (Local + Staging `sfasatzcowqwrtgsbagh`)

| Hallazgo / Elemento | Evidencia verificada | Estado |
| :--- | :--- | :--- |
| **`pg_publication` (`supabase_realtime`)** | Existe en Staging (`puballtables = f`, `pubinsert = t`, `pubupdate = t`, `pubdelete = t`, `pubtruncate = t`). | Confirmado |
| **`pg_publication_tables`** | **`0` filas** en `supabase_realtime` en Staging (`RT-F02-01` activo: clientes caen en polling fallback cada `10s`). | **GAP confirmado** |
| **`pg_class.relreplident` & RLS** | `rides`, `user_permissions`, `drivers` y `ride_timeline` tienen `relreplident = 'd'` (`DEFAULT`) y `relrowsecurity = true`. | Confirmado |
| **Migraciones locales** | `0` ocurrencias de `supabase_realtime` o `ALTER PUBLICATION` en `apps/jat-app/supabase/migrations/`. | Confirmado |
| **Límite RLS en reasignación (`RT-F02-02`)** | `rides_select_policy` (`20261210000002:102`) evalúa `NEW` en `UPDATE`; al reasignar `Driver A → Driver B`, `Driver B` recibe evento y `Driver A` recibe `0` eventos Realtime (cubierto por polling/`resumed` + Bloque E FCM). | Comportamiento esperado |

---

## 3. Componentes y Consumidores Afectados

Búsqueda exhaustiva en `apps/jat-app` (`app/`, `lib/`, `components/`) confirma **únicamente 2 consumidores Realtime**:
1. **`apps/jat-app/app/(dashboard)/operations/page.tsx:526-604`** (`canal: 'realtime-rides-kanban'`):
   - Suscribe `postgres_changes` (`event: '*'`) sobre `public.rides` (`L528`) y `public.user_permissions` (`L588`).
   - En `DELETE` (`L579`), solo lee `oldRide?.id` → **compatible 100% con `REPLICA IDENTITY DEFAULT`**.
   - Llama `supabase.realtime.setAuth(session.access_token)` en `onAuthStateChange` (`L607-611`), `loadSettings()` + `loadData(true)` en `SUBSCRIBED` (`L596-599`) y `visibilitychange` (`L613-618`), y polling adaptativo (`60s` conectado / `10s` desconectado).
2. **`apps/jat-app/app/(dashboard)/driver/page.tsx:210-346`** (`canal: 'realtime-driver-operational-panel'`):
   - Suscribe `postgres_changes` (`event: '*'`) sobre `public.rides` (`L317`).
   - En `DELETE` (`L255`), solo lee `oldRide?.id` → **compatible 100% con `REPLICA IDENTITY DEFAULT`**.
   - Maneja `Case A` (cancelación por Central) y `Case B` (reasignación, ver `RT-F02-02` + Bloque E), más polling `60s`/`10s` y `visibilitychange`.

---

## 4. Diseño de Remediación y Dependencias

- **Migración SQL (`20261215000005_f03_d_realtime_rides_publication.sql`):**
  - Bloque idempotente `DO $$ ... IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rides') THEN ALTER PUBLICATION supabase_realtime ADD TABLE public.rides; END IF; END $$;`.
  - Mantener `ALTER TABLE public.rides REPLICA IDENTITY DEFAULT;` (explícito para asegurar `relreplident = 'd'`).
- **Rollback (`20261215000005_f03_d_realtime_rides_publication_rollback.sql`):**
  - Bloque idempotente `DO $$ ... IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rides') THEN ALTER PUBLICATION supabase_realtime DROP TABLE public.rides; END IF; END $$;`.
- **Cambio mínimo en UI (`apps/jat-app/app/(dashboard)/operations/page.tsx:587-593`):**
  - Retirar únicamente el bloque `.on('postgres_changes', { event: '*', schema: 'public', table: 'user_permissions' }, ...)` (conservar `loadSettings()` al montar, `SUBSCRIBED` y `visibilitychange`).
- **Dependencias y Compatibilidad:**
  - **Sin bloqueos con A, B, B2, C:** `rides_select_policy` (`20261210000002`) y las RPCs endurecidas (`B`, `B2`) operan normalmente con `public.rides` publicada.
  - **`D-048`, `D-053`, `D-055`, `D-056`, `D-060`:** Preservadas al 100% (`rides_select_policy` aísla por rol/empresa/`REQUESTER`; Android usará `setAuth(access_token)` por `D-055`; `Driver A` desplazado se cubrirá con Bloque E FCM).

---

## 5. Matriz de Pruebas

### 5.1 PostgreSQL 17 Local (`DB` + `DB_RB`)
- **`DB`:**
  - Crear publicación `supabase_realtime` si no existe en PG17 local desechable y aplicar migración D (probando también **idempotencia** al ejecutar `DO $$` si ya existe).
  - Verificar `pg_publication_tables`: `public.rides` presente (`1` fila) y `user_permissions`, `drivers`, `ride_timeline` ausentes (`0` filas).
  - Verificar `pg_class.relreplident = 'd'` (`DEFAULT`) y `relrowsecurity = true` en `public.rides`.
  - Verificar compilación y ejecución de `tsc --noEmit`, `npm run lint` y `npm run build` tras ajustar `operations/page.tsx`.
- **`DB_RB`:**
  - Capturar estado previo de `pg_publication_tables` y `relreplident` -> aplicar migración D -> ejecutar rollback D -> verificar restauración exacta `1:1` (`public.rides` removida de `supabase_realtime`, `0` filas).

### 5.2 Pruebas HTTP / WebSocket / E2E (Requerirán Staging tras despliegue)
- Verificar en Staging (`sfasatzcowqwrtgsbagh`) `pg_publication_tables` (`public.rides` publicada, `user_permissions` ausente).
- Verificar en Vercel Preview que `/operations` y `/driver` alcanzan `status === 'SUBSCRIBED'` sin errores de canal ni intentos de suscripción a `user_permissions`.
- Flujo E2E `Driver A → Driver B`: asignar a `Driver A` (`INSERT`/`UPDATE` `< 2s`), cancelar (`Case A` en `Driver A`), y reasignar `Driver A → Driver B` (`Driver B` recibe evento; `Driver A` recibe `0` eventos Realtime por `RT-F02-02`).

---

## 6. Riesgos Residuales

1. **`Driver A` desplazado en reasignación (`RT-F02-02`):** seguirá sin recibir evento Realtime hasta implementar **BLOQUE E (FCM Outbox)**; mientras tanto se refresca por polling/`visibilitychange`.
2. **Permisos en `/operations`:** tras retirar la suscripción Realtime de `user_permissions`, los cambios de permisos en caliente se reflejarán al recargar o volver a enfocar la pestaña (`visibilitychange`).
3. **Diferencia Local vs Staging:** PG17 local valida publicación/idempotencia/rollback SQL y build Next.js, pero la entrega WebSocket real de Supabase Realtime solo puede validarse en Staging.

---

## 7. Verificación Puntual `public.user_permissions` en `operations/page.tsx`

1. **Qué carga `loadSettings()` (`operations/page.tsx:86-93`):** llama únicamente a `getDispatchSettings()` (`setSettings(active)`); **no** consulta `user_permissions`.
2. **Qué carga `user_permissions` (`L415-423`):** los permisos `tickets.cancel` (`hasCancelPermission`, usado en `L2834`) y `rides.reassign` (`hasReassignPermission`, usado en `L1710, L1768, L2762, L2798`) se cargan dentro de **`loadData()`**.
3. **Qué hace la suscripción actual (`L587-593`):** al recibir eventos de `user_permissions` llama a `loadSettings()`, por lo que ni siquiera recargaba permisos (y en Staging nunca disparaba por `0` tablas en `supabase_realtime`).
4. **Polling y detección en sesión activa (`L504-511`, `L613-618`):** `loadData(true)` se ejecuta automáticamente cada **`60s`** cuando Realtime está suscrito (`10s` si está desconectado) y en `visibilitychange`, actualizando `hasCancelPermission` y `hasReassignPermission`. Además, el backend (`reassign_ride_driver_atomic` en Bloque B2) valida `public.has_permission('rides.reassign')` en cada invocación (`42501` inmediato).
5. **Conclusión:** Retirar la suscripción `user_permissions` en `operations/page.tsx:587-593` **no genera permisos desactualizados ni brecha funcional**. El diseño original de **BLOQUE D** sigue siendo **100% válido** sin ajustes adicionales.
