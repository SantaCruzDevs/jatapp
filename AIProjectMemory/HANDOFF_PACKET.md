# HANDOFF_PACKET.md — Paquete de Contexto Autocontenido (Sanitizado)

> **Advertencia obligatoria:** Ante cualquier contradicción, prevalecen las decisiones aprobadas de `DECISIONS.md` y la evidencia actual del repositorio. Las propuestas no constituyen decisiones aprobadas.

**Fecha de generación:** 2026-11-24  
**Rama / Anclaje Git:** `main` @ `098b442edfa260dc060b7362eab6ad4f80b40d29` (existen cambios locales sin commit preservados en el árbol de trabajo).

---

## 1. Identidad del Proyecto
**JATapp** (`apps/jat-app`) es la plataforma logística y financiera de **MotoJAT** para despacho de envíos express (corporativos y particulares), liquidaciones de motoqueros, facturación a empresas y cierre contable global.

## 2. Arquitectura y Stack Esencial
- **Frontend / API:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS.
- **Backend / BD:** Supabase (PostgreSQL 17, Auth, RLS, Storage, RPCs `SECURITY DEFINER` atómicas con `pg_advisory_xact_lock` e idempotencia).
- **Aislamiento (`ENV-GUARD`):** El código local y previews validan fail-closed el entorno destino para impedir conexiones accidentales a Producción.
- **Roles (6):** `SUPERADMIN`, `ADMIN`, `SUPERVISOR`, `OPERATOR`, `DRIVER`, `CLIENT_USER`.
- **Prototipo legado (`apps/jat-demo`):** Demo estática de julio 2026 sin dependencias desde `apps/jat-app`; pendiente de eliminación en tarea independiente.

## 3. Estado Actual
- **Bloque 0 — Higiene y validación local (COMPLETADO):** Corregidos los `27` errores ESLint en `18` archivos (`npm run lint`: `0` errores, `5` warnings), `tsc --noEmit` = `0` errores, `npm run build` aislado contra Staging = `PASS`, y respaldo `.dump` local protegido en `.gitignore`.
- **Staging (verificado en vivo en solo lectura):** `58/58` migraciones aplicadas en orden correcto, `19` tablas principales con RLS activo y RPCs alineadas con LOCAL. Estado de Producción: **NO VERIFICADO**.
- **Liquidaciones (Fase B) y Cierre Global (Fase C):** Código y migraciones listos localmente (ledgers bitemporales append-only, separación de pagos salientes vs. rendiciones entrantes, cálculo de QR retenido, reversos cross-period y 8 controles de conciliación en UI).
- **Portal de Clientes (`app/(company)/`):** Permite solicitar carreras con rutas tarifadas fijas o ruta libre (`fare_status = 'pending_confirmation'`), seleccionar preferencia de motoquero favorito y pagar por Efectivo, QR o Ticket. (`/company/tickets`, `/company/reports` y `/company/users` son placeholders Fase 2).

## 4. Decisiones Aprobadas Clave (`DECISIONS.md`)
- **Reparto 80/20:** 80% motoquero / 20% MotoJAT sobre total bruto (Efectivo + QR + Tickets). Efectivo y QR retenidos se descuentan del 80%; Tickets son cuentas por cobrar a la empresa. Sin descuentos al motoquero; único ajuste manual es Bono discrecional.
- **Flujos de liquidación:** Separación estricta entre pagos salientes (`SETTLEMENT_PAID`) y rendiciones entrantes (`RENDITION_RECEIVED`). Sin borradores en UI habitual; anulación solo excepcional.
- **Tickets corporativos:** Método de pago a crédito habilitado contractualmente (`corporate_tickets`), sin saldo virtual ni cupo prepagado.
- **Portal y cotizaciones (aprobadas para evolución):** Rutas con tarifa fija usan monto autorizado; rutas sin tarifa requieren cotización que el cliente debe aceptar o rechazar (si rechaza se cancela; vigencia inicial 15 min; precio aceptado bloqueado).
- **Motor tarifario general futuro (no implementado):** `max(8, 8 + max(0, distance_km - 2) * 0.40)` (base Bs 8.00 / 2 km, +Bs 0.40/km proporcional, mínimo Bs 8.00, configurable por `SUPERADMIN`).
- **Empresas matrices y sucursales (aprobado conceptualmente, no implementado):** Múltiples administradores por matriz (uno principal), solicitantes por invitación email/QR sin registro libre por NIT, recuperación administrativa sin borrar Auth ni historia.
- **Geolocalización y mapas (aprobado conceptualmente, no implementado):** Búsqueda + selección/movimiento de marcador en mapa guardando coordenadas y referencia descriptiva; separar cartografía/geocodificación/routing priorizando OSM/OSRM/Nominatim autohospedados.
- **Cierre Global:** Snapshots inmutables con SHA-256; prohibido modificar cierres históricos.

## 5. Pendientes Prioritarios
1. Confirmar decisiones pendientes (`D-017`, `D-018`, `D-019`, `D-031`, `D-032`: múltiples sucursales por solicitante, Ticket en rutas sin tarifario, proveedores de mapas y auto-asignación de favoritos post-cotización).
2. Verificación formal de Staging y Producción en tarea separada para actualizar `ENVIRONMENTS.md`.
3. Decidir consolidación de commits en Git (sin perder cambios locales actuales).
4. Cierre operativo de noviembre 2026 con Administración al finalizar el período.
5. Implementación por etapas del nuevo flujo de cotización, sucursales, mapas y motor tarifario.

## 6. Forma de Trabajar y Restricciones
- Leer `AGENTS.md` y `AIProjectMemory/NEXT_SESSION.md` al iniciar cualquier sesión.
- **Antigravity** es el escritor oficial de `AIProjectMemory/`; otras IAs analizan, revisan y proponen.
- Prohibido realizar commits automáticos, modificar Producción, `.env*`, `apps/jat-demo` o ejecutar migraciones sin autorización expresa.
