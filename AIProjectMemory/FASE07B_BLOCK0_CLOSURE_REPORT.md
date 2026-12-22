# FASE 07B — CIERRE DEFINITIVO DEL BLOQUE 0 (LIMPIEZA Y REGRESIÓN HTTP)

- **Fecha:** `2026-12-22`
- **Rama / HEAD:** `staging` · `b51bcb5c7ab2be3c79db2cdc2b1c2ee020d430cc`
- **Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Servidor Local Next.js (`127.0.0.1:3105`)
- **Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** Intactos / no tocados.
- **Dictamen Final de Cierre:** **`PASS WITH OBSERVATIONS`** *(Bloque 0 validado en PG17, SQL Staging y Route Handlers HTTP `B1`/`B2`/`B3` con `0` residuos; única prueba pendiente por rate limit `429`: `auth.signUp()` `anon` directo en Staging)*.

---

## 1. Actividad A — Limpieza Selectiva en Supabase Staging (`sfasatzcowqwrtgsbagh`)

Se inspeccionaron las 6 empresas residuales `QA F07B B0` y sus dependencias (`company_invitations = 0`, `company_users = 0`, `customers = 0`, `rides = 0`, `companies` hijas `= 0`, `company_tax_mode_history = 1` cada una) y se eliminaron selectivamente por UUID exacto:

1. `96f40bbb-c055-40db-8628-d19ba10441d6` — `QA F07B B0 1797941992674` (+ `1` fila `company_tax_mode_history`)
2. `c2afb0cc-e6a8-4c78-b91d-8afaf6052106` — `QA F07B B0 1797942030321` (+ `1` fila `company_tax_mode_history`)
3. `326696bb-585f-4504-b303-61e63fbdfb73` — `QA F07B B0 1797942051771` (+ `1` fila `company_tax_mode_history`)
4. `731a3f70-ad80-460b-98c2-76bf6447f1e8` — `QA F07B B0 1797942083562` (+ `1` fila `company_tax_mode_history`)
5. `959d563b-2ec7-4ad8-8686-9ba6c2f324cd` — `QA F07B B0 1797942115596` (+ `1` fila `company_tax_mode_history`)
6. `295a6f59-d190-4f1c-8ff4-a8b9e3c26d6f` — `QA F07B B0 1797942220513` (+ `1` fila `company_tax_mode_history`)

---

## 2. Actividad B — Pruebas HTTP de Regresión (`test_f07b_b0_http_regression.mjs`)

Ejecutadas contra servidor local Next.js (`http://127.0.0.1:3105`) conectado a Supabase Staging (`sfasatzcowqwrtgsbagh`), obteniendo **`HTTP_F07B_B0_ALL_PASS`**:

### B1. `POST /api/auth/accept-invitation`
- Sin autenticación: **`401`** (`PASS`)
- Token inválido (`64` hex chars inexistente): **`404`** (`PASS`)
- Token vencido: **`410`** (`PASS`)
- Identidad diferente al destinatario: **`403`** (`PASS`)
- Cuenta desactivada administrativamente (`deactivated_at IS NOT NULL`): **`403`** (`PASS`)
- Invitación válida para usuario recién creado (`is_active = false` antes -> `is_active = true`, `role = 'CLIENT_USER'` después): **`200`** (`PASS`)
- Repetición de aceptación sobre token ya consumido: **`409`** (`PASS`)

*Nota técnica observada:* `POST /api/auth/login` rechaza con `401` cuentas con `is_active === false` (comportamiento esperado para el portal operativo), por lo que en B1 los usuarios inactivos iniciaron sesión SSR vía Supabase Auth para consumir `/api/auth/invitation-session` + `/api/auth/accept-invitation`.

### B2. `POST /api/admin/users` — Mode A
- Sin autenticación: **`401`** (`PASS`)
- Usuario autenticado `OPERATOR` sin permisos administrativos: **`403`** (`PASS`)
- `ADMIN` intentando asignar rol `ADMIN` (no permitido / sin autoescalamiento): **`403`** (`PASS`)
- `ADMIN` creando `OPERATOR`: **`200`**, `role = 'OPERATOR'`, `is_active = true` (`PASS`)
- `ADMIN` creando `DRIVER` con `movil_mode: 'auto'` (`D-063`): **`200`**, `role = 'DRIVER'`, `is_active = true`, `movil_number` entero asignado (`PASS`)

### B3. `POST /api/admin/companies/[companyId]/credentials`
- Sin autenticación: **`401`** (`PASS`)
- Usuario `OPERATOR` sin autorización: **`403`** (`PASS`)
- Acción inválida (`invalid_action`): **`400`** (`PASS`)
- `ADMIN` creando cuenta corporativa sobre empresa sintética: **`200`**, `profiles.role = 'CLIENT_USER'`, `profiles.is_active = true`, fila creada en `company_users` (`PASS`)

---

## 3. Actividad C — Control de Integridad en Staging (`sfasatzcowqwrtgsbagh`)

Tras la limpieza de todos los datos sintéticos (incluyendo los 3 usuarios `34aa1ab8-529b-4e03-8816-71c1bad82f8c`, `d098ac98-e416-4db2-8ba3-ecac860d80ee`, `94033424-f895-4e37-902b-887fc4526480` creados durante la prueba HTTP y sus referencias en `user_lifecycle_audit_log` / `drivers` / `profiles`), la verificación final confirmó:

- `auth.users`: **`39`** (baseline intacto)
- `public.profiles`: **`39`** (baseline intacto)
- `public.drivers`: **`21`** (baseline intacto)
- Empresas `QA F07B B0` / `QA HTTP`: **`0`**
- Usuarios sintéticos `qa-f07b-b0-*` / `qa-http-b0-*`: **`0`**
- Invitaciones sintéticas: **`0`**

---

## 4. Actividad D — Control de Rate Limit (`429 over_email_send_rate_limit`)

- No se repitieron llamadas a `auth.signUp()` durante esta sesión.
- El trigger `public.handle_new_user()` ya fue validado en Staging mediante `auth.admin.createUser` (que dispara el mismo `AFTER INSERT ON auth.users`) y en PG17; queda pendiente únicamente ejecutar 1 prueba `auth.signUp()` `anon` directo cuando se recupere la cuota de envío de correos de GoTrue en Staging. No se habilita registro público en esta etapa.
