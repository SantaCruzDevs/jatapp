# PROPUESTA TÉCNICA (`BLOCK 3.9` / `3.9.1`) — Distributed Login Rate Limiting (`M-01`)

> **Estado:** **PROPUESTA PENDIENTE DE APROBACIÓN HUMANA**  
> **Fecha:** `2026-12-06` *(revisión crítica `3.9.1`)*  
> **Contexto base:** Rama `staging`, `HEAD` `d5ae4aa8ac818a1f8eddeb2f9b313122335974d5` + trabajo local `BLOCK 3 / 3.6 / 3.7 / 3.8`.  
> **Restricción:** Documento exclusivamente de diseño; **no** modifica código funcional, migraciones, dependencias ni decisiones aprobadas.

---

## 1. Estado actual de `M-01`

El hallazgo **`M-01`** (identificado en `BLOCK3_SECURITY_AUDIT`) permanece **abierto**: `POST /api/auth/login` utiliza `InMemoryLoginRateLimiter` (`isDistributed: false`), cuyo `Map` en memoria vive únicamente dentro de cada instancia Node/serverless de Vercel y se reinicia en *cold starts*.

---

## 2. Análisis del código existente

Inspección de `apps/jat-app/lib/security/login-rate-limiter.ts` y `apps/jat-app/app/api/auth/login/route.ts`:

- **Cálculo del límite:** Ventana fija (`LOGIN_RATE_LIMIT_WINDOW_MS`, default `60_000` ms) con dos cubetas independientes: `ip` (`maxPerIp = 20`) e `id` (`maxPerIdentifier = 8`).
- **Identificadores y privacidad:** Usa `hashRateLimitKey('ip' | 'id', rawValue)` con **SHA-256 truncado a 32 hex**. Nunca almacena ni registra NIT, correo o contraseñas en claro.
- **Obtención de IP (`login/route.ts` L16–19):** Toma `x-forwarded-for.split(',')[0]` o `x-real-ip` o `'local'`. *Brecha detectada:* en Vercel, `x-forwarded-for` puede ser manipulado en su extremo izquierdo; debe priorizarse `x-real-ip` / `x-vercel-forwarded-for`.
- **Rotación de IP y riesgo de DoS dirigido:** Hoy `id` se consume antes de autenticar sin distinguir intentos exitosos de fallidos y sin cubeta `ip+id`, exponiendo a un usuario legítimo a ser bloqueado por terceros que conozcan su NIT o correo.
- **Fallo de almacenamiento (`login/route.ts` L43–60):** El `try/catch` actual registra aviso sin PII y continúa (**fail-open**).

---

## 3. Comparativa técnica de las tres alternativas (Volumen y Carga Real)

**Volumen estimado de JATapp:** Plataforma logística B2B/operativa (administradores, operadores, motoqueros y clientes corporativos en Santa Cruz) con tráfico normal bajo-moderado (decenas a pocos cientos de autenticaciones diarias, con picos concentrados en inicio de jornada/cambios de turno).

| Criterio | A. Redis / Upstash Redis | B. PostgreSQL RPC + tabla persistente (`LOGGED`) | C. Híbrida (L1 In-Memory + L2 PostgreSQL `LOGGED` RPC) |
|---|---|---|---|
| **Atomicidad y concurrencia** | Muy alta (Lua / `INCR`+`EXPIRE`). | Alta (`INSERT ... ON CONFLICT DO UPDATE`, lock por fila `bucket_key`). | Alta (L2 atómica en PG; L1 frena ráfagas locales). |
| **Escalabilidad en Vercel** | Excelente (HTTP/REST sin pool TCP). | Buena en carga normal; vulnerable a saturación WAL/conexiones bajo DDoS. | **Adecuada para volumen actual**; L1 amortigua ráfagas por instancia. |
| **Latencia** | ~5–15 ms (edge REST). | ~15–40 ms (PostgREST/RPC + WAL). | ~0 ms en rechazo L1; ~15–40 ms en L2. |
| **Costos operativos** | Nuevo proveedor SaaS + posible costo mensual. | **$0 incremental** en infraestructura (usa Supabase existente), pero consume I/O y WAL de PG. | **$0 incremental** hoy; reduce escrituras WAL en ráfagas repetitivas vía L1. |
| **Disponibilidad** | Depende de Upstash + red externa. | Depende de Supabase (ya indispensable para autenticar). | Igual que B, con degradación controlada acotada. |
| **Seguridad y PII** | Nuevos secretos (`UPSTASH_*`). | Reutiliza `service_role` + `ENV-GUARD` y RLS estricto. | Reutiliza `service_role` + `ENV-GUARD` y hashes SHA-256. |
| **Retención y limpieza** | TTL nativo automático. | Requiere purga acotada (`LIMIT 100`) / cron para evitar *bloat* y presión en autovacuum. | Purga acotada en L2 + poda LRU/TTL en L1. |
| **Dependencia externa** | **Alta** (nuevo proveedor). | **Ninguna nueva.** | **Ninguna nueva** (contrato `LoginRateLimiter` permite migrar a Redis luego). |

