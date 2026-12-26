# FASE 08 — BLOQUE 4B: RUNBOOK DE CUTOVER COORDINADO EN STAGING

**Fecha:** 2026-12-26  
**Rama:** `staging` (`779ab4bf69a2bf068be29486b6e01e31f179599c` → `origin/staging`)  
**Entorno objetivo:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + Vercel Preview (`https://staging.motojat.santacruzdevs.com`)  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **INTACTOS — PROHIBIDO TOCAR**  
**Dictamen:** **`READY FOR STAGING CUTOVER`** *(Ejecutar únicamente tras autorización expresa del responsable del proyecto).*

---

## 1. Secuencia de Cutover (11 Pasos Controlados)

1. **Verificación de Git y archivos locales:**
   - Confirmar rama `staging`, `HEAD = 779ab4bf69a2bf068be29486b6e01e31f179599c` y `0` commits adelantados/atrasados respecto a `origin/staging`.
   - Confirmar exactamente los `12` archivos de Bloque 4B (`20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql`, rollback, `quote-response/route.ts`, `active-sync/route.ts`, `rides/route.ts`, `rides.ts`, `corporate-rides.ts`, `operations/page.tsx`, `CompanyRidesList.tsx`, `test_f03_b2_rpc_authorization_hardening.mjs`, `test_f08_b4b_sql_pg17.mjs`, `test_f08_b4b_bff_contracts.mjs`), preservando todos los cambios locales/untracked históricos.
2. **Verificación de baseline Staging (`READ-ONLY`):**
   - Ejecutar `BEGIN READ ONLY` contra `sfasatzcowqwrtgsbagh` confirmando `91` migraciones en `supabase_migrations.schema_migrations` (última `20261223000002`), `public.ride_quotes = NULL`, `public.driver_quote_reservations = NULL`, y `0` carreras en `pending_confirmation`.
3. **Backup `pg_dump`:**
   - Ejecutar respaldo completo de Staging previo a la migración (ver §3).
4. **Validación de integridad del backup:**
   - Verificar `ExitCode = 0`, tamaño `> 0`, SHA-256 y `pg_restore --list` sobre el `.dump` generado (ver §3).
5. **Preparación de migración SQL:**
   - Verificar SHA-256 de `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql` y confirmar que el script inicia en `BEGIN;` y termina en `COMMIT;`.
6. **Ventana de mantenimiento funcional de cotizaciones:**
   - Avisar al equipo QA/operadores en Staging que durante ~2–5 minutos no deben emitirse cotizaciones manuales en `/operations` (sin apagar el resto de JATapp).
7. **Aplicación SQL en Supabase Staging (`sfasatzcowqwrtgsbagh`):**
   - Ejecutar `20261226000001_f08_b4b_quotation_acceptance_and_reservations.sql` vía `psql` (`ON_ERROR_STOP=1`).
   - Registrar la versión `20261226000001` en `supabase_migrations.schema_migrations` (`92/92`).
   - Verificar `0` permisos `UPDATE` a nivel de tabla para `PUBLIC, anon, authenticated` en `public.rides` y `5` columnas permitidas.
8. **Publicación inmediata de WebApp:**
   - Ejecutar commits selectivos autorizados (únicamente los `12` archivos de Bloque 4B + documentación) y `git push origin staging`.
9. **Confirmación de Vercel Preview `Ready`:**
   - Verificar que el deployment de Vercel para el nuevo `HEAD` en `staging` alcance estado `● Ready` en `https://staging.motojat.santacruzdevs.com` y apunte exclusivamente a `sfasatzcowqwrtgsbagh`.
10. **Pruebas E2E obligatorias:**
    - Ejecutar los `12` escenarios `A..L` (ver §4) con actores sintéticos identificables y limpieza controlada posterior.
11. **Reapertura de operaciones de cotización:**
    - Confirmar logs sin `5XX`, métricas de consumo en orden (§5) y habilitar operación QA continua en Staging.

---

## 2. Control de Incompatibilidad Durante el Intervalo SQL → WebApp

- **No apagar toda JATapp:** Las carreras con tarifario contractual, carreras particulares, liquidaciones y operación `DRIVER` continúan funcionando normalmente durante toda la ventana.
- **Control en el intervalo (~2–5 min):**
  - Al aplicar `20261226000001`, `confirm_ride_fare_atomic` queda deshabilitada (`42501: Permiso denegado: la confirmación directa sin aceptación del cliente está deshabilitada`), impidiendo cualquier confirmación económica accidental mientras el Kanban anterior siga en Preview.
  - En cuanto Vercel Preview termina el build del push en `staging`, `/operations` y `/company/rides` recuperan automáticamente la operación completa con `quoteRideFare` + `POST /api/company/rides/[id]/quote-response`.

---

## 3. Backup y Rollback

