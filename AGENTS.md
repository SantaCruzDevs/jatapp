# AGENTS.md — Reglas Permanentes de Trabajo para JATapp

> **IMPORTANTE:** Toda inteligencia artificial o herramienta de desarrollo (Antigravity, Cursor, Claude Code, ChatGPT, Claude, Gemini u otras) **debe leer este archivo al comienzo de cada sesión**. No asumas que tu herramienta lo carga automáticamente.

---

## 1. Roles y Gobernanza Documental

- **Escritor oficial de la memoria (`AIProjectMemory/`):** Antigravity.
- **Herramientas de consulta, análisis, revisión y propuesta:** ChatGPT, Claude, Gemini y demás IAs externas.
- **Autoridad máxima:** El usuario / dueño del producto (MotoJAT). Ninguna recomendación o propuesta de una IA constituye una decisión aprobada hasta contar con aprobación expresa del usuario.

---

## 2. Reglas Permanentes e Inviolables

1. **Leer `AGENTS.md` al inicio de cada sesión.**
2. **Leer `AIProjectMemory/NEXT_SESSION.md`** para retomar el contexto real.
3. **Consultar `AIProjectMemory/DECISIONS.md`** antes de proponer o modificar reglas de negocio o arquitectura.
4. **Consultar `AIProjectMemory/MASTER_CONTEXT.md`, `ROADMAP.md` y `ENVIRONMENTS.md`** según el trabajo solicitado.
5. **Verificar el estado Git antes de modificar archivos** (`git rev-parse HEAD` y `git status --short`).
6. **Evidencia antes que memoria:** No afirmar que una migración está aplicada, que un módulo funciona o que una prueba pasó sin verificarlo directamente en el repositorio o mediante herramienta autorizada.
7. **Diferenciar propuestas de decisiones aprobadas:** Registrar por separado *estado de decisión* (`APROBADA` / `PENDIENTE` / `REEMPLAZADA`) y *estado de implementación* (`implementada` / `parcial` / `no implementada` / `no verificada`).
8. **Separación estricta entre ambientes y autorización expresa:** No modificar código, configuraciones, `.env*`, bases de datos (Local, Laboratorio, Staging o Producción), ni ejecutar migraciones o despliegues sin autorización expresa del usuario para esa tarea y ambiente.
9. **Prohibición de commits automáticos:** Nunca ejecutar `git commit`, `git push`, `git reset`, `git clean` ni `git stash` sin orden explícita del usuario. Revisar obligatoriamente `git diff` antes de aceptar cambios.
10. **Sanitización obligatoria del `HANDOFF_PACKET.md`:** Nunca incluir claves, tokens, JWT, contraseñas, URLs privadas, Project Refs, correos reales, nombres reales de clientes/empleados/motoqueros, teléfonos ni direcciones reales. Usar exclusivamente roles y alias genéricos.

---

## 3. Protocolo de Inicio de Sesión

Al iniciar cualquier tarea en JATapp:

1. Leer `AGENTS.md`.
2. Leer `AIProjectMemory/NEXT_SESSION.md` y `AIProjectMemory/DECISIONS.md`.
3. Verificar los **cuatro niveles de cambios** sin ejecutar auditorías integrales innecesarias:
   - **A. Cambios confirmados (commits desde el último hash auditado):**
     ```bash
     git diff <HASH_AUDITADO>..HEAD -- . ':!AIProjectMemory/'
     ```
   - **B. Cambios locales en archivos versionados:**
     ```bash
     git diff --stat
     git diff --name-only
     ```
   - **C. Archivos sin seguimiento (no aparecen en `git diff` convencional; deben revisarse por separado):**
     ```bash
     git status --short -uall
     ```
   - **D. Cambios en la propia memoria:** revisar `AIProjectMemory/` por separado, sin mezclarlos con la auditoría funcional del proyecto.
4. Solo ampliar la revisión cuando existan cambios relevantes respecto al último hash auditado, inspeccionando únicamente los módulos afectados y sus dependencias.

---

## 4. Protocolo de Cierre de Sesión

Se activa cuando el usuario indique: **"Ejecuta el protocolo de cierre"**.

Al activarse, ejecutar en orden:

1. Revisar `git status --short` y `git diff` de la sesión.
2. Actualizar `AIProjectMemory/NEXT_SESSION.md` (fecha, `HEAD`, rama, estado Git, último trabajo, pendientes, siguiente acción y autorizaciones requeridas).
3. Actualizar `AIProjectMemory/DECISIONS.md` únicamente si hubo nuevas aprobaciones expresas del usuario o reemplazos formales.
4. Actualizar `AIProjectMemory/ROADMAP.md` únicamente cuando cambie el estado real verificado.
5. Actualizar `AIProjectMemory/ENVIRONMENTS.md` únicamente con evidencia verificada de ambientes/migraciones.
6. Regenerar `AIProjectMemory/HANDOFF_PACKET.md` (< 1.500 palabras) cuando haya cambios relevantes de contexto, aplicando **control automático de patrones sensibles + revisión humana línea por línea**.
7. Presentar el resultado de `git diff` al usuario.
8. **No realizar commits automáticamente.**

---

## 5. Nota sobre `apps/jat-demo`

`apps/jat-demo` es un prototipo histórico de julio 2026 sin dependencias desde `apps/jat-app`. Su eventual eliminación o archivado queda pendiente para una tarea independiente expresamente autorizada. No dedicar tiempo a mantenerlo ni modificarlo.
