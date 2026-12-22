# FASE 03 — BLOQUE 5 — ETAPA 4
## Validación Funcional Staging — Recargos (`PASS`)

- **Fecha:** `2026-12-18`
- **Entorno:** Supabase Staging (`sfasatzcowqwrtgsbagh`) + BFF local `:3100` + `emulator-5554` (`bo.motojat.jat_driver`).
- **Conductor QA autorizado:** `moto1@jat.com` (Móvil `#1`, `Lionel Messi`, `driver_id = d696443d-81e6-4063-a6e6-8965aca79e74`).
- **Actor Operador:** `Operador 1` (`34ae4bc8-5526-453f-8102-b4d0986e11a3`, `OPERATOR`).
- **Aislamiento verificado:** `Moto 2` (`busy`) y la carrera real `SJ-2612-000086` (`ontheway`, `surcharge_status = null`, `total_fare = 30`) permanecieron **100% intactos**.
- **Dictamen:** **`PASS`** *(Pruebas A–D y Realtime/resync `app_resumed`/outbox `SURCHARGE_RESOLVED` verificados en vivo; sin flush FCM real sobre mensajes sintéticos, conforme a política de cero envíos innecesarios).*

---

## 1. Carreras Sintéticas Creadas y Limpiadas

| Código | Ride ID | Flujo | Estado Final / Limpieza |
| :--- | :--- | :--- | :--- |
| `QA-E4A-90101` | `65eba8d1-7b23-49fb-a107-82e8b38ffce8` | Solicitud (`Espera`, `Bs. 10.00`) + Aprobación Operador (`Bs. 35.00`) | Eliminada (`rides`, `ride_timeline`, `notification_outbox`) |
| `QA-E4C-90102` | `bde43179-7260-4f23-801b-4d4ad13f21a8` | Solicitud (`Bs. 15.00`) + Rechazo Operador en segundo plano (`Bs. 25.00`) | Eliminada (`rides`, `ride_timeline`, `notification_outbox`) |

---

## 2. Resultados por Prueba (`A–E`)

- **Prueba A — Solicitud (`PASS`):** Desde `emulator-5554` en `QA-E4A-90101` (`ontheway`), se seleccionó `Espera`, `Bs. 10`, `"QA espera 15 min"`, y `SOLICITAR RECARGO` invocó `request_ride_surcharge_atomic`. Staging registró `surcharge_status = 'pending'`, `surcharge_amount = 10`, `surcharge_reason = '[Espera] QA espera 15 min'` y evento `Sobrecargo Solicitado` en `ride_timeline`; Android ocultó el formulario impidiendo duplicados y mostró `SnackBar` de confirmación.
- **Prueba D — Recargo Pendiente (`PASS`):** Con `surcharge_status = 'pending'`, Android mostró `AJUSTE PENDIENTE`, el banner `"No podrás finalizar la carrera hasta su resolución"`, estado `EN CAMINO` y ausencia de `FINALIZAR CARRERA`.
- **Prueba B — Aprobación desde Operador (`PASS`):** `Operador 1` aprobó el sobrecargo (`total_fare = 35`, `surcharge_status = 'approved'`, evento `Sobrecargo Aprobado` en `ride_timeline` y `SURCHARGE_RESOLVED` en `notification_outbox`). Android actualizó automáticamente vía Realtime a `AJUSTE APROBADO` y `Bs. 35.00`.
- **Prueba C — Rechazo desde Operador (`PASS`):** En `QA-E4C-90102`, `Operador 1` rechazó el sobrecargo (`surcharge_status = 'rejected'`, `total_fare = 25`, evento `Sobrecargo Rechazado` en `ride_timeline` y `SURCHARGE_RESOLVED` en `notification_outbox`). Android reflejó `AJUSTE RECHAZADO` y `Bs. 25.00`.
- **Prueba E — Realtime, Segundo Plano y Outbox (`PASS`):** Confirmados eventos `[JAT-RT]` (`realtime:UPDATE`, `ride_started`, `surcharge_requested`, `app_resumed`, `realtime_subscribed`), canal único (`driver-rides:d696443d-81e6-4063-a6e6-8965aca79e74`), transición automática de `Moto 1` (`available` ↔ `OCUPADO`), y generación de `SURCHARGE_RESOLVED` en `notification_outbox`.

---

## 3. Limpieza e Integridad Final de Staging

- **Inventario inicial:** `rides = 2`, `ride_timeline = 7`, `notification_outbox = 1`.
- **Inventario final tras limpieza:** `rides = 2`, `ride_timeline = 7`, `notification_outbox = 1`.
- **`Moto 1`:** `available` · **`Moto 2`:** `busy` · **`SJ-2612-000086`:** `ontheway`, `surcharge_status = null`, `total_fare = 30`.
