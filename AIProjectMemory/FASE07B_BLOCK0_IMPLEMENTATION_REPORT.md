# FASE 07B — BLOQUE 0 + AJUSTES VISUALES ANDROID DRIVER: REPORTE DE IMPLEMENTACIÓN

- **Fecha:** `2026-12-22`
- **Rama / HEAD:** `staging` · `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entornos validados:** Local (`PG17` + `Flutter` + `emulator-5554`) y Supabase Staging (`sfasatzcowqwrtgsbagh`)
- **Estado:**
  - **TRABAJO A (FASE 07B — Bloque 0: Hardening de identidad):** `PASS` (PG17 + Staging)
  - **TRABAJO B (Ajustes visuales Android Driver):** `PASS` (`flutter analyze` 0 + `flutter test` 75/75 + `emulator-5554`)
  - **Producción (`kttrzfwgccsukwkgogox`), commits, push y deploys:** Intactos / no ejecutados.
  - **FASE 07B Bloque 1:** No iniciado (pendiente nueva autorización expresa).

---

## TRABAJO A — FASE 07B BLOQUE 0: HARDENING DE IDENTIDAD

### 1. Auditoría de Caminos de Creación de Usuarios
Se inspeccionaron todos los flujos de creación de identidades en `apps/jat-app`:
1. **`auth.users` trigger `public.handle_new_user()`** (`20260907000001`): aceptaba `raw_user_meta_data->>'role'` (`OPERATOR`, `DRIVER`, `CLIENT_USER`) con `is_active = true` por defecto.
2. **`POST /api/admin/users`** (`apps/jat-app/app/api/admin/users/route.ts`): Mode A realizaba `upsert` en `public.profiles` sin especificar `is_active: true`.
3. **`POST /api/admin/companies/[companyId]/credentials`** (`apps/jat-app/app/api/admin/companies/[companyId]/credentials/route.ts`): creaba cuentas corporativas (`CLIENT_USER`) con `upsert` en `public.profiles` sin especificar `is_active: true`.
4. **`POST /api/auth/accept-invitation` + `public.accept_company_invitation_atomic(TEXT)`** (`apps/jat-app/app/api/auth/accept-invitation/route.ts`, `20261210000002`): exigían `is_active_account() IS TRUE` antes de validar el token, bloqueando cuentas recién registradas con `is_active = false`.

### 2. Migraciones Creadas y Aplicadas en Staging (`sfasatzcowqwrtgsbagh`)
- **Migración:** `apps/jat-app/supabase/migrations/20261222000002_f07b_b0_identity_hardening.sql` (registrada en `supabase_migrations.schema_migrations` con `version = '20261222000002'`).
- **Rollback:** `apps/jat-app/supabase/migrations/rollback/20261222000002_f07b_b0_identity_hardening_rollback.sql`.
- **Cambios SQL:**
  1. `public.handle_new_user()` ignora completamente `raw_user_meta_data->>'role'` y crea todo nuevo perfil con `role = 'CLIENT_USER'` e `is_active = FALSE`.
  2. `public.protect_profile_security_columns()` permite la transición `is_active: FALSE -> TRUE` exclusivamente cuando `deactivated_at IS NULL`, `deactivation_reason IS NULL`, `NEW.role = 'CLIENT_USER'`, `current_user IN ('postgres', 'supabase_admin')` y `current_setting('jat.allow_invitation_activation', true) = '1'`, sin modificar ninguna otra columna de seguridad.
  3. `public.accept_company_invitation_atomic(TEXT)` valida `auth.uid()`, rechaza cuentas desactivadas administrativamente (`deactivated_at IS NOT NULL OR deactivation_reason IS NOT NULL`), exige validación FASE 05 (`token_valid_after` + `session_id`), valida token/vigencia/email coincidente y solo entonces activa `is_active = TRUE`.

### 3. Cambios de Código (`apps/jat-app`)
- `apps/jat-app/app/api/admin/users/route.ts`: añadido `is_active: true` explícito en el `upsert` de `public.profiles` (Mode A).
- `apps/jat-app/app/api/admin/companies/[companyId]/credentials/route.ts`: añadido `is_active: true` explícito en el `upsert` de `public.profiles`.
- `apps/jat-app/app/api/auth/accept-invitation/route.ts`: validación de sesión JWT, bloqueo de roles internos y cuentas desactivadas administrativamente, validación FASE 05 (`token_valid_after` + `session_id`), delegando la activación atómica al RPC `accept_company_invitation_atomic`.
- Validación de compilación: `npx tsc --noEmit` (`0`) y `npx eslint` sobre los 3 archivos (`0` errores).

### 4. Regresión Detectada y Resuelta Durante Pruebas en Staging
- **Hallazgo:** Al probar `accept_company_invitation_atomic` en Staging real con usuario `authenticated`, `trg_protect_profile_security_columns` rechazó el `UPDATE` de `is_active = TRUE` (`42501`) porque `auth.jwt()->>'role'` es `'authenticated'` aunque la RPC sea `SECURITY DEFINER`.
- **Resolución:** Se actualizó `protect_profile_security_columns()` y `accept_company_invitation_atomic()` mediante variable transaccional local (`jat.allow_invitation_activation = '1'`) restringida a `current_user IN ('postgres', 'supabase_admin')` y cuentas sin baja previa (`deactivated_at IS NULL`).

### 5. Resultados de Pruebas
- **PG17 (`apps/jat-app/scripts/test_f07b_b0_identity_hardening.mjs` — `DB` + `DB_RB`):** `F07B_B0_PG17_ALL_PASS`.
  - Casos 1–7 (`SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, sin rol -> todos `CLIENT_USER | false`): `PASS`.
  - Casos 8–9 (creación administrativa `OPERATOR`/`DRIVER` con `is_active = true`): `PASS`.
  - Caso 11 (invitación inexistente/expirada/revocada mantiene `is_active = false`): `PASS`.
  - Caso 12 (identidad diferente rechazada, `is_active = false`): `PASS`.
  - Caso 13 (`DRIVER` y cuenta desactivada administrativamente bloqueados de invitación): `PASS`.
  - Caso 14 (FASE 05 `token_valid_after` bloquea aceptación de invitación): `PASS`.
  - Casos 10 & 15 (invitación válida activa `CLIENT_USER`, `is_active_account() = true`): `PASS`.
  - Rollback `DB_RB`: `PASS`.
