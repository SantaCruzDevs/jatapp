# FASE 03 — Investigación de Bloqueos QA2 (`PGRST201` y SSE de Larga Duración)

**Fecha:** 2026-12-21  
**Rama / HEAD:** `staging` / `730145024b192d4bbbfb7b2302a4b662de8b5731`  
**Estado:** `INVESTIGATION COMPLETE — PROPUESTA DE CORRECCIÓN PENDIENTE DE AUTORIZACIÓN`  

---

## 1. Bloqueo 1 — Error `HTTP 300` (`PGRST201`) en Driver Web

### Causa confirmada
En `apps/jat-app/app/(dashboard)/driver/page.tsx:113-139`, `loadDriverData()` consulta carreras activas usando:
```ts
company:companies (
  id,
  business_name
)
```
Sin embargo, `public.rides` posee **dos** llaves extranjeras hacia `public.companies`:
1. `rides_company_id_fkey` (`rides.company_id` → `companies.id`, empresa/sucursal solicitante).
2. `rides_root_company_id_snapshot_fkey` (`rides.root_company_id_snapshot` → `companies.id`, incorporada en Block 4A para aislamiento de matriz corporativa `D-018`/`D-047`).

PostgREST rechaza la ambigüedad con **HTTP `300` (`PGRST201`)**: *"Could not embed because more than one relationship was found for 'rides' and 'companies'"*. En contraste, `apps/jat-app/lib/services/rides.ts:66-69` (`getRides` usado por `/operations`) ya desambigua explícitamente con `company:companies!rides_company_id_fkey`.

### Validación semántica
- Especificar `company:companies!rides_company_id_fkey` es **100% correcto** para todos los escenarios de `DRIVER`:
  - En carreras corporativas (`company_id IS NOT NULL`), resuelve la empresa/sucursal solicitante (`id`, `business_name`), idéntico a `/operations`.
  - En carreras particulares (`company_id IS NULL`), devuelve `company: null` sin error.
  - No altera RLS, aislamiento ni `root_company_id_snapshot`.

---

## 2. Bloqueo 2 — Falta de Propagación en Conexión SSE de Larga Duración (`~18 min`)

### Evidencia observada en QA2 RW
- `DRIVER A` con conexión SSE recién abierta entregó `SJ-2612-000089` en **`523 ms`**.
- `DRIVER B` (`Móvil #2`, `pageId 84`) tenía la conexión SSE `reqid=91` abierta desde `16:26:45 GMT` (**`18 min 38 s`** antes de `reassign_ride_driver_atomic` a `16:45:23 GMT`) y no recibió el evento ni ejecutó refetch.

### Causas confirmadas en el código (`route.ts`, `driver/page.tsx`, `operations/page.tsx`)
1. **`route.ts` no cierra el stream cuando el canal Realtime upstream falla (`CLOSED`, `CHANNEL_ERROR`, `TIMED_OUT`):** Solo envía `{ type: 'status', status }` (`L174-176`) pero deja el `ReadableStream` abierto indefinidamente.
2. **Los clientes (`driver/page.tsx` y `operations/page.tsx`) no reconectan `EventSource` ante `CLOSED`/`CHANNEL_ERROR`/`TIMED_OUT`:** Solo cambian `isRealtimeSubscribed` a `false` manteniendo abierto el mismo `EventSource` degradado.
3. **Ausencia de rotación preventiva (TTL máximo del stream SSE):** En **Vercel Preview** (Hobby), Vercel corta forzadamente toda función a los **`300 s`** (`5 min`), obligando a reconectar. En **Local (`next start`)**, no existe ese corte de `300 s`, permitiendo que una conexión `RealtimeClient` quede abierta `>18 min` y exponga cualquier caída silenciosa del WebSocket upstream sin disparar reconexión ni reconciliación.

### Hipótesis descartadas
- **Error en `handleRealtimePayload` de `driver/page.tsx`:** Descartada; la lógica de `INSERT`/`UPDATE` procesa correctamente `driver_id === activeDriver.id`.
- **Fallo de RLS o de `reassign_ride_driver_atomic`:** Descartada; `reassign_ride_driver_atomic` devolvió `200` y actualizó `driver_id` a `Móvil #2` correctamente.
- **Expiración de `exp` del JWT (`1 h`):** Descartada; habían transcurrido `~18 min`, no `60 min`, y `reqid=91` no emitió `SESSION_REVOKED`.

---

## 3. Corrección Mínima Recomendada y Diff Propuesto (Sin Implementar)

### Archivo 1: `apps/jat-app/app/(dashboard)/driver/page.tsx`
1. Línea 132: cambiar `company:companies (` por `company:companies!rides_company_id_fkey (`.
2. En el listener `es.onmessage` / `es.onerror`: ante `ROTATE`, `CLOSED`, `CHANNEL_ERROR` o `TIMED_OUT` (y `onerror` si la pestaña está visible), cerrar `EventSource` (`closeSse()`), marcar `needsReconcileOnSubscribeRef.current = true` y reabrir con un pequeño delay (`1.000 ms`) mientras `document.visibilityState === 'visible'`.

### Archivo 2: `apps/jat-app/app/api/realtime/rides/route.ts`
1. En `.subscribe((status) => ...)`: si `status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT'`, enviar el frame de estado, ejecutar `cleanup()` y cerrar `controller.close()` para forzar reconexión limpia en el cliente.
2. Añadir rotación preventiva a los **`240 s`** (`4 min`, < `300 s` de Vercel Hobby): en el heartbeat (`25 s`), al alcanzar `240 s` de vida del stream, emitir `{ type: 'status', status: 'ROTATE' }`, ejecutar `cleanup()` y `controller.close()`. Así nunca queda un stream SSE >4 min ni en local ni en Vercel Hobby, y cada rotación dispara exactamente 1 reconciliación al reconectar.

### Archivo 3: `apps/jat-app/app/(dashboard)/operations/page.tsx`
- Aplicar el mismo manejo de `ROTATE` / `CLOSED` / `CHANNEL_ERROR` / `TIMED_OUT` (`closeSse()` + reconexión controlada a `1.000 ms` si la pestaña está `visible`).

---

## 4. Riesgos y Pruebas Necesarias Tras Autorizar Implementación

- **Riesgo:** Si se rota cada `240 s` en una pestaña visible, cada pestaña visible ejecuta 1 reconexión SSE + 1 reconciliación cada `4 min` (equivale a `15` reqs/hora por pestaña activa; `0` si la pestaña está oculta). Es un compromiso seguro mientras Fase 3 migra a Broadcast privado.
- **Pruebas obligatorias tras implementar:**
  1. `npx tsc --noEmit`, `npm run lint`, `npm run build`.
  2. Re-ejecutar **QA2 RW Bloque A, B (`95 s` residual polling `45 s`) y C (`DRIVER A → DRIVER B`)** en `/driver` Web con `Móvil #1` y `Móvil #2`, verificando `HTTP 200` (sin `300 PGRST201`) y recepción en vivo en `Móvil #2`.
  3. Verificar rotación automática del stream SSE a los `~240 s` en pestaña visible (`0` errores consola, `1` reconciliación).
