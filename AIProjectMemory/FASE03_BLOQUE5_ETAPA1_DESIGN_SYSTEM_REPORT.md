# FASE 03 — BLOQUE 5 — ETAPA 1
## JATapp Driver Design System (`ETAPA 1 — LOCAL PASS`)

- **Fecha:** `2026-12-18`
- **Alcance ejecutado:** Exclusivamente capa visual y pruebas de `apps/jat-driver`.
- **Restricciones cumplidas:** `0` cambios en `apps/jat-app`, `apps/jat-demo`, SQL, Supabase Staging/Producción, Firebase, Vercel, controladores/repositorios funcionales y `0` commits/push.
- **Dictamen:** **`ETAPA 1 — LOCAL PASS`**

---

## 1. Tokens Oficiales Implementados (`lib/core/theme/`)

| Archivo | Contenido | Valores Verificados |
| :--- | :--- | :--- |
| `lib/core/theme/app_colors.dart` | Colores base y semánticos MotoJAT | Base: `#0F172A`, `#1E293B`, `#334155`, `#FDDE12`, `#E5C800`, `#F8FAFC`, `#94A3B8`. Semánticos: `#38BDF8` (`assigned`/info), `#A855F7` (`ontheway`), `#10B981` (`completed`/success), `#F59E0B` (`pending`/warning), `#F43F5E` (`rejected`/destructive). |
| `lib/core/theme/app_text_styles.dart` | Jerarquía tipográfica oficial | `Outfit` (encabezados y botones), `Inter` (cuerpo y etiquetas uppercase), `JetBrainsMono` (importes `Bs.` y códigos de carrera). |
| `lib/core/theme/app_theme.dart` | `AppTheme.dark()` Dark-first | `Brightness.dark`, `scaffoldBackgroundColor: #0F172A`, `surface: #1E293B`, radios `16px` (`Card`) y `12px` (inputs/botones), `FilledButton` `52px` alto contraste, inputs `#0F172A` con borde `#334155` y foco `#FDDE12`. |

---

## 2. Tipografías Locales (`apps/jat-driver/assets/fonts/`)

Sin descargas dinámicas en tiempo de ejecución; registradas en `apps/jat-driver/pubspec.yaml`:

- **Outfit:** `Outfit-Variable.ttf` (`110,884` bytes) — Procedencia: Google Fonts (`github.com/google/fonts`, `ofl/outfit`), Licencia: **SIL Open Font License 1.1** (`Outfit-OFL.txt`).
- **Inter:** `Inter-Variable.ttf` (`876,576` bytes) — Procedencia: Google Fonts (`github.com/google/fonts`, `ofl/inter`), Licencia: **SIL Open Font License 1.1** (`Inter-OFL.txt`).
- **JetBrains Mono:** `JetBrainsMono-Variable.ttf` (`187,208` bytes) — Procedencia: Google Fonts (`github.com/google/fonts`, `ofl/jetbrainsmono`), Licencia: **SIL Open Font License 1.1** (`JetBrainsMono-OFL.txt`).

---

## 3. Componentes Reutilizables (`lib/core/widgets/`)

- `status_badge.dart` — `StatusBadge` con mapeos `forRideStatus`, `forSurchargeStatus` y `forDriverStatus`.
- `fare_highlight_box.dart` — `FareHighlightBox` para tarifa `Bs.` en `JetBrainsMono` y método de pago.
- `operational_banner.dart` — `OperationalBanner` para errores, avisos de seguridad y estados de recargo.
- `action_buttons.dart` — `PrimaryActionButton` (`#FDDE12` sobre `#0F172A`, `52px` + loading) y `SecondaryActionButton` (`#273549` con borde `#334155`, `48px`).

---

## 4. Pantallas Adaptadas (sin alterar navegación ni contratos)

- `lib/app/app.dart`: `AppTheme.dark()` y `ThemeMode.dark`.
- `lib/app/router.dart`: `_SplashScreen` Dark-first `#0F172A` con ícono MotoJAT `#FDDE12`.
- `lib/features/auth/presentation/login_screen.dart`: Tarjeta `#1E293B`, badge de ambiente, `OperationalBanner` y `PrimaryActionButton`.
- `lib/features/auth/presentation/must_change_password_screen.dart`: Tarjeta `#1E293B`, ícono de seguridad `#F59E0B`, `OperationalBanner` y `PrimaryActionButton`.
- `lib/features/home/presentation/driver_home_screen.dart`: Header `#movil` amarillo `#FDDE12`, `StatusBadge.forDriverStatus`, banner Realtime oscuro, tarjetas de carrera con borde `#FDDE12` para `ontheway`, `StatusBadge.forRideStatus` y `JetBrainsMono`.
- `lib/features/rides/presentation/ride_detail_screen.dart`: `FareHighlightBox`, indicadores emerald/rose de origen/destino, banner de recargo y estados error/no encontrado con `PrimaryActionButton`/`SecondaryActionButton`.

---

## 5. Validaciones y Evidencia Visual

- **`flutter analyze`:** `No issues found!`.
- **`flutter test`:** **`40/40 PASS`** (incluyendo `test/design_system_test.dart` y actualización visual de `test/rides_realtime_and_resync_test.dart`).
- **`flutter build apk --debug` (Staging `--dart-define`):** **`PASS`** (`assembleDebug` 28.9s).
- **Instalación en `emulator-5554` (`adb install -r`):** **`Success`** conservando sesión y almacenamiento seguro (`Moto 2`, `#2`, `DISPONIBLE`, `STAGING`, `En vivo`, estado vacío verificado visualmente en captura en vivo).
- **Nota de evidencia visual:** `Home / Mis Carreras` y `Splash` capturados en vivo desde `emulator-5554` tras `adb install -r`; `Login`, `MustChangePassword` y `RideDetail` verificados vía `flutter test` sin cerrar sesión, alterar cuentas ni crear carreras sintéticas en Staging.
