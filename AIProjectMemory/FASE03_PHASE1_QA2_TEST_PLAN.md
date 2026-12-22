# FASE 03 — Plan de Pruebas QA2 (Validación Completa de Fase 1 en Staging)

**Fecha:** 2026-12-21  
**Entorno objetivo futuro:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + BFF (`http://localhost:3105` o Vercel Preview `staging`)  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Estado:** `DESIGN READY — NO EJECUTADO (PENDIENTE DE AUTORIZACIÓN)`  

---

## 1. Alcance y Separación de Pruebas

QA2 valida los escenarios de seguridad, aislamiento entre conductores, reasignación `DRIVER A → DRIVER B`, polling residual `45 s`, pestaña oculta (`document.hidden`) e integridad de eventos SSE que quedaron `NOT RUN` en QA1.

Se divide estrictamente en:
- **Bloque RO (Solo Lectura — Sin escrituras en Staging):** `QA2-01A` (`401` sin sesión), `QA2-01B` (`403` `CLIENT_USER`), `QA2-01C` (`200` `ADMIN`/`SUPERVISOR` y `DRIVER` activo), `QA2-04A` (0 polling sin carreras), `QA2-04C` (pestaña oculta/visible sin CDP adjunto) y `QA2-05A` (inspección de payload SSE).
- **Bloque RW (Requiere Escritura Controlada en Staging — Autorización expresa):** `QA2-01D` (`DRIVER` `baja`/inactivo y revocación `token_valid_after`), `QA2-02` (aislamiento `DRIVER A` vs `DRIVER B` con carrera sintética), `QA2-03` (reasignación `A → B` y reconciliación), `QA2-04B` (polling residual `45 s` con carrera asignada) y `QA2-05B` (eventos tras revocación).

---

## 2. Inventario Verificado en Supabase Staging (`sfasatzcowqwrtgsbagh`)

Consulta `READ-ONLY` ejecutada el `2026-12-21`:
- **`profiles`:**
  - `SUPERADMIN` activo: `1` (`must_change_password=false`)
  - `ADMIN` activo: `1` (`must_change_password=false`)
  - `SUPERVISOR`: `3` activos + `1` inactivo (`is_active=false`)
  - `OPERATOR`: `3` activos + `1` inactivo (`is_active=false`, `must_change_password=true`)
  - `DRIVER`: `21` activos (`Móvil #1`..`#21`, todos `must_change_password=false`; **0** `DRIVER` inactivos)
  - `CLIENT_USER`: `8` activos
- **`drivers`:** `21` registros (`movil_number` `1..21`), **todos con `status = 'available'`** (`0` en `baja`, `offline` o `busy`).
  - **DRIVER A (`Móvil #1`):** `driver.id = d696443d-81e6-4063-a6e6-8965aca79e74`, `profile_id = 8d67a7a2-39f6-49cb-947e-a64749534737`, `status = available`.
  - **DRIVER B (`Móvil #2`):** `driver.id = 6a6a8792-540b-47a2-b901-1073395f444d`, `profile_id = 29cfee42-0d66-4393-8459-47c3a388e450`, `status = available` *(nota: posee `1` token FCM activo `210535ea-6acb-4982-b658-f7d1d8b582f8` en `user_device_tokens`)*.
- **`rides` activas (`pending`, `assigned`, `ontheway`):** `0` filas (`[]`). *(Nota: las carreras históricas cerradas como `SJ-2612-000086` no deben reutilizarse ni modificarse.)*

### Tabla del Plan de Datos de Prueba

