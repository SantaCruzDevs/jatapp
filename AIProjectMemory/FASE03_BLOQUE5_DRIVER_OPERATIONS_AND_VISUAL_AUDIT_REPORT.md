# FASE 03 — BLOQUE 5
## Auditoría Integral: Driver Operations + Visual Design System (`READ-ONLY`)

- **Fecha:** `2026-12-18`
- **Modalidad:** Exclusivamente lectura y análisis (`0` cambios de código, SQL, Staging, Producción, Firebase o Vercel).
- **Baseline verificado:** Supabase Staging (`sfasatzcowqwrtgsbagh`, `85/85` migraciones incluyendo `BLOQUE F` `STAGING PASS`) · `apps/jat-driver` (BLOQUES 1–4 `CLOSED PASS`).
- **Dictamen Final:** **`READY FOR IMPLEMENTATION`** *(con el orden incremental definido en §6; sujeto a revisión del usuario antes de iniciar la edición de `apps/jat-driver`).*

---

## 1. BLOQUE A — Arquitectura Actual y Operaciones DRIVER Reutilizables

### 1.1 Arquitectura Actual de `apps/jat-driver`
- **Auth (`D-055`):** `AuthController`, `SupabaseAuthGateway`, `HttpBffAuthService` (`/api/auth/force-password-change`), `SecureSessionStorage`.
- **FCM (BLOQUE 3 `CLOSED PASS`):** `NotificationController`, `FirebasePushGateway`, `BffDeviceTokenRegistrar`, `PersistentEventDeduplicator`.
- **Realtime & Resync (BLOQUE 4 `CLOSED PASS`):** `DriverRidesController`, `SupabaseRideRealtimeService` (`public.rides`), `SupabaseRideDetailRepository` (`fetchActiveRides`, `fetchAssignedRideById`), `WidgetsBindingObserver`.

### 1.2 Operaciones y Contratos RPC Verificados en Staging (`85/85`)
1. **Disponibilidad (`set_driver_availability_atomic(p_status TEXT)`):** Permite `'available'` ↔ `'offline'`; rechaza `'baja'` y rechaza `'offline'` si existen carreras `'assigned'`/`'ontheway'`.
2. **Inicio de carrera (`update_ride_status_atomic(p_ride_id, 'ontheway', null, null)`):** Transición `assigned` → `ontheway`, valida máximo 1 carrera `ontheway` simultánea y registra `'En Camino / En Curso'` en `ride_timeline`.
3. **Recargos (`request_ride_surcharge_atomic(p_ride_id, p_amount, p_reason)`):**
   - Mantiene la experiencia de WebApp (`driver/page.tsx:725-764`): formulario **"SOLICITAR AJUSTE DE TARIFA (Espera / Ruta / Peso)"** con monto en Bs. (`> 0 && <= 5000`) y motivo obligatorio (conservando las 3 categorías: **Espera, Ruta, Peso**).
   - Fija `surcharge_status = 'pending'` sin alterar `total_fare`, bloquea la finalización hasta resolución de Central (`approveSurcharge`/`rejectSurcharge` en `/operations`) y refleja el resultado vía Realtime + FCM `SURCHARGE_RESOLVED`.
4. **Finalización (`update_ride_status_atomic(p_ride_id, 'completed', p_payment_method, null)`):**
   - Transición `ontheway` → `completed` con selección obligatoria de pago (`Efectivo`, `QR`, o `Ticket`).
   - Elegibilidad de `Ticket` validada exclusivamente en servidor mediante **`public.check_ride_ticket_eligible(p_ride_id)`** (`BLOQUE F`, ya en Staging `85/85`).
5. **Timeline (`SELECT` `public.ride_timeline`):** Solo lectura (`ride_timeline_select_policy`, `D-060`) filtrado por `ride_id`, ordenado cronológicamente con join opcional a `profiles(full_name, role)`.
6. **Balance 80/20 (`public.get_driver_cash_summary(p_period, p_only_pending)` + `driver_settlements*`):**
   - RPC ya en Staging `85/85` (corregida con `getJatOperationalWeek()` Lunes→Sábado sin domingo y redondeo por carrera `SUM(ROUND(total_fare * 0.80, 2))`).
   - Contrato JSONB devuelto: `{ period, only_pending, total_rides, gross_amount, driver_share_80, central_share_20, cash_amount, qr_amount, ticket_amount, ticket_pending_amount, ticket_settled_amount, net_balance, result_type, result_amount }`.
   - Cero cálculos financieros en Dart.

---

## 2. BLOQUE B — Sistema Visual Real de JATapp WebApp

Fuentes inspeccionadas: `apps/jat-app/tailwind.config.ts`, `app/globals.css`, `app/layout.tsx`, `components/layout/Topbar.tsx`, `app/(dashboard)/driver/page.tsx`, `app/(dashboard)/driver/balance/page.tsx`.