> **Nota de objetividad:** PostgreSQL **no** es siempre superior por tener costo incremental cero. Si JATapp experimentara ataques distribuidos sostenidos (>100 req/s en múltiples lambdas) o alto crecimiento de tráfico, la escritura WAL en PostgreSQL competiría con operaciones transaccionales de `rides` y `settlements`; en ese escenario **Upstash Redis (Alt. A)** sería técnicamente superior.

---

## 4. Arquitectura recomendada y justificación

Se recomienda la **Alternativa C (Híbrida: L1 `InMemoryLoginRateLimiter` + L2 PostgreSQL RPC sobre tabla normal persistente `LOGGED`)** para la fase actual, dejando explícito el umbral de migración futura a Redis:

1. **Tabla PostgreSQL normal (`LOGGED`) en lugar de `UNLOGGED`:**
   - Se descarta `UNLOGGED` porque en PostgreSQL administrado/Supabase las tablas `UNLOGGED` se truncan tras un crash o failover de alta disponibilidad, no se replican a réplicas de lectura y pueden interferir con procedimientos de recuperación/PITR.
   - Una tabla normal (`LOGGED`) garantiza consistencia tras failover, a costa de un volumen WAL mínimo dada la baja frecuencia normal de logins en JATapp.
2. **Desacoplamiento:** Mantener la interfaz `LoginRateLimiter` (`lib/security/login-rate-limiter.ts`) permite reemplazar L2 por Upstash Redis sin modificar `POST /api/auth/login` si el volumen o los ataques distribuidos lo justifican.
3. **Endurecimiento de IP:** Priorizar `x-real-ip` / `x-vercel-forwarded-for` sobre `x-forwarded-for` para evitar spoofing del encabezado izquierdo.

---

## 5. Modelo de datos y RPCs necesarias (Requiere migración autorizada)

### Tabla normal persistente: `public.auth_login_rate_limits`
```sql
-- Propuesta conceptual (sin crear migración aún)
CREATE TABLE IF NOT EXISTS public.auth_login_rate_limits (
  bucket_key        TEXT PRIMARY KEY,
  scope             TEXT NOT NULL CHECK (scope IN ('ip', 'ip_id', 'id')),
  attempts          INT  NOT NULL DEFAULT 0,
  failures          INT  NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  blocked_until     TIMESTAMPTZ NULL,
  expires_at        TIMESTAMPTZ NOT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
```
- **Índices:**
  - `PRIMARY KEY (bucket_key)` (B-tree para lookup y `ON CONFLICT` O(log N)).
  - `CREATE INDEX idx_auth_login_rate_limits_expires_at ON public.auth_login_rate_limits (expires_at);` para limpieza rápida por lotes sin table scan.
- **Restricciones de acceso:** `ENABLE ROW LEVEL SECURITY` + `REVOKE ALL ON TABLE public.auth_login_rate_limits FROM PUBLIC, anon, authenticated;` + `GRANT SELECT, INSERT, UPDATE, DELETE TO service_role;`.
- **Contención y limpieza:** La contención es estrictamente por `bucket_key` individual (sin locks de tabla). Cada invocación de `check_login_rate_limit_atomic` puede purgar oportunistamente un lote acotado (`DELETE FROM public.auth_login_rate_limits WHERE bucket_key IN (SELECT bucket_key FROM public.auth_login_rate_limits WHERE expires_at < clock_timestamp() LIMIT 100)`), evitando bloqueos largos y *table bloat*.

