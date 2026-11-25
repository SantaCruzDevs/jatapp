# MASTER_CONTEXT.md — Contexto Esencial de JATapp

## 1. Propósito del Proyecto
**JATapp** es la plataforma operativa, logística y financiera de **MotoJAT** para gestionar envíos y carreras express (corporativas y particulares), despacho de flota en calle, liquidaciones a motoqueros, facturación/cobranza empresarial y cierre contable global.

---

## 2. Modelo de Negocio (Reglas Permanentes)
- **Reparto 80/20:** De cada carrera completada, **80%** corresponde al motoquero y **20%** a la comisión bruta de MotoJAT (sobre efectivo + QR + Tickets).
- **Retención en calle:** El efectivo y QR cobrados por el motoquero se descuentan íntegramente de su participación del 80%. Si el saldo base es positivo, MotoJAT paga; si es negativo, el motoquero rinde dinero a MotoJAT (`RENDITION_RECEIVED`). No existen descuentos manuales al motoquero; el único ajuste discrecional permitido es un **Bono** opcional.
- **Tickets corporativos:** No son moneda, billetera ni inventario prepagado. Son una modalidad de pago corporativa a crédito respaldada por contrato activo (`company_contracts` + `companies.uses_ticket_contract`). Al completar la carrera, su importe se registra en `corporate_tickets` como cuenta por cobrar a la empresa.
- **Cierre Global:** Cierres mensuales y anuales sobre ledgers bitemporales append-only (`effective_at` vs `recorded_at`) con snapshots inmutables y verificación criptográfica SHA-256.

---

## 3. Stack Tecnológico
- **Aplicación principal (`apps/jat-app`):** Next.js `16.3.8` (App Router), React `19`, TypeScript `5.7`, Tailwind CSS `3.4`, `zod`, `jspdf`, `lucide-react`.
- **Backend y Base de Datos:** Supabase (PostgreSQL `17`, Auth, RLS, Storage, PostgREST, RPCs `SECURITY DEFINER` atómicas).
- **Prototipo histórico (`apps/jat-demo`):** HTML/CSS/JS estático de julio 2026, sin dependencias desde `apps/jat-app`; su eliminación está pendiente de una tarea independiente.

---

## 4. Arquitectura y Seguridad
- **Modelo single-company operativo (MotoJAT)** con soporte multi-empresa cliente (`companies`, `company_users`, `customers`).
- **6 roles RBAC:** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`, protegidos en `middleware.ts`, API routes, RLS y RPCs (`get_user_role()`, `validate_user_permission_assignment()`).
- **Aislamiento de ambientes (`ENV-GUARD`):** `apps/jat-app/lib/supabase/env-guard.ts` impide fail-closed que ejecución local o previews se conecten a Producción.
- **Integridad financiera:** Mutaciones críticas encapsuladas en RPCs atómicas con `pg_advisory_xact_lock`, claves de idempotencia y triggers de inmutabilidad en ledgers y snapshots.

---

## 5. Módulos Principales (`apps/jat-app`)
1. **Operaciones / Central (`app/(dashboard)/operations/`):** Recepción de carreras, cotización (`confirm_ride_fare_atomic`), despacho, reasignación, límite de 1 carrera `ontheway` por móvil y aprobación de sobrecargos.
2. **Portal Corporativo (`app/(company)/`, `app/api/company/rides/`):** Solicitud de carreras corporativas. Las rutas que coinciden con destinos corporativos contractuales (`company_destinations`) fijan tarifa contractual y `fare_status = 'confirmed'`; las rutas sin tarifa fija quedan en `fare_status = 'pending_confirmation'` con `total_fare = 0.00` para cotización manual desde Central (`confirm_ride_fare_atomic`) antes de poder iniciar (`ontheway`). *(Evolución futura aprobada en `DECISIONS.md`: cotización automática/híbrida, aceptación/rechazo del cliente con vigencia de 15 min, mapas y sucursales — aún no implementada).*
3. **Flota y Liquidaciones (`app/(dashboard)/drivers/`, `driver/`):** Gestión de móviles y liquidaciones 80/20 (pagos, rendiciones, conciliados, anulación excepcional).
4. **Clientes y Contratos (`app/(dashboard)/clients/`):** Empresas, contactos, contratos (`company_contracts`), tarifarios (`company_destinations`), favoritos (`company_favorite_drivers`), cobros y estado de cuenta.
5. **Reportes y Cierre Global (`app/(dashboard)/reports/`, `components/reports/GlobalClosingPanel.tsx`):** Cierre mensual/anual con 8 controles de conciliación.
6. **Administración (`app/(dashboard)/admin/`):** Usuarios, permisos granulares, `system_settings` (`save_admin_system_settings_atomic`) y respaldos (`system_backups`).

---

## 6. Estado General y Restricciones
- **Git:** El repositorio tiene trabajo local acumulado sin commit respecto a `HEAD` (`098b442edfa260dc060b7362eab6ad4f80b40d29`).
- **Documentación original:** Se conserva íntegra en `docs/` y `apps/jat-app/docs/` como fuente histórica; `AIProjectMemory/` es la capa de continuidad operativa.
- **Restricción crítica:** Prohibido modificar Producción, `.env*`, ejecutar migraciones o hacer commits sin autorización expresa.
