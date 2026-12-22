# FASE 03 — BLOQUE E: Discovery Técnico de FCM Transactional Outbox

- **Fecha:** `2026-12-15`
- **Entorno de referencia:** Supabase Staging **`sfasatzcowqwrtgsbagh`** (`82/82` migraciones) | Rama `staging` @ `51c99b1e0130ed35354d25461beb31ffcc080e7d`
- **Modalidad:** Exclusivamente `READ-ONLY` (sin cambios de código, migraciones, BD ni configuración Firebase).
- **Conclusión:** **`FASE03_BLOQUE_E_DISCOVERY_PASS`**

---

## 1. Estado Actual Verificado (`apps/jat-app` y Staging)

- **Catálogo Staging (`BEGIN READ ONLY`):** `0` tablas FCM (`user_device_tokens`, `device_tokens`, `notification_outbox` inexistentes).
- **Dependencias (`apps/jat-app/package.json`):** `firebase-admin` no está instalado aún.
- **Autenticación API (`apps/jat-app/lib/auth/require-active-user.ts:49-95`):** `requireActiveApiUser` actualmente usa `createServerClient()` (cookies Web) y valida `profiles.is_active` + `token_valid_after`, pero **aún no soporta `Authorization: Bearer <access_token>`** para Flutter (`D-055`).
- **Patrón Cron/Worker existente (`apps/jat-app/app/api/cron/backup/route.ts:1-45`):** Valida `Authorization: Bearer ${CRON_SECRET}`, aplica `assertSafeSupabaseUrl()` (`env-guard.ts`) y usa `createAdminClient` (`SUPABASE_SERVICE_ROLE_KEY`) con lock atómico en PostgreSQL.
- **Origen de mutaciones de carrera (`apps/jat-app/lib/services/rides.ts`, `corporate-rides.ts`):**
  - Central invoca directamente `assign_ride_driver_atomic` (`L261`), `reassign_ride_driver_atomic` (`L478`), `update_ride_status_atomic` (`L291`) y `approveSurcharge`/`rejectSurcharge` (`L353, L406`).
  - Portal Corporativo invoca `assign_corporate_favorite_driver_atomic` (`corporate-rides.ts:453`).

---

## 2. Arquitectura Recomendada: Trigger Transaccional en `public.rides` + Outbox + Dispatcher Next.js

### 2.1 Comparación de alternativas para encolar eventos
| Alternativa | Ventajas | Desventajas | Dictamen |
| :--- | :--- | :--- | :---: |
| **A. Trigger `AFTER INSERT OR UPDATE` en `public.rides` (`trg_enqueue_ride_fcm_outbox`)** | **0 modificaciones a las 4 RPCs existentes**; captura uniforme de `assign`, `reassign`, `cancel`, `favorite` y `surcharge`; atomicidad 100% garantizada. | Requiere `txid_current()` en `event_key` para unicidad por transacción. | **RECOMENDADA** |
| **B. Modificar cada RPC (`assign`, `reassign`, `update_status`, `assign_favorite`)** | Explícito en cada función. | Duplica lógica en 4 RPCs ya endurecidas en B/B2 y no cubre `approveSurcharge`/`rejectSurcharge` (que actualizan `rides` directo). | Descartada |
| **C. Llamar FCM directo desde Route Handler / cliente** | Sin tabla outbox. | Rompe atomicidad (puede fallar FCM o enviar push de transacción revertida), sin reintentos ni deduplicación. | Rechazada |