### 2.1 Paleta de Colores (`tailwind.config.ts` & `globals.css`)
| Token | Valor Hex | Uso en WebApp |
| :--- | :---: | :--- |
| **Primary (`brand.yellow`)** | `#FDDE12` | CTAs principales (`INICIAR CARRERA`), tarifa autorizada, badge `#movil`, borde carrera actual (`border-4`) |
| **Primary Hover** | `#E5C800` / `#E2C60E` | Estado hover de CTA primario |
| **Primary Foreground** | `#0F172A` | Texto oscuro de alto contraste sobre `#FDDE12` / `#10B981` / `#F59E0B` |
| **Background (`brand.dark`)** | `#0F172A` | Fondo raíz de `body`, contenedores internos de tarjetas y inputs |
| **Surface / Card (`brand.panel`)** | `#1E293B` | Tarjetas principales, Topbar, modales, inputs en formularios |
| **Border (`brand.border`)** | `#334155` | Bordes `1px` de tarjetas, divisores y campos de texto |
| **Foreground / Text** | `#F8FAFC` / `#FFFFFF` | Títulos y valores principales (`text-slate-100` / `text-white`) |
| **Muted / Secondary Text** | `#94A3B8` / `#CBD5E1` | Subtítulos, etiquetas uppercase (`slate-400`, `slate-300`) |
| **Accent / Info (`brand.accent`)** | `#38BDF8` (`sky-400`) | Indicaciones de entrega, código de carrera, badge `ASIGNADA` (`sky-500/20`) |
| **Success** | `#10B981` (`emerald-500`) | Botón `FINALIZAR CARRERA`, origen/recojo (`emerald-400`), recargo aprobado, sistema activo |
| **Warning** | `#F59E0B` (`amber-500`) | Recargo pendiente (`amber-500/10`), solicitud de ajuste, ¿qué lleva? |
| **Destructive / Error** | `#F43F5E` (`rose-500`) | Destino/entrega (`rose-400`), recargo rechazado, errores de sesión/validación |
| **In Progress (`ontheway`)** | `#A855F7` (`purple-500`) | Badge `EN CAMINO` (`bg-purple-500/20`, `text-purple-300`, `border-purple-500/50`) |

### 2.2 Tipografía, Radii y Componentes
- **Tipografía:** `Outfit` (encabezados `h1..h6`, `.font-heading`, pesos `700–900`), `Inter` (cuerpo y formularios, `400–600`), `monospace` (montos `Bs. XX.XX` y códigos).
- **Radii:** `16px` (`rounded-2xl`) en tarjetas principales/modales; `12px` (`rounded-xl`) en subcards, inputs, badges y botones.
- **Controles:** Botones de acción principal altos (`py-4` ≈ `52–56px`) con texto `font-black` en mayúsculas y alto contraste; inputs oscuros `#1E293B` con borde `#334155` y foco `#FDDE12`.

---

## 3. BLOQUE C — Sistema Visual Actual de Flutter y Diferencias

- **Actual (`apps/jat-driver/lib/core/theme/app_theme.dart`):** `ThemeData(useMaterial3: true, colorScheme: ColorScheme.fromSeed(seedColor: Color(0xFF0F4C81), brightness: Brightness.light))`.
- **Diferencias clave frente a WebApp:**
  1. Tema claro genérico azul vs identidad oficial **Dark-first `#0F172A` + `#1E293B` + `#FDDE12`**.
  2. Sin tokens semánticos centralizados para estados de carrera (`assigned` sky, `ontheway` purple, `completed` emerald, `cancelled` rose), recargos (`pending` amber, `approved` emerald, `rejected` rose) ni disponibilidad (`available` emerald, `offline` slate).
  3. Sin tipografía diferenciada (`Outfit` / `Inter` / `monospace` para montos `Bs.`).
- **Componentes a preservar intactos funcionalmente:** `LoginScreen`, `MustChangePasswordScreen`, `NotificationController` (FCM + deduplicación + deep links), `DriverRidesController` (Realtime + resync + account switching).

---

## 4. BLOQUES D & E — Propuesta de Diseño Móvil y Sistema Visual Compartido

### 4.1 Sistema Visual Compartido (`apps/jat-driver/lib/core/theme/`)
- **`app_colors.dart`:** Constantes exactas de MotoJAT (`brandYellow = #FDDE12`, `bgDark = #0F172A`, `bgPanel = #1E293B`, `border = #334155`, `textPrimary = #F8FAFC`, `textMuted = #94A3B8`, `sky = #38BDF8`, `emerald = #10B981`, `amber = #F59E0B`, `rose = #F43F5E`, `purple = #A855F7`) + helpers de badges por `RideStatus` / `SurchargeStatus` / `DriverStatus`.
- **`app_text_styles.dart`:** Jerarquía legible para uso en movimiento (títulos `18–22sp` bold, monto tarifa `28sp` bold mono `#FDDE12`, etiquetas `11sp` uppercase tracking, botones `14–15sp` `w800`).
- **`app_theme.dart`:** `AppTheme.dark()` (tema principal coherente con WebApp) con `minimumSize: Size.fromHeight(52)` en `FilledButton`, `borderRadius: 12–16`, bordes `#334155` y foco `#FDDE12`.
- **Componentes compartidos (`lib/core/widgets/`):** `StatusBadge`, `FareHighlightBox`, `OperationalBanner`.

