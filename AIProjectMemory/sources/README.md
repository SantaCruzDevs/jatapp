# sources/README.md — Índice de Fuentes Originales e Informes de Auditoría

> **Regla:** Los documentos originales permanecen en sus rutas históricas dentro del repositorio. No se mueven, renombran ni sobrescriben.

---

## 1. Documentos Fuente Referenciados en el Repositorio

| Documento original | Ruta | Relevancia |
| :--- | :--- | :--- |
| Manifiesto de Release y Cierre Fases B/C | `docs/RUNBOOKS/RB-003_RELEASE_MANIFEST_PENDING_PROD.md` | Inventario ADM-01/02 y resumen técnico Fases B y C (24/11/2026). |
| Implementación Cierre Global | `apps/jat-app/docs/finance/JATAPP_GLOBAL_CLOSING_IMPLEMENTATION.md` | Arquitectura de ledgers bitemporales y Cierre Global Etapa 2. |
| Aislamiento Supabase (`ENV-GUARD`) | `apps/jat-app/docs/security/JATAPP_ENV_GUARD_AISLAMIENTO_SUPABASE.md` | Reglas fail-closed de aislamiento entre Local, Staging y Producción. |
| Fundación y Validación Sprint 1 | `docs/IMPLEMENTATION/JAT-S1-FOUNDATIONS.md`, `JAT-S1-VALIDATION.md` | Línea base arquitectónica y RBAC inicial de `apps/jat-app`. |
| Biblia del Proyecto y Decision Log | `docs/PROJECT_BIBLE/00..10_*.md` | Visión, reglas base y registro histórico inicial. |

---

## 2. Registro Normalizado de Auditorías (Entregadas en Conversación)

> Las siguientes auditorías no existen como archivos sueltos dentro del repositorio; se conserva aquí su trazabilidad completa sin inventar rutas inexistentes.

### AUD-2026-11-24-01 — Auditoría Funcional del Portal de Clientes
- **ID:** `AUD-2026-11-24-01`
- **Fecha:** `2026-11-24`
- **Hash completo `HEAD`:** `098b442edfa260dc060b7362eab6ad4f80b40d29`
- **Rama:** `main`
- **Estado Git al comenzar:** Árbol de trabajo con cambios locales sin commit (post-09/10/2026).
- **Alcance exacto:** Lectura de `apps/jat-app` (flujo Portal Corporativo -> Central, contratos, tarifarios, tickets, favoritos, cotización y mapas).
- **Tipo de auditoría:** Auditoría técnica y funcional de solo lectura.
- **Responsable:** Antigravity.
- **Limitaciones:** Sin ejecución de escrituras ni consultas a bases de datos.

### AUD-2026-11-24-02 — Auditoría Documental y Diseño de `AIProjectMemory`
- **ID:** `AUD-2026-11-24-02`
- **Fecha:** `2026-11-24T12:18:19-04:00`
- **Hash completo `HEAD`:** `098b442edfa260dc060b7362eab6ad4f80b40d29`
- **Rama:** `main`
- **Estado Git al comenzar:** `71` archivos modificados (`M`) y `55` entradas sin seguimiento (`??`) en `git status --short` (`126` entradas totales pre-memoria; `85` archivos individuales con `git status --short -uall`). *(Nota: el informe inicial registró erróneamente `70 M` y `46 ??`, corregido posteriormente tras verificación independiente).*
- **Alcance exacto:** Inventario completo de documentación, migraciones SQL (`58` archivos), `apps/jat-demo` y diseño de `AIProjectMemory/`.
- **Tipo de auditoría:** Auditoría documental de solo lectura.
- **Responsable:** Antigravity.
- **Limitaciones:** Sin consulta a bases de datos ni lectura de archivos `.env*`; aplicación remota de migraciones marcada como `NO VERIFICADA`.