### RPCs transaccionales (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, ejecutables solo por `service_role`):
1. `check_login_rate_limit_atomic(p_ip_hash, p_ip_id_hash, p_id_hash, p_window_ms, p_max_ip, p_max_ip_id, p_max_id_failures)`: evalúa `blocked_until > clock_timestamp()` e incrementa contadores pre-auth de `ip` e `ip_id` atómicamente vía `INSERT ... ON CONFLICT (bucket_key) DO UPDATE`.
2. `record_login_failure_atomic(p_ip_id_hash, p_id_hash, p_ip_id_window_ms, p_id_window_ms)`: incrementa `failures` solo cuando la autenticación falla y calcula `blocked_until` progresivo acotado.
3. `clear_login_failure_atomic(p_ip_id_hash)`: limpia `failures` y `blocked_until` de `ip_id` tras login exitoso.

---

## 6. Modelo de protección contra abuso y DoS dirigido

Para evitar que un atacante bloquee deliberadamente a una empresa o `PRIMARY_ADMIN` legítimo conociendo su NIT o correo:

1. **Separación estricta de cubetas y límites máximos (sin bloqueos permanentes):**
   - **Por IP (`ip_hash`) — Pre-auth:** Máximo `30` intentos / `60 s` (tolera oficinas tras NAT). Bloqueo temporal: fin de ventana (`<= 60 s`).
   - **Por combinación IP + Identificador (`ip_id_hash`) — Fallos:** Umbral `8` fallos en `15 min` → **backoff progresivo exclusivo para esa IP + identificador**:
     - `8–11` fallos: `60 s`
     - `12–15` fallos: `300 s` (`5 min`)
     - `>= 16` fallos: **`900 s` (`15 min`, tope máximo; nunca permanente)**.
     - *Efecto anti-DoS:* Si el atacante ataca desde IP `X`, solo IP `X` queda bloqueada para ese NIT; el administrador legítimo desde IP `Y` accede normalmente.
   - **Por Identificador (`id_hash`) — Protección ante rotación de IPs:** Umbral alto (`20` fallos en `15 min` distribuidos entre IPs) → **backoff suave y acotado** (`60 s`, tope máximo `300 s`, nunca permanente) + emisión de alerta sanitizada de seguridad (`[AUTH_DISTRIBUTED_BRUTEFORCE_SUSPECTED]`, 0 PII), sin bloquear indefinidamente la cuenta.
2. **Recuperación:** Expiración automática al vencer `blocked_until` o `expires_at`, y reseteo inmediato de `ip_id_hash` tras autenticación exitosa.
3. **Respuestas públicas uniformes (`M-03`):**
   - Límite excedido (`ip`, `ip_id` o `id`) → **HTTP `429`** + `Retry-After` + mensaje genérico idéntico (`"Demasiados intentos fallidos. Por favor espere unos momentos antes de reintentar."`), sin revelar si el NIT/correo existe.
   - Falla de credenciales → **HTTP `401`** genérico uniforme.

---

## 7. Política ante fallos de L2 (Degradación Controlada con Cortocircuito)

**Análisis crítico del fallback L1:**
- Si PostgreSQL cae totalmente, `resolveLoginAliasServerSide()` y `profiles` tampoco pueden responder (el login no puede completarse). El caso relevante de fallo de L2 es un **timeout o error aislado en las RPCs de rate limiting** mientras GoTrue/queries básicas siguen operando.
- **Riesgo de usar L1 ilimitadamente:** En Vercel serverless, un atacante que distribuya solicitudes entre múltiples instancias evadiría los límites globales si L1 operara indefinidamente sin L2.

**Comparativa y Política Recomendada:**
- **Fail-open puro:** Inaceptable (deja el login sin protección).
- **Fail-closed puro (`503` al primer error):** Riesgoso (una micro-falla de RPC bloquearía a todos los usuarios).
- **Degradación Controlada con Cortocircuito (Recomendada):**
  1. **Ventana de gracia breve (ej. `<= 60 s` desde el primer fallo de L2 o `< 5` fallos consecutivos de L2):** Degrada a **L1 estricto** (ej. `5` intentos / `60 s` por `ip` y `3` por `ip_id`), registrando `[RATE_LIMIT_L2_DEGRADED]`.
  2. **Apertura de cortocircuito ante falla sostenida de L2 (`> 60 s` o `>= 5` fallos consecutivos en la ventana):** En lugar de permitir evasión distribuida indefinida en Vercel, responde **HTTP `503`** (`"Servicio de autenticación temporalmente no disponible. Intente en unos minutos."`) y registra alerta crítica `[RATE_LIMIT_L2_CIRCUIT_OPEN]`, cerrando automáticamente el circuito cuando L2 vuelva a responder.

