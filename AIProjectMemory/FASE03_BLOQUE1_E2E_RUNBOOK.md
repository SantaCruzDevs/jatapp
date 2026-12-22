# FASE03_BLOQUE1_E2E_RUNBOOK.md
## Runbook de Validación E2E — FASE 03 / BLOQUE 1 (Android + Vercel Preview + Supabase Staging)

- **Fecha:** `2026-12-15`
- **Estado previo:** `BLOQUE 1 = PARTIAL` (Implementación local y pruebas unitarias/estáticas/build `PASS`; pendiente validación E2E en vivo).
- **Modalidad de este documento:** Preparación y diagnóstico `READ-ONLY` (no ejecuta despliegues, cambios en Staging, ni mutaciones de cuentas).

---

## 1. Diagnóstico Previo y Variables Requeridas

### 1.1 Estado real verificado
- **Supabase Staging:** `sfasatzcowqwrtgsbagh` (`https://sfasatzcowqwrtgsbagh.supabase.co`), `82/82` migraciones.
- **Vercel Preview actual:** `dpl_2Y2qrnKCVTeGBUt9sWNKkcZfz8VB` sobre commit `51c99b1e0130ed35354d25461beb31ffcc080e7d` — alias `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/`.
- **Hallazgo crítico pre-E2E:** La adaptación Dual Transport (`Bearer`) de `apps/jat-app/app/api/auth/force-password-change/route.ts` y `apps/jat-app/lib/auth/require-active-user.ts` existe **solo en local**. El Preview actual (`51c99b1`) todavía ejecuta la versión cookie-only.
  - **Prerrequisito para `E2E-03` contra Preview:** Autorizar commit selectivo de BLOQUE 1 + push a `origin/staging` y verificar nuevo deployment `Ready` en Vercel Preview conectado exclusivamente a `sfasatzcowqwrtgsbagh`.
- **`apps/jat-driver`:** Configurado mediante `--dart-define` (`EnvConfig.fromDartDefines`), `HttpBffAuthService` construye `${env.bffBaseUrl}/api/auth/force-password-change` (por lo tanto `BFF_BASE_URL` **no debe llevar `/` final**). No contiene `SUPABASE_SERVICE_ROLE_KEY`.
- **Opción B habilitada para E2E en Android Emulator (sin SSO de Vercel Preview):**
  - Levantar BFF local conectado a Staging: `npm --prefix apps/jat-app run start -- -H 0.0.0.0 -p 3100` (puerto `3000` puede presentar `EACCES` en Windows).
  - En `apps/jat-driver`, `android/app/src/debug/AndroidManifest.xml` habilita `android:usesCleartextTraffic="true"` solo en builds debug para permitir `BFF_BASE_URL=http://10.0.2.2:3100` con `JAT_ENV=staging`.

### 1.2 Variables requeridas para compilar/ejecutar `apps/jat-driver` (Staging + BFF Local Opción B)
```bash
flutter run --dart-define=JAT_ENV=staging \
  --dart-define=SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=<STAGING_ANON_KEY> \
  --dart-define=BFF_BASE_URL=http://10.0.2.2:3100
```
- **Regla de seguridad:** Nunca pasar `SUPABASE_SERVICE_ROLE_KEY` en `--dart-define`, nunca usar `kttrzfwgccsukwkgogox` (Producción), y nunca imprimir secretos en logs.

---

## 2. Cuentas de Prueba Controladas

| Uso | Cuenta | Reglas |
| :--- | :--- | :--- |
| **`E2E-01`, `E2E-05`** | `Moto 1` (`DRIVER` Staging existente) | Solo lectura/login/restauración. **Prohibido** cambiar su contraseña o `is_active`. |
| **`E2E-02`, `E2E-03`, `E2E-04`, `E2E-06`** | Cuenta QA dedicada (`qa_driver_b1@motojat.test`, rol `DRIVER` + fila en `drivers` `status = 'available'`) | Cuenta sintética exclusiva para QA, con `must_change_password = true` inicial y limpieza/restauración al finalizar. |
| **`E2E-07`, `E2E-08`** | Cuenta Web QA controlada (rol `DRIVER` u `OPERATOR` con `must_change_password = true` temporal) | Validación en navegador contra Vercel Preview (`HttpOnly` cookies). |

---

## 3. Escenarios E2E (`E2E-01` .. `E2E-08`)

### `E2E-01` — Login normal `DRIVER` (Android)
- **Precondición:** App instalada en Android Emulator API 37 apuntando a Staging; sesión cerrada.
- **Pasos:** Ingresar correo y contraseña de `Moto 1` → pulsar *Iniciar sesión*.
- **Resultado esperado:** Autenticación en GoTrue, validación de `profiles` (`is_active = true`, `role = 'DRIVER'`, `must_change_password = false`) y `drivers` (`status != 'baja'`), persistencia de `access_token` + `refresh_token` en `FlutterSecureStorage`, navegación a `/home`.

### `E2E-02` — Login con `must_change_password = true` (Android)
- **Precondición:** Cuenta QA `qa_driver_b1@motojat.test` con `must_change_password = true`.
- **Pasos:** Iniciar sesión en `apps/jat-driver` con contraseña temporal.
- **Resultado esperado:** `AuthController` entra en `AuthStatus.mustChangePassword` y `GoRouter` bloquea `/home`, redirigiendo obligatoriamente a `MustChangePasswordScreen`.