| Elemento | Estado actual (verificado en Staging) | Acción futura | Restauración |
|---|---|---|---|
| **DRIVER A (`Móvil #1`)** | `driver.id = d696443d-...`, `status = available`, `0` carreras activas | Asignar carrera sintética QA (`assigned`), luego reasignar a DRIVER B | Verificar `status = available` y `0` carreras activas al finalizar |
| **DRIVER B (`Móvil #2`)** | `driver.id = 6a6a8792-...`, `status = available`, `0` carreras activas, `1` token FCM Android activo | Recibir reasignación de carrera sintética QA (`assigned`) | Verificar `status = available`, `0` carreras activas y limpiar `notification_outbox` generado |
| **Carrera de prueba** | No existe ninguna carrera activa (`[]`) | Crear `1` carrera sintética `QA2-PHASE1` vía RPC/flujo normal (`pending` → `assigned` a A → reasignada a B) | Eliminar `ride_reassignments`, `ride_timeline`, `notification_outbox` y la carrera sintética `QA2-PHASE1` |
| **Asignación / Reasignación** | Sin asignaciones activas | Ejecutar `assign_ride_driver_atomic` (→ A) y `reassign_ride_driver_atomic` (A → B) desde cuenta Central | Revertida al eliminar la carrera sintética y sus registros hijos; `drivers.status` vuelve a `available` |
| **DRIVER inactivo / `baja` / revocado** | **No existe** ningún `DRIVER` inactivo o `baja` en Staging (`21/21` activos) | Crear `1` cuenta sintética efímera `DRIVER` (para probar `baja`, `is_active=false` y `token_valid_after`) **sin tocar** `Móvil #1..#21` | Eliminar usuario Auth sintético, `drivers` y `profiles` efímeros *(si se evita `user_lifecycle_audit_log` sobre cuentas reales)* |

---

## 3. Plan de Restauración de Staging

1. **Orden de limpieza al finalizar el Bloque RW:**
   - Eliminar registros en `public.notification_outbox` asociados al `ride_id` sintético `QA2-PHASE1` (sin ejecutar `/api/notifications/flush` durante QA2 para no enviar push FCM real al emulador de `Móvil #2`).
   - Eliminar registros en `public.ride_reassignments` asociados al `ride_id` sintético.
   - Eliminar registros en `public.ride_timeline` asociados al `ride_id` sintético.
   - Eliminar la carrera sintética `public.rides` (`id = <qa_ride_id>`).
   - Confirmar que `Móvil #1` (`d696443d-...`) y `Móvil #2` (`6a6a8792-...`) quedan con `status = 'available'` y `0` carreras activas.
   - Si se creó cuenta efímera para `QA2-01D`/`QA2-05B`, eliminar su `drivers`, `profiles` y usuario en `auth.users`.
2. **Operaciones no completamente reversibles (advertencia):**
   - Si se ejecutara `apply_user_lifecycle_mutation` o `reactivate_driver` sobre un conductor existente, se inserta un registro append-only en `user_lifecycle_audit_log` y puede alterarse `token_valid_after`. Por eso **se prohíbe** usar cuentas reales/piloto para `QA2-01D` y `QA2-05B` (usar cuenta sintética efímera o pruebas locales/unitarias para `exp`/`token_valid_after`).
   - Los contadores de secuencia de `ride_code` (`SJ-YYMM-XXXXXX`) incrementan en `1` al crear una carrera sintética; no es reversible pero es inocuo en Staging.

---

## 4. Matriz Completa de Pruebas QA2

