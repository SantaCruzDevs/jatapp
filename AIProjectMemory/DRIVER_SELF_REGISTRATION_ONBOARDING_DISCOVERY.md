# DRIVER_SELF_REGISTRATION_ONBOARDING_DISCOVERY.md
## Descubrimiento Funcional Inicial — `DRIVER SELF-REGISTRATION & ONBOARDING`

- **Fecha de registro:** `2026-12-17`
- **Estado:** `REGISTRADO EN BACKLOG — PENDIENTE DE DISCOVERY TÉCNICO Y DEFINICIONES`
- **Ubicación en Roadmap:** Posterior a `FASE 03 — BLOQUE 5` (operaciones Driver), con implementación **obligatoria antes del onboarding masivo del piloto (`> 100` motoqueros)**. No forma parte de `FASE 03 — BLOQUE 3 (FCM Flutter)`.
- **Línea base previa relacionada:** [ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md](ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md) (§2 *Driver Onboarding*) y decisión aprobada `D-063` (asignación manual/automática y edición de `drivers.movil_number`).

> **Nota de gobernanza:** Este documento registra el requerimiento funcional, reglas de negocio, dependencias y decisiones pendientes. **No autoriza** cambios de código, migraciones, tablas, Firebase, Supabase ni Flutter hasta contar con diseño técnico revisado y autorización expresa posterior.

---

## 1. Objetivo de Negocio

Evitar que el equipo de operaciones de MotoJAT tenga que dar de alta manualmente a más de 100 motoqueros. Cada aspirante completará su propio registro desde `apps/jat-driver` (Android), y la Central (`ADMIN`, `SUPERADMIN` o `SUPERVISOR`) revisará, aprobará, rechazará o solicitará correcciones desde `apps/jat-app` (WebApp), habilitando la cuenta `DRIVER` y asignando `movil_number` únicamente tras aprobación.

---

## 2. Alcance Funcional Propuesto

### 2.1 Datos personales
- Nombre completo.
- Fotografía de perfil.
- Correo electrónico.
- Posibilidad de vincular una cuenta Google.
- Número telefónico personal.
- Fecha de nacimiento.
- **Tipo de sangre** *(dato sensible: sujeto a justificación de negocio y acceso estrictamente restringido)*.
- Contacto de emergencia: nombre completo, número telefónico y parentesco *(sin acceso a JATapp)*.

### 2.2 Datos de motocicleta
- Marca, modelo, cilindrada, placa, color, año y fotografía de la motocicleta.

### 2.3 Documentación (pendiente de definición de obligatoriedad con MotoJAT)
- Licencia de conducir y fotografía de licencia.
- SOAT.
- Documento de registro o propiedad del vehículo.
- Fotografía de placa.

---

## 3. Flujo Propuesto

1. El aspirante abre `apps/jat-driver` (Android) y selecciona registro de motoquero.
2. Completa información personal y contacto de emergencia.
3. Registra los datos de su motocicleta.
4. Adjunta documentos y fotografías.
5. Verifica los medios de contacto.
6. Envía la solicitud (`PENDING`).
7. La Central recibe la solicitud en `apps/jat-app`.
8. `SUPERADMIN`, `ADMIN` o `SUPERVISOR` revisa y puede **aprobar**, **rechazar** o **solicitar correcciones**.
9. Al aprobarse, se habilita la cuenta `DRIVER` y se asigna `movil_number` desde la Central (preservando `D-063`).

---

## 4. Reglas de Negocio Obligatorias

- El registro público **nunca** debe crear directamente un `DRIVER` activo ni otorgar acceso operativo.
- El aspirante **no** puede asignarse ni modificar su propio `movil_number`.
- La aprobación y habilitación corresponden exclusivamente a `SUPERADMIN`, `ADMIN` o `SUPERVISOR`.
- Preservar íntegramente `D-063` (asignación automática/manual y edición de `drivers.movil_number` bajo `pg_advisory_xact_lock`, unicidad en `status <> 'baja'` y auditoría).
- Prevenir cuentas o solicitudes duplicadas por teléfono, correo o identidad.
- Diseñar un mecanismo seguro para vincular Google sin confiar únicamente en el correo declarado en formulario.
- Proteger documentos y datos personales mediante almacenamiento privado (`Storage` privado) y controles de acceso estrictos.
- El contacto de emergencia no tiene cuenta ni acceso a JATapp.
- No exponer tipo de sangre ni documentos sensibles en vistas operativas innecesarias (p. ej. despacho diario).

---

## 5. Dependencias Técnicas Identificadas

- **`D-055` (Dual Transport Auth / Supabase Auth):** integración de verificación de medios de contacto y eventual vinculación con proveedor Google bajo GoTrue/Supabase Auth sin crear sistemas paralelos de sesión.
- **`D-060` (Seguridad en PostgreSQL):** RLS, `GRANT`/`REVOKE`, RPCs `SECURITY DEFINER` y ausencia de `SUPABASE_SERVICE_ROLE_KEY` en Flutter.
- **`D-063` (Asignación de `movil_number`):** la aprobación de la solicitud debe integrarse transaccionalmente con la creación/vinculación de `drivers` y la asignación manual o automática de `movil_number`.
- **Almacenamiento privado y rate limiting:** reutilización de patrones existentes en `apps/jat-app` (`Storage` privado con URLs firmadas / políticas restrictivas y control anti-abuso en endpoints públicos de registro).
- **Verificación de esquema en Staging:** alineado con las verificaciones `V0–V5` pendientes en [ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md](ANDROID_DRIVER_AND_ONBOARDING_DISCOVERY.md) (p. ej. unicidad de `drivers.profile_id` donde `profile_id IS NOT NULL`).

---

## 6. Decisiones Pendientes antes de Diseño/Implementación

1. **Obligatoriedad documental:** confirmar con MotoJAT cuáles documentos (licencia, SOAT, registro/propiedad, fotografía de placa) son obligatorios en el piloto y cuáles opcionales o diferibles.
2. **Tipo de sangre:** validar justificación formal de negocio, retención y qué roles autorizados pueden consultarlo.
3. **Verificación de medios de contacto:** definir mecanismo concreto para verificar teléfono (OTP/SMS/WhatsApp) y correo electrónico (verificación Supabase Auth) previo al envío de solicitud.
4. **Vinculación Google:** definir flujo exacto (OAuth PKCE en Supabase Auth vs vinculación posterior) garantizando propiedad verificada de la cuenta Google sin confiar en correo declarado sin verificar.
5. **Revisión y correcciones:** definir estados exactos del ciclo de vida (`PENDING`, `CHANGES_REQUESTED`, `APPROVED`, `REJECTED`), retención de documentos rechazados y límites de tamaño/formato de archivos.
6. **Asignación de `movil_number` al aprobar:** confirmar si la Central podrá elegir entre asignación automática o manual al momento de aprobar (reutilizando `D-063`).