- **Supabase Staging (`apps/jat-app/scripts/test_f07b_b0_staging_regression.mjs`):** `STAGING_F07B_B0_ALL_PASS`, con limpieza verificada (`0` usuarios sintéticos residuales).

---

## TRABAJO B — AJUSTES VISUALES ANDROID DRIVER (`apps/jat-driver`)

### 1. Archivos Modificados
- `apps/jat-driver/lib/features/shell/presentation/driver_shell_screen.dart`
- `apps/jat-driver/lib/app/router.dart`

### 2. Cambios Aplicados
- **Orden final de navegación (`NavigationBar` + `StatefulShellRoute.indexedStack`):**
  1. Izquierda (índice `0`): **Historial** (`/history`) — `Icons.history_outlined` / `Icons.history_rounded`
  2. Centro (índice `1`): **Inicio** (`/home`) — `Icons.two_wheeler_outlined` / `Icons.two_wheeler_rounded`
  3. Derecha (índice `2`): **Balance** (`/balance`) — `Icons.payments_outlined` / `Icons.payments_rounded`
- **Icono de Balance:** reemplazado `account_balance_wallet` por `Icons.payments_outlined` / `Icons.payments_rounded` (billete).
- Sin cambios en colores, tipografías, tarjetas, lógica financiera ni pantallas operativas.

### 3. Pruebas y Verificación Visual Android
- `flutter analyze`: `No issues found!` (`0`).
- `flutter test`: `75/75 All tests passed!`.
- **Emulador `emulator-5554`:** APK Debug Staging compilado e instalado (`adb install -r`), verificando visualmente:
  - Pestaña **Inicio** en el centro (seleccionada por defecto tras abrir).
  - Pestaña **Historial** a la izquierda (navega y selecciona correctamente).
  - Pestaña **Balance** a la derecha con icono de billete (navega a **Mi Balance** y selecciona correctamente).