| ID | Tipo | Objetivo | Precondiciones | Cuenta | Acción | Resultado esperado | Evidencia a recopilar | Efectos en Staging | Restauración | Criterio PASS/FAIL |
|---|---|---|---|---|---|---|---|---|---|---|
| **QA2-01A** | RO | Rechazo sin sesión | Servidor apuntando a Staging | Anónimo | `GET /api/realtime/rides` | HTTP `401` JSON | Status HTTP y body | Ninguno | N/A | **PASS:** `401` sin fuga de datos |
| **QA2-01B** | RO | Rechazo `CLIENT_USER` | Cuenta `CLIENT_USER` activa | `CLIENT_USER` | `GET /api/realtime/rides` | HTTP `403` JSON | Status HTTP y body | Ninguno | N/A | **PASS:** `403` |
| **QA2-01C** | RO | Acceso autorizado `ADMIN`/`SUPERVISOR` y `DRIVER` | Cuentas activas | `ADMIN` y `DRIVER A` | `GET /api/realtime/rides` | HTTP `200` `text/event-stream`, frame `SUBSCRIBED` | Network status + frame inicial | Ninguno | N/A | **PASS:** `200` SSE y `0` WS `403` |
| **QA2-01D** | RW | Rechazo `DRIVER` `baja`/inactivo y `exp` | Cuenta efímera `DRIVER` | `DRIVER` efímero | Probar SSE con `status='baja'`, luego `is_active=false`, y JWT `exp` vencido | `403` al conectar si `baja`/`inactivo`; `SESSION_REVOKED` + cierre si `exp` vence | Status HTTP / frames SSE | Usuario efímero temporal | Eliminar usuario efímero | **PASS:** `403` en ingreso y cierre efectivo ante `exp` |
| **QA2-02** | RW | Aislamiento `DRIVER A` vs `DRIVER B` | Sesiones simultáneas `DRIVER A` y `DRIVER B` en SSE | `DRIVER A`, `DRIVER B`, `ADMIN` | Asignar carrera sintética a `B` (y luego intentar manipular `?driver_id=` en query) | `B` recibe `INSERT`/`UPDATE`; `A` recibe **`0`** eventos de `B`; query params manipulados ignorados | Logs SSE de `A` y `B` | `1` carrera sintética + timeline + outbox | Limpieza §3 | **PASS:** `0` eventos de `B` en stream de `A` |
| **QA2-03** | RW | Reasignación `DRIVER A → DRIVER B` | Carrera sintética asignada a `A`; `A` y `B` en `/driver` | `ADMIN`, `DRIVER A`, `DRIVER B` | Reasignar carrera `A → B` (`reassign_ride_driver_atomic`); probar también reconexión SSE de `A` | `B` muestra la carrera inmediatamente vía SSE; `A` la elimina en `<= 45 s` (reconciliación residual) o inmediato al reconectar SSE sin duplicados | Capturas/Network de `A` y `B` | `ride_reassignments` + `timeline` + `outbox` | Limpieza §3 | **PASS:** `B` la ve, `A` deja de verla (`<= 45 s`), `0` duplicados |
| **QA2-04A** | RO | Sin polling residual con `0` carreras | `DRIVER` con `0` carreras activas y SSE conectado | `DRIVER A` | Observar Network `60 s` en pestaña visible | `0` requests periódicos a `rides` o `/api/auth/me` | Log Network `60 s` | Ninguno | N/A | **PASS:** `0` polls en `60 s` |
| **QA2-04B** | RW | Polling residual `45 s` con carrera asignada | `DRIVER` con `1` carrera asignada y SSE conectado | `DRIVER B` | Observar Network `100 s` en pestaña visible | Aprox. `2` reconciliaciones (~`45 s` c/u), nunca cada `10 s` | Timestamps Network | Usa carrera sintética de QA2-02/03 | Limpieza §3 | **PASS:** intervalo `~45 s` |
| **QA2-04C** | RO | Pestaña oculta → visible (sin CDP adjunto) | Navegador sin DevTools CDP bloqueando visibilidad (verificación manual en Network/proxy logs del servidor local) | `ADMIN` y `DRIVER` | Cambiar a otra pestaña en la **misma ventana** por `>= 20 s` y regresar | Al ocultarse: cierra SSE y `0` pings `/auth/v1/health` o `rides`; al volver: `1` nuevo SSE y `1` reconciliación | Logs del servidor local `:3105` + DevTools | Ninguno | N/A | **PASS:** cierre en `hidden` y `1` reconexión en `visible` |
| **QA2-05A** | RO | Integridad de payload SSE | Conexión SSE abierta de `DRIVER` | `DRIVER` | Capturar frames SSE | Solo `DRIVER_SAFE_FIELDS`, sin tokens, cookies, emails ni `SERVICE_ROLE_KEY` | Payload capturado | Ninguno | N/A | **PASS:** payload mínimo sin secretos |
| **QA2-05B** | RW | Cierre tras revocación (`token_valid_after`) | SSE abierto de cuenta efímera `DRIVER` | `DRIVER` efímero + `ADMIN` | Revocar sesión (`token_valid_after = now()` / `DEACTIVATED`), esperar ciclo `<= 100 s` | Stream emite `SESSION_REVOKED` y se cierra en `<= 100 s`; intentos posteriores devuelven `401`/`403` | Timestamp revocación vs cierre SSE | Usuario efímero | Eliminar usuario efímero | **PASS:** cierre `<= 100 s` y rechazo posterior |