### 2.2 Tabla `public.user_device_tokens`
- Columnas: `id UUID PK`, `profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `fcm_token TEXT NOT NULL UNIQUE`, `platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios'))`, `device_id TEXT`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Alcance de plataforma:** El esquema conserva `('android', 'ios')` para evitar migración futura, pero en esta fase piloto `/api/mobile/device-tokens` y `register_device_token_atomic` aceptan **únicamente `platform = 'android'`** (`400`/`22023` si es distinto).
- **Multi-dispositivo y privilegios mínimos:** `REVOKE ALL ON TABLE public.user_device_tokens FROM PUBLIC, anon, authenticated; GRANT SELECT ON TABLE public.user_device_tokens TO authenticated;` (RLS `profile_id = auth.uid() AND is_active_account()`). Todas las escrituras pasan exclusivamente por `register_device_token_atomic(p_fcm_token, p_platform, p_device_id)` y `deactivate_device_token_atomic(p_fcm_token)` (`SECURITY DEFINER`, `OWNER postgres`, `auth.uid() IS NOT NULL`, `is_active_account()`, `REVOKE service_role`), evitando que un cliente modifique `profile_id` o tokens ajenos.

### 2.3 Tabla `public.notification_outbox` y Lease (`locked_at` + `lock_token`)
- Columnas: `id UUID PK`, `event_key TEXT NOT NULL UNIQUE`, `target_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `event_type TEXT NOT NULL CHECK (event_type IN ('RIDE_ASSIGNED', 'RIDE_REASSIGNED_AWAY', 'RIDE_CANCELLED', 'SURCHARGE_RESOLVED'))`, `payload JSONB NOT NULL`, `delivery_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER'))`, `attempt_count INT NOT NULL DEFAULT 0`, `max_attempts INT NOT NULL DEFAULT 5`, `next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `locked_at TIMESTAMPTZ`, `lock_token UUID`, `last_error TEXT`, `sent_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Mecanismo de Lease (`120s`) contra workers caídos:**
  - `claim_notification_outbox_batch(p_batch_size INT DEFAULT 25, p_lock_token UUID DEFAULT gen_random_uuid())` selecciona filas con `(delivery_status IN ('PENDING', 'FAILED') AND next_retry_at <= now()) OR (delivery_status = 'PROCESSING' AND locked_at < now() - INTERVAL '120 seconds')` con `attempt_count < max_attempts`, usando **`FOR UPDATE SKIP LOCKED`**, y actualiza `delivery_status = 'PROCESSING'`, `locked_at = now()`, `lock_token = p_lock_token`.
  - `mark_notification_outbox_result(...)` exige **`WHERE id = p_id AND delivery_status = 'PROCESSING' AND lock_token = p_lock_token`**, impidiendo que un worker cuyo lease expiró sobrescriba el estado de otro worker concurrente.
  - Eventos `PROCESSING` abandonados que ya alcanzaron `max_attempts` se mueven a `DEAD_LETTER` en el sweep.
- **Trigger `trg_enqueue_ride_fcm_outbox` (`AFTER INSERT OR UPDATE ON public.rides`) y `event_key`:**
  - Para no perder múltiples transiciones sobre una misma carrera dentro de una misma transacción (p. ej. `A → B → A` con mismo `txid_current()`), `event_key` usa secuencia monotónica dedicada `nextval('public.notification_outbox_event_seq')`: ej. `'ride_assigned:' || NEW.id || ':' || NEW.driver_id || ':' || txid_current() || ':' || nextval(...)`.
  - **Caminos cubiertos:**
    1. `RIDE_ASSIGNED`: `NEW.driver_id IS NOT NULL` (`OLD IS NULL OR OLD.driver_id IS DISTINCT FROM NEW.driver_id`) y `NEW.status IN ('assigned', 'ontheway')` (cubre `assign_ride_driver_atomic`, `reassign_ride_driver_atomic`, `assign_corporate_favorite_driver_atomic`).
    2. `RIDE_REASSIGNED_AWAY`: `TG_OP = 'UPDATE'`, `OLD.driver_id IS NOT NULL`, `OLD.driver_id IS DISTINCT FROM NEW.driver_id` y `OLD.status IN ('assigned', 'ontheway')` (cierra brecha `RT-F02-02`).
    3. `RIDE_CANCELLED`: `TG_OP = 'UPDATE'`, `OLD.status IS DISTINCT FROM NEW.status`, `NEW.status = 'cancelled'` y `COALESCE(NEW.driver_id, OLD.driver_id) IS NOT NULL` (si no tiene conductor asignado, no encola).
    4. `SURCHARGE_RESOLVED`: `TG_OP = 'UPDATE'`, `OLD.surcharge_status = 'pending'`, `NEW.surcharge_status IN ('approved', 'rejected')`, `NEW.driver_id IS NOT NULL` y `NEW.status IN ('assigned', 'ontheway')`.
  - **Transiciones ignoradas (sin notificación):** creación `pending` sin conductor, `assigned → ontheway`, `ontheway → completed`, `confirm_ride_fare_atomic` sin cambio de conductor/estado.