### 4.2 Arquitectura de Pantallas Móviles (sin mapas/GPS)
1. **Shell de Navegación Autenticada (`NavigationBar` inferior de 2 destinos):**
   - **Mis Carreras (`/home`):** Header con `#movil`, nombre, toggle rápido de disponibilidad (`Disponible` ↔ `Desconectado` vía `set_driver_availability_atomic`), indicador `En vivo` (BLOQUE 4), tarjeta destacada de **Carrera Actual** (borde `#FDDE12` si `ontheway` o primera asignada) y lista de **Carreras en Espera**.
   - **Mi Balance (`/balance`):** Selector de período (`Hoy`, `Semana`, `Mes`, `Todo` + filtro `Solo pendientes`), tarjeta `net_balance` (`MotoJAT te paga` / `Debes rendir` / `Conciliado`), desglose 80/20 + Efectivo/QR/Ticket desde `get_driver_cash_summary`, e historial de liquidaciones (`driver_settlements` + drilldown `driver_settlement_items`).
2. **Detalle de Carrera (`/rides/:rideId`):**
   - Datos completos (código, solicitante/empresa/teléfono, origen emerald, destino rose, carga, indicaciones, tarifa `#FDDE12`).
   - Banner de recargo (`pending` amber / `approved` emerald / `rejected` rose).
   - Botón **INICIAR CARRERA** (`#FDDE12`) si `assigned`.
   - Formulario **SOLICITAR AJUSTE DE TARIFA (Espera / Ruta / Peso)** (monto Bs. + motivo, categorías visibles como chips/ayuda rápida sin alterar el contrato de `p_reason`) si `ontheway` y `surcharge_status == null`.
   - Botón **FINALIZAR CARRERA** (`#10B981`, bloqueado si `surcharge_status == 'pending'`) que consulta `check_ride_ticket_eligible(rideId)` y abre selector de pago (`Efectivo`, `QR`, y `Ticket` si elegible).
   - Sección **Historial / Trazabilidad (`ride_timeline`)** en solo lectura.

---

## 5. BLOQUE F — Plan de Implementación Incremental (8 Etapas)

| Etapa | Alcance | Archivos / Componentes | RPC / Contratos | Pruebas |
| :---: | :--- | :--- | :--- | :--- |
| **1** | Design System & Theme Dark | `core/theme/app_colors.dart`, `app_text_styles.dart`, `app_theme.dart`, `core/widgets/`, `app.dart`, `login_screen.dart`, `must_change_password_screen.dart` | — | `flutter test` existentes + widget tests tema oscuro |
| **2** | Disponibilidad Driver | `supabase_ride_repository.dart`, `auth_controller.dart` (refresh perfil), `driver_home_screen.dart` | `set_driver_availability_atomic` | Unitarias bloqueo con activas + `42501` |
| **3** | Inicio de carrera | `supabase_ride_repository.dart`, `driver_rides_controller.dart`, `ride_detail_screen.dart` | `update_ride_status_atomic('ontheway')` | Unitarias máx 1 `ontheway` + resync |
| **4** | Recargos (Espera/Ruta/Peso) | `ride_detail_screen.dart`, `driver_rides_controller.dart` | `request_ride_surcharge_atomic` + Realtime + FCM `SURCHARGE_RESOLVED` | Unitarias validación monto/motivo + bloqueo cierre |
| **5** | Finalización + Ticket | `supabase_ride_repository.dart`, `ride_detail_screen.dart` | `check_ride_ticket_eligible` + `update_ride_status_atomic('completed')` | Unitarias `Ticket` habilitado/oculto + pagos |
| **6** | Timeline solo lectura | `supabase_ride_repository.dart`, `ride_detail_screen.dart` | `SELECT ride_timeline` | Widget test cronológico sin botones de edición |
| **7** | Balance 80/20 + Navegación | `features/balance/`, `app/router.dart`, `driver_home_screen.dart` | `get_driver_cash_summary` + `driver_settlements*` | Unitarias 0 cálculos locales + filtros período |
| **8** | E2E Integral Staging | `emulator-5554` + WebApp Central (`/operations`) | Flujo completo 11 pasos (crear → asignar → iniciar → recargo → aprobar/rechazar → finalizar → timeline → balance) | E2E Staging + limpieza verificada |

---

## 6. Riesgos y Dictamen Final

- **Riesgos:** (1) Doble envío en botones de acción → deshabilitar controles mientras `isActionSubmitting` y resincronizar con `syncNow()`; (2) Contraste/legibilidad bajo sol → usar `#FDDE12` sobre `#0F172A` y botones de `52px+`; (3) Regresión en tests de widgets existentes al cambiar a tema oscuro/navegación → mantener llaves/textos contractuales y re-ejecutar toda la suite (`37/37`+).
- **Dictamen Final:** **`READY FOR IMPLEMENTATION`** — Todas las RPCs necesarias (incluyendo `BLOQUE F` en `85/85`) están desplegadas y verificadas en Supabase Staging, el sistema visual de WebApp está completamente extraído y el plan incremental preserva auth, FCM y Realtime.
