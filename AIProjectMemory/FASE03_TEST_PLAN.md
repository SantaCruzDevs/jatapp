# FASE03_TEST_PLAN.md
## Plan Maestro de Pruebas y Criterios de Aceptación — Remediación Piloto Android (`BLOQUES 1–5`)

- **Fecha:** `2026-12-15`
- **Plan asociado:** `AIProjectMemory/FASE03_IMPLEMENTATION_PLAN.md`
- **Entornos autorizados:** Local (Node/PG17/Flutter) → Supabase Staging (`sfasatzcowqwrtgsbagh`) → Vercel Preview (`staging`) → Android Emulator API 37.
- **Excluidos:** Supabase Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo`.

---

## Matriz de Validación por Bloque

### BLOQUE 1 — Autenticación Móvil (`D-055` / `H-A03` / `H-A01`)
| Nivel | Caso de Prueba | Resultado Esperado |
| :--- | :--- | :--- |
| **Unitaria (Node)** | `POST /api/auth/force-password-change` con `Authorization: Bearer <jwt>` válido vs cookie Web vs sin token vs `iat < token_valid_after` | `Bearer` y cookie aceptados; sin token `401`; JWT revocado `401`; `must_change_password = false` rechazado `400`. |
| **Unitaria (Flutter)** | `AuthController` en refresh (`tokenRefreshed`), cuenta desactivada (`AccountInactiveException`) y `must_change_password = true` | Actualiza `SecureSessionStorage`; limpia tokens y expulsa ante inactivo/revocado; bloquea `/home` si `must_change_password = true`. |
| **Integración (Preview + Emulator)** | Login `DRIVER` con `must_change_password = true` → cambio de contraseña desde Android → acceso a `/home` | `200` en `/api/auth/force-password-change`, transición a `/home`, Web login/change sin regresiones. |
| **Integración (Emulator + Staging)** | Expiración/renovación real de `access_token` y desactivación administrativa (`is_active = false` + `token_valid_after`) | Renovación transparente en token válido; expulsión inmediata y limpieza de `SecureSessionStorage` si fue desactivado. |

---

### BLOQUE 2 — Backend FCM (`BLOQUE E` → Staging + Preview)
| Nivel | Caso de Prueba | Resultado Esperado |
| :--- | :--- | :--- |
| **PG17 (`DB` + `DB_RB`)** | Ya ejecutado (`test_f03_e_fcm_transactional_outbox.mjs`) | `F03_BLOQUE_E_PG17_ALL_PASS` (`lease 120s`, `lock_token`, `SKIP LOCKED`, `android` piloto, rollback `0` residuos). |
| **Unitaria (Node)** | Ya ejecutado (`test_f03_e_api_and_dispatcher_unit.mjs`) + `tsc`/`eslint`/`next build` | `PASS` (`38/38` rutas). |
| **Staging SQL (`ROLLBACK`)** | Verificación catálogo `83/83`, ACL (`claim`/`mark` solo `service_role`), trigger `trg_enqueue_ride_fcm_outbox` | `0` errores, `PUBLIC`/`anon`/`authenticated` bloqueados en `notification_outbox`, `rollback` verificado. |
| **Preview HTTP Real** | `POST /api/mobile/device-tokens` (`DRIVER` Bearer, `ios`, `anon`), `POST /api/notifications/flush` (`OPERATOR` vs `DRIVER`), `POST /api/cron/notifications-dispatch` (`CRON_SECRET`) | `200` en `DRIVER` android, `400` en `ios`, `401` en `anon`/cron inválido, `403` en `DRIVER` flush, `200` en `OPERATOR` flush + `CRON_SECRET`. |

---

### BLOQUE 3 — FCM Nativo Flutter (`apps/jat-driver`)
| Nivel | Caso de Prueba | Resultado Esperado |
| :--- | :--- | :--- |
| **Unitaria (Flutter)** | `PushNotificationCoordinator` + `PersistentEventDeduplicator` + `BffDeviceTokenRegistrar` (mock HTTP) | Registra `platform: 'android'` tras login; ignora `event_key` duplicado (`at-least-once`); llama `DELETE` en logout. |
| **Integración (Emulator + Preview/Staging)** | Asignación desde Central con app en foreground, background y terminada | Notificación recibida en los 3 estados; `onTokenRefresh` actualiza BD; `signOut` desactiva token en `user_device_tokens`. |
| **Resiliencia** | Reenvío simulado con mismo `event_key` | Usuario recibe 1 sola alerta local; app consulta `public.rides` como fuente de verdad (`D-056`). |

---

### BLOQUE 4 — Supabase Realtime (`apps/jat-driver`)
| Nivel | Caso de Prueba | Resultado Esperado |
| :--- | :--- | :--- |
| **Unitaria (Flutter)** | `DriverRidesController` ante eventos `INSERT`/`UPDATE`, reasignación y evento `SUBSCRIBED` | Actualiza lista desde `fetchMyActiveRides()`; dispara resync en reconexión y señal FCM. |
| **Integración (Emulator + Staging)** | Asignación Central → `Driver A`; reasignación `Driver A -> Driver B`; intento de lectura de carrera de `Driver B` desde `Driver A` | `Driver A` recibe asignación en `< 2s`; tras reasignación + resync `Driver A` ve `0` carreras de `Driver B`; RLS aísla `Driver A` vs `Driver B`. |
| **Resiliencia** | Desconexión de red en emulador durante 15s, asignación mientras está offline, reconexión | Al reconectar (`SUBSCRIBED` / foreground), resync carga la carrera asignada sin pérdida de estado. |

---

### BLOQUE 5 — Operaciones del Conductor (`BLOQUE F` + Flujo Operativo)
| Nivel | Caso de Prueba | Resultado Esperado |
| :--- | :--- | :--- |
| **PG17 (`DB` + `DB_RB`)** | `check_ride_ticket_eligible` (`DRIVER` propio, `DRIVER` ajeno, `anon`, `service_role`, inactivo) y `get_driver_cash_summary` vs `create_driver_settlement_atomic` | `42501` en ajeno/`anon`/`service_role`/inactivo; `BOOLEAN` exacto según contrato; centavos 80/20 idénticos 1:1; rollback `DROP FUNCTION` limpio. |
| **Staging SQL (`ROLLBACK`)** | Verificación catálogo `84/84` y pruebas transaccionales de ambas RPCs con `Moto 1` | `PASS` sin residuos persistentes. |
| **Integración (Emulator + Staging)** | `available`/`offline`, `assigned -> ontheway -> completed` (Efectivo/QR/Ticket), `request_ride_surcharge_atomic`, lectura `ride_timeline` (`D-060`), pantalla de balance 80/20 | Todas las transiciones ejecutan vía RPC; `DRIVER` nunca escribe directo en `ride_timeline` ni calcula 80/20 en Dart; sin UI de ofertas/aceptación/rechazo (`D-056`). |

---

## Criterios Globales de Aprobación de FASE 03 (Piloto Ready)
1. `0` errores en `tsc --noEmit`, `eslint`, `next build`, `flutter analyze`, `flutter test` y `flutter build apk --debug`.
2. `100%` de suites PG17 (`DB` + `DB_RB`) y pruebas Staging `ROLLBACK` en `PASS`.
3. `0` fugas RLS entre conductores (`Driver A` vs `Driver B`) y `0` escrituras directas en `ride_timeline` o `user_device_tokens`.
4. Producción (`kttrzfwgccsukwkgogox`) y `apps/jat-demo` intactos al cierre de cada bloque.