- **Entrega `at-least-once` e idempotencia en Android:** FCM **no garantiza `exactly-once` delivery** (si FCM acepta el envío y el worker cae antes de marcar `SENT`, al vencer el lease de `120s` otro worker reenviará el evento). Por ello se adopta entrega **`at-least-once`** + **deduplicación persistente en Android** (almacenando `data.event_key` en almacenamiento local persistente con TTL/ventana antes de notificar) y consulta obligatoria a `public.rides` como fuente de verdad (`D-056`, `D-060`).

---

## 3. Integración FCM y Worker en Next.js (`apps/jat-app`)

- **Transporte FCM HTTP v1:**
  - *Opción 1 (`firebase-admin`)*: SDK oficial, gestiona OAuth2 token cache y errores tipados (`messaging/registration-token-not-registered`). Requiere `npm install firebase-admin`.
  - *Opción 2 (Zero-dependency Node `crypto` + `fetch`)*: firma JWT RS256 con `FIREBASE_CLIENT_EMAIL` y `FIREBASE_PRIVATE_KEY` contra Google OAuth2 y llama `https://fcm.googleapis.com/v1/projects/{FIREBASE_PROJECT_ID}/messages:send`. Sin dependencias externas nuevas.
  - **Variables de entorno servidor (solo Next.js/Vercel, nunca en Flutter):** `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (o `FIREBASE_SERVICE_ACCOUNT_JSON`) + `CRON_SECRET`.
- **Despacho y latencia:**
  - RPCs servidor `claim_notification_outbox_batch(p_batch_size INT)` (`FOR UPDATE SKIP LOCKED`, `SECURITY DEFINER`, `service_role` exclusivo) y `mark_notification_outbox_result(...)`.
  - Endpoint `/api/cron/notifications-dispatch` (`POST`, `CRON_SECRET`) como sweep de reintentos/recuperación, más endpoint `/api/notifications/flush` (invocado best-effort por Central tras `assign`/`reassign`/`cancel`/`surcharge` para latencia `< 2s`).
  - Backoff exponencial (`30s * 2^attempt_count`); al alcanzar `max_attempts = 5` pasa a `DEAD_LETTER`. Ante `UNREGISTERED`/`NOT_FOUND` de FCM, desactiva `user_device_tokens.is_active = FALSE`.

---

## 4. Seguridad, Endpoints, RLS y Compatibilidad Android (`D-055`, `D-056`, `D-060`)

- **`/api/notifications/flush` (`POST`):** exige sesión activa de Central (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR` vía `requireActiveApiUser`), rechaza `DRIVER`/`CLIENT_USER`/`anon` (`403`/`401`), acota `p_batch_size <= 25` y aplica cooldown anti-abuso (evita procesamiento global no autorizado).
- **`/api/cron/notifications-dispatch` (`POST`):** exige `Authorization: Bearer ${CRON_SECRET}` (`401` si inválido, `500` si no configurado) + `assertSafeSupabaseUrl()`.
- **`claim_notification_outbox_batch` y `mark_notification_outbox_result`:** `SECURITY DEFINER`, `OWNER postgres`, `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;`, y guardia interna `IF auth.uid() IS NOT NULL OR auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION ... 42501`.
- **`user_device_tokens`:** `SELECT` exclusivo para `authenticated` (`profile_id = auth.uid() AND is_active_account()`); escrituras exclusivamente vía RPCs `SECURITY DEFINER` (`register_device_token_atomic` y `deactivate_device_token_atomic` con `platform = 'android'` obligatorio en piloto).
- **`notification_outbox`:** `REVOKE ALL FROM PUBLIC, anon, authenticated` (acceso directo bloqueado).
- **Endpoint `/api/mobile/device-tokens` (`POST`/`DELETE`):** adapta `requireActiveApiUser` para soportar `D-055` Dual Transport (`Authorization: Bearer <access_token>` validando `is_active` y `token_valid_after`), sin exponer `SUPABASE_SERVICE_ROLE_KEY` ni claves Firebase al cliente Flutter.
- **Flujo Android (`apps/jat-driver` futuro):** registra token tras login válido (`D-055`), renueva en `onTokenRefresh`, en foreground/background/terminated deduplica por `data.event_key` en almacenamiento persistente local (`at-least-once`), abre la carrera consultando `public.rides` en Supabase bajo RLS y desactiva token al cerrar sesión o expirar.