### Comandos Exactos de Backup e Integridad (PostgreSQL 17)
```powershell
# 1. Backup completo en apps/jat-app/scratch/backups/ (ignorado por Git, nunca commitear)
New-Item -ItemType Directory -Force -Path "apps/jat-app/scratch/backups" | Out-Null
$dumpPath = "apps/jat-app/scratch/backups/staging_pre_f08_b4b_20261226.dump"
& "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" --format=custom --no-owner --no-privileges --file="$dumpPath" "$STAGING_DATABASE_URL"

# 2. Validación de integridad
Get-FileHash "$dumpPath" -Algorithm SHA256
& "C:\Program Files\PostgreSQL\17\bin\pg_restore.exe" --list "$dumpPath" | Measure-Object -Line
```
- **Protección del archivo:** Permanecer en `apps/jat-app/scratch/backups/` (excluido de Git); nunca imprimir `STAGING_DATABASE_URL` ni credenciales.

### Condiciones y Procedimiento de Rollback
- **Condición A (Fallo durante migración SQL):** La migración corre en `BEGIN; ... COMMIT;`; PostgreSQL revierte automáticamente sin estado parcial.
- **Condición B (Fallo crítico post-migración antes de usar WebApp nueva, o build Preview irrecuperable):**
  1. Si ya se generaron datos QA en `ride_quotes` o `driver_quote_reservations`, respaldar/exportar dichas filas o limpiar registros sintéticos, y normalizar cualquier carrera `quoted`/`rejected`/`expired` a `pending_confirmation` (`active_quote_id = NULL`).
  2. Ejecutar `20261226000001_f08_b4b_quotation_acceptance_and_reservations_rollback.sql` + restaurar el `pg_dump` previo (para recuperar las definiciones `20261215000002`/`20261215000003` de las RPCs modificadas).
  3. Revertir el commit de WebApp en `staging` si ya se había hecho push.

---

## 4. Plan E2E Obligatorio Post-Cutover (12 Escenarios `A..L`)

| ID | Escenario | Resultado Esperado |
|---|---|---|
| **A** | Carrera contractual normal | Crea con `fare_status = 'confirmed'`, `active_quote_id = NULL`, sin filas en `ride_quotes`; asignable de inmediato |
| **B** | Corporativa fuera de tarifario sin favorito | Crea en `pending_confirmation`; Central cotiza (`quoted`); cliente acepta (`confirmed`); Central asigna manualmente |
| **C** | Fuera de tarifario con favorito disponible | Crea reserva `ACTIVE` (`10 min`) en `driver_quote_reservations` |
| **D** | Aceptación con reserva vigente | `fare_status = 'confirmed'`, `rides.status = 'assigned'`, reserva `CONSUMED`, aparece en columna Asignadas |
| **E** | Aceptación con reserva expirada (`> 10m`) | `fare_status = 'confirmed'`, `rides.status = 'pending'`, reserva `EXPIRED`, pendiente de asignación manual Central |
| **F** | Rechazo de cotización | `fare_status = 'rejected'`, `rides.status = 'cancelled'`, reserva `RELEASED` |
| **G** | Cotización expirada (`> 10m`) | `ACCEPT` responde `410 QUOTE_EXPIRED`; `fare_status = 'expired'`, reserva `EXPIRED`, habilitada recotización |
| **H** | Conductor pierde disponibilidad (`offline`) | `ACCEPT` conserva `fare_status = 'confirmed'`, `rides.status = 'pending'`, reserva `UNAVAILABLE_AT_ACCEPT` |
| **I** | Intento de doble aceptación | Primera responde `200`; segunda responde `409 QUOTE_ALREADY_RESPONDED` |
| **J** | Aislamiento entre empresas (`D-039`) | Empresa B recibe `404` / `403` al intentar consultar o responder cotización de Empresa A |
| **K** | Restricciones `PRIMARY_ADMIN` / `REQUESTER` | `REQUESTER` responde solo sus carreras (`customer_id`); `PRIMARY_ADMIN` toda su empresa; `DRIVER` recibe `403` |
| **L** | Kanban: asignación, En Camino y finalización | **Asignar** y **En Camino** bloqueados si `fare_status !== 'confirmed'`; ciclo completo `assigned -> ontheway -> completed` `PASS` |

---

## 5. Monitoreo Durante y Post-Cutover

- **Vercel Preview:** Tasa `4XX`/`5XX`, latencia `p50`/`p95` en `/api/company/rides/[id]/quote-response` y `/api/company/rides/active-sync`, y consumo de *Fluid Active CPU* cuando Vercel reporte medición real de la ruta (sin asumir valores previos).
- **Supabase Staging:** Errores PostgreSQL (`42501`, `23514`, `23505`), conteo de operaciones por petición en `active-sync` (objetivo `<= 4`), y estado de filas `ride_quotes` (`PENDING_RESPONSE`/`EXPIRED`) y `driver_quote_reservations` (`ACTIVE`/`EXPIRED`).

---

**Dictamen Final:** **`READY FOR STAGING CUTOVER`** *(No se ha ejecutado backup, migración ni push. Esperar autorización expresa).*