---

## 8. Costos, riesgos y umbral de evolución

- **Costos:** `$0` en servicios externos; consumo marginal de WAL/CPU en Supabase PostgreSQL bajo volumen normal de JATapp.
- **Riesgos residuales:**
  1. Presión sobre conexiones/WAL de PostgreSQL ante un ataque DDoS masivo desde miles de IPs únicas (L1 no frena IPs distintas entre lambdas). *Mitigación:* WAF/Edge rate limit de Vercel + umbral explícito para migrar L2 a Upstash Redis (Alt. A) si ocurren ataques distribuidos frecuentes.
  2. Falsos positivos en oficinas grandes tras un único NAT corporativo (`> 30` logins/min simultáneos). *Mitigación:* límites configurables vía variables de entorno sin redeploy de código.

---

## 9. Plan de implementación por etapas (Pendiente de autorización)

1. **Etapa 1 — Migración SQL + Rollback en PG16 local:** Tabla normal `public.auth_login_rate_limits`, índice `expires_at`, RLS restrictivo y las 3 RPCs atómicas + pruebas de concurrencia y rollback en PG16.
2. **Etapa 2 — Adaptador Híbrido L1+L2 + Cortocircuito + IP hardening:** Implementar `HybridPostgresLoginRateLimiter` tras `LoginRateLimiter`, priorizar `x-real-ip` / `x-vercel-forwarded-for`, y conectar `record_login_failure_atomic` / `clear_login_failure_atomic` en `POST /api/auth/login`.
3. **Etapa 3 — Integración real local:** Pruebas con Next.js + GoTrue + PG16 verificando concurrencia entre múltiples instancias simuladas, rotación de IPs, no-lockout de IP limpia ante ataque a IP maliciosa, degradación L2→L1 y apertura de cortocircuito `503`.
4. **Etapa 4 — Despliegue controlado:** Aplicación autorizada en Staging antes de Producción.

---

## 10. Matriz de pruebas de aceptación

| Escenario | Resultado Esperado | Tipo de Prueba |
|---|---|---|
| Múltiples instancias comparten límites L2 | Contador único consistente en PG16 | Integración real local |
| Ataque a NIT desde IP `X` (8+ fallos) | IP `X` recibe `429`; IP `Y` legítima inicia sesión `200` | Integración real local |
| Rotación de IPs sobre 1 NIT (20+ fallos) | Backoff suave `429` (`<= 300 s`), nunca permanente | Integración real local |
| Login exitoso tras fallos previos en `ip_id` | Resetea `failures` y `blocked_until` de `ip_id` | Integración real local |
| Fallo transitorio aislado de L2 | Degrada a L1 estricto (`<= 60 s`) sin PII en logs | Unitaria + Integración |
| Fallo sostenido de L2 (`>= 5` errores / `> 60 s`) | Cortocircuito abre y devuelve `503` (sin evasión) | Unitaria + Integración |
| Crash/reinicio simulado de tabla normal | Persistencia intacta (`LOGGED`, no truncada) | Integración real PG16 |
| Inspección de `auth_login_rate_limits` | 0 NITs, 0 correos, 0 contraseñas en claro | Integración real PG16 |

---

## 11. Decisión recomendada pendiente de aprobación humana

- **Propuesta (`PENDIENTE DE APROBACIÓN HUMANA`):**
  > Aprobar la **Alternativa C revisada (L1 In-Memory + L2 PostgreSQL RPC sobre tabla normal persistente `LOGGED` `public.auth_login_rate_limits`)** con cubetas separadas (`ip`, `ip+id`, y umbral alto en `id` con tope temporal), degradación controlada L2→L1 con cortocircuito `503` ante caída sostenida, y migración futura a Redis/Upstash únicamente si el volumen o los ataques distribuidos superan la capacidad de PostgreSQL.