---

## 5. Impact Analysis, Matriz de Riesgos y Decisiones Pendientes

- **Dependencias:** Requiere **BLOQUES B, B2, C y D** (ya integrados en Staging `82/82`) y configuración de proyecto Firebase + variables de entorno en Vercel Preview/Staging antes de probar envío real.
- **Matriz de Riesgos:**
  1. *Worker cae en `PROCESSING`:* mitigado con lease de `120s` (`locked_at`) + `lock_token` único en `claim`/`mark`.
  2. *FCM acepta pero worker falla antes de `SENT`:* entrega `at-least-once` + deduplicación persistente por `event_key` en Android.
  3. *Múltiples transiciones en misma transacción:* mitigado con `txid_current() || ':' || nextval('public.notification_outbox_event_seq')`.
  4. *Tokens obsoletos en dispositivos compartidos:* mitigado con `ON CONFLICT (fcm_token) DO UPDATE SET profile_id = auth.uid()` y desactivación automática ante `UNREGISTERED`.
- **Decisiones pendientes antes de Staging con envío real:** provisión de credenciales Firebase (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) y `CRON_SECRET` en Vercel Preview.

---

## 6. Criterios de Aceptación y Plan de Pruebas (Para Futura Implementación)

1. **PG17 (`DB` + `DB_RB`):** `assign`/`reassign`/`cancel`/`surcharge_resolved` insertan en `notification_outbox` atómicamente (`ROLLBACK` deja `0` filas); múltiples transiciones en una transacción generan `event_key` distintos sin pérdida; `claim_notification_outbox_batch` respeta `FOR UPDATE SKIP LOCKED`, recupera `PROCESSING` tras `locked_at < now() - 120s` y rechaza `mark_notification_outbox_result` con `lock_token` expirado; `claim`/`mark` rechazan `authenticated`/`anon`; `user_device_tokens` rechaza escrituras directas y acepta solo `platform = 'android'`; rollback `DB_RB` restaura `1:1`.
2. **Unitarias / Mock FCM:** envío HTTP v1 con mock, backoff a `DEAD_LETTER`, desactivación `is_active = FALSE` ante `UNREGISTERED`, validación `D-055` Bearer en `/api/mobile/device-tokens`, autorización Central en `/api/notifications/flush` y `CRON_SECRET` en `/api/cron/notifications-dispatch`.
3. **Staging + Emulador Android API 37:** push real en asignación, reasignación (`Driver A` desplazado y `Driver B` asignado) y cancelación, con deduplicación en cliente.

---

## 7. Conclusión

**`FASE03_BLOQUE_E_FINAL_DESIGN_PASS`** — Diseño definitivo cerrado (lease `120s` + `lock_token`, entrega `at-least-once` con deduplicación Android, seguridad de endpoints y `user_device_tokens`, validación completa de triggers con secuencia por evento y piloto acotado a `platform = 'android'`). Esperando autorización expresa para implementación local + PG17.