### `E2E-03` — Cambio obligatorio de contraseña (Android + BFF Preview)
- **Precondición:** `E2E-02` activo y Preview actualizado con BLOQUE 1.
- **Pasos:** En `MustChangePasswordScreen`, ingresar contraseña temporal actual, nueva contraseña válida (cumpliendo complejidad) y confirmación → pulsar *Actualizar contraseña*.
- **Resultado esperado:** `POST https://jatapp-git-staging-daniel-murichis-projects.vercel.app/api/auth/force-password-change` con `Authorization: Bearer <access_token>` responde `200`; `profiles.must_change_password` pasa a `false` y se sella `password_changed_at`.

### `E2E-04` — Transición a Home tras cambio (Android)
- **Pasos:** Automático al recibir `200` en `E2E-03` (`completeForcedPasswordChange` invoca `restoreSession`).
- **Resultado esperado:** Tokens actualizados en `SecureSessionStorage`, estado `AuthStatus.authenticated`, navegación automática a `/home` mostrando perfil y móvil de la cuenta QA.

### `E2E-05` — Restauración de sesión (Android)
- **Pasos:** Con `Moto 1` (o cuenta QA tras `E2E-04`) autenticado en `/home`, cerrar completamente la app (swipe/kill) y reabrirla.
- **Resultado esperado:** `/splash` → `AuthController.restoreSession()` lee `refresh_token` de `SecureSessionStorage`, valida cuenta activa + `token_valid_after` y restaura `/home` sin pedir login.

### `E2E-06` — Revocación administrativa + recuperación segura (Android + Staging)
- **Precondición:** Cuenta QA `qa_driver_b1@motojat.test` con sesión activa en Android Emulator.
- **Pasos de desactivación:** Desde WebAdmin (`/admin/users` en Preview como `SUPERADMIN`) o RPC controlada en Staging, desactivar `qa_driver_b1@motojat.test` (`is_active = false` + `token_valid_after = clock_timestamp()` + ban GoTrue).
- **Verificación:**
  1. Reabrir app o disparar validación/refresh en Android → `validateActiveDriverAccount` / `requireActiveApiUser` detecta `is_active = false` o `iat < token_valid_after`.
  2. La app limpia `SecureSessionStorage` y redirige a `/login` con mensaje de cuenta desactivada/sesión revocada.
  3. Intentar llamar `POST /api/auth/force-password-change` con el `access_token` previo → responde `401` o `403`.
- **Restauración / Limpieza segura:** Reactivar o eliminar la cuenta sintética QA (`qa_driver_b1@motojat.test`) en Staging al terminar, verificando `0` cuentas sintéticas huérfanas y `Moto 1` intacto.

### `E2E-07` — Login Web (Vercel Preview)
- **Pasos:** Abrir `https://jatapp-git-staging-daniel-murichis-projects.vercel.app/login` en navegador e iniciar sesión con usuario Web QA.
- **Resultado esperado:** `POST /api/auth/login` retorna `200` y establece cookies `HttpOnly` SSR; navegación al dashboard sin errores.

### `E2E-08` — Cambio de contraseña Web (Vercel Preview)
- **Pasos:** Iniciar sesión en navegador con usuario Web QA con `must_change_password = true` → completar formulario en `/force-password-change`.
- **Resultado esperado:** `POST /api/auth/force-password-change` autentica vía cookies `HttpOnly` (`requireActiveApiUser` sin cabecera `Bearer`), retorna `200`, actualiza `must_change_password = false` y permite acceder al dashboard Web.

---

## 4. Checklist de Validación de Seguridad E2E

| Vector | Verificación Esperada |
| :--- | :--- |
| **Bearer JWT válido** | `POST /api/auth/force-password-change` con `Authorization: Bearer <jwt>` → `200` (solo si `must_change_password = true`). |
| **JWT expirado** | Rechazado (`401`) por `supabaseAdmin.auth.getUser(bearerToken)` / `GoTrue`. |
| **JWT revocado (`iat < token_valid_after`)** | Rechazado (`401`) en `requireActiveApiUser` y en `isJwtIssuedBeforeCutoff` (Flutter). |
| **Cuenta inactiva (`is_active = false`)** | Rechazada (`403`) en `requireActiveApiUser` y expulsada en `SupabaseAuthGateway`. |
| **Cookies Web `HttpOnly`** | `E2E-07` y `E2E-08` funcionan sin cabecera `Bearer` (`0` regresiones). |
| **Exposición `service_role`** | `0` ocurrencias de `SUPABASE_SERVICE_ROLE_KEY` en `apps/jat-driver/` y APK compilado. |
| **Logs sin credenciales** | Verificar `adb logcat` y logs Vercel sin imprimir `access_token`, `refresh_token`, contraseñas ni claves. |

---

## 5. Procedimiento de Recuperación / Rollback

- Si aparece regresión en Preview tras desplegar BLOQUE 1: revertir `apps/jat-app/app/api/auth/force-password-change/route.ts` en `staging` y redesplegar Preview (sin migraciones ni cambios de BD involucrados).
- Si la cuenta QA quedara desactivada o con `must_change_password = true` tras una interrupción: restaurarla o eliminarla mediante procedimiento controlado de QA en Staging, dejando `Moto 1` y `SUPERADMIN` sin cambios.
