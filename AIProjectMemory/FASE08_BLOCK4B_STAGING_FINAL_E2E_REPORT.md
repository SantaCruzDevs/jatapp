# FASE 08 — BLOQUE 4B: REPORTE FINAL E2E EN STAGING

**Fecha:** 2026-12-26  
**Rama / HEAD:** `staging` @ `e732a2ac94f345bace19b8d49f7a88453fb1ae77` (igual a `origin/staging`)  
**Commits publicados en Bloque 4B:** `a089985`, `e7641e5`, `e732a2a`  
**Vercel Preview Deployment:** `dpl_52oSdgt8HLEUmSQTCVhwRjYzN6p7` (`● Ready`, `14s`)  
**URLs:** `https://jatapp-pdolwzoms-daniel-murichis-projects.vercel.app` · `https://staging.motojat.santacruzdevs.com`  
**Supabase Staging (`sfasatzcowqwrtgsbagh`):** `93/93` migraciones aplicadas  
**Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`:** **INTACTOS**  
**Dictamen Final:** **`PASS — READY FOR STAGING OPERATION`** *(Cotizaciones corporativas habilitadas en Staging).*

---

## 1. Resultados E2E en Vivo (`A–L`) — `12/12 PASS`

Ejecutado contra `https://staging.motojat.santacruzdevs.com` (`dpl_52oSdgt8HLEUmSQTCVhwRjYzN6p7`) y Supabase Staging (`sfasatzcowqwrtgsbagh`) con actores sintéticos y JWTs reales (`ts = 1798311366803`):

| ID | Escenario | Resultado | Evidencia Verificada |
|---|---|---|---|
| **A** | Carrera contractual normal | **PASS** | `POST /api/company/rides` `200`, `rides.fare_status = 'confirmed'`, `rides.total_fare = 25.00` persistido en BD |
| **B** | Fuera de tarifario sin favorito + `active-sync` | **PASS** | `pending_confirmation` en BD, `quote_ride_fare_atomic(40.00)` -> `quoted`, `active-sync` `200` + `ETag`/`304`, `ACCEPT` -> `confirmed` |
| **C** | Fuera de tarifario con favorito disponible | **PASS** | Reserva `ACTIVE` (`10 min`) creada en `driver_quote_reservations` (`Móvil #998`) |
| **D** | Aceptación con reserva vigente | **PASS** | `200`, `fare_status = 'confirmed'`, `ride_status = 'assigned'`, `assigned_on_accept = true`, `movil_number = 998` |
| **E** | Aceptación con reserva expirada (`> 10m`) | **PASS** | `200`, `fare_status = 'confirmed'`, `ride_status = 'pending'`, `reservation_outcome = 'EXPIRED'` |
| **F** | Rechazo de cotización + liberación | **PASS** | `200`, `ride_status = 'cancelled'`, `reservation_outcome = 'RELEASED'` |
| **G** | Cotización expirada (`> 10m`) | **PASS** | **`410 QUOTE_EXPIRED`** |
| **H** | Conductor pierde disponibilidad (`offline`) | **PASS** | `200`, `fare_status = 'confirmed'`, `ride_status = 'pending'`, `reservation_outcome = 'UNAVAILABLE_AT_ACCEPT'` |
| **I** | Doble aceptación concurrente | **PASS** | `Promise.all` paralelo -> **`200` + `409 QUOTE_ALREADY_RESPONDED`** |
| **J** | Aislamiento entre empresas (`D-039`) | **PASS** | Empresa B recibe `403` en `quote-response` y `404` en detalle de Empresa A |
| **K** | Permisos `PRIMARY_ADMIN`, `REQUESTER`, `DRIVER` | **PASS** | `REQUESTER` ajeno `403`; `PRIMARY_ADMIN` `200`; `DRIVER` `403` en `quote-response`/`active-sync`; `confirm_ride_fare_atomic` `403` |
| **L** | Kanban: bloqueo + `ontheway` → `completed` | **PASS** | `assign_ride_driver_atomic` bloqueado en `quoted`; `update_ride_status_atomic` `ontheway` → `completed` `PASS` |

---

## 2. Limpieza y Estado Final de Staging

- Todos los registros sintéticos (`7` carreras QA, `2` empresas `QA B4B Corp`, `1` móvil `QA-998`, `6` usuarios `qa_b4b_*@motojat.test`) fueron eliminados selectivamente.
- **Verificación final:** `POST_CLEANUP = 3|0|0|0|0|TRG=O` (`3` carreras preexistentes intactas, `0` `ride_quotes`, `0` `driver_quote_reservations`, `0` empresas/usuarios QA, `trg_protect_ride_quote_integrity` activo).

---

## 3. Riesgos Pendientes

- Ningún riesgo bloqueante en Staging. Queda pendiente únicamente **Etapa 3 (Flutter `apps/jat-driver`)** cuando el responsable del proyecto la autorice, y la futura validación de consumo real de `active-sync` durante uso móvil continuo.
