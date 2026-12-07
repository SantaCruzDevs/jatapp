# SUPABASE_SECURITY_RESEARCH_PLAYBOOK.md — Playbook Reutilizable de Investigación de Seguridad

Metodología general aplicable a cualquier proyecto que utilice **Supabase (PostgreSQL + GoTrue/Auth + RLS + PostgREST + Edge/Next.js)**.

---

## Parte 1 — Metodología de 14 Pasos

1. **Definición del problema:** delimitar el vector de riesgo exacto, las garantías requeridas (`FAIL-CLOSED`) y los criterios de éxito observables.
2. **Identificación de entornos:** mapear explícitamente Project Refs, URLs, ramas Git y variables de entorno; distinguir Staging de Production.
3. **Límites de seguridad:** establecer guardas automáticas que aborten si aparece el Project Ref de Production; prohibir imprimir secretos, JWT completos, refresh tokens o cadenas de conexión.
4. **Inventario de objetos y permisos:** antes de crear nada, capturar pre-snapshot de tablas, funciones, `prosecdef`, `search_path`, políticas RLS (`pg_policies`), `rowsecurity` y privilegios preexistentes (`has_schema_privilege`, `has_table_privilege`) para no revocar permisos previos al revertir.
5. **Formulación de hipótesis:** separar explícitamente hechos verificados de hipótesis pendientes de demostración empírica.
6. **Experimentos mínimos:** aislar las pruebas a un único usuario sintético (`test_user_id`) con pass-through exacto e inocuo para todo usuario real.
7. **Evidencia de ejecución real:** validar siempre el artefacto final entregado al cliente (p. ej. decodificar el JWT firmado devuelto por GoTrue), no asumir que un `200` o un log de ejecución implica efecto aplicado.
8. **Diferencia entre simulación y contexto efectivo:** probar como `postgres` en `psql` **no** equivale a ejecutar como `supabase_auth_admin`, `authenticated` o `anon` bajo `SECURITY INVOKER` y RLS.
9. **Pruebas negativas:** verificar ausencia de claims, claims inválidos/malformados, `NULL`, discrepancias de identidad, usuarios sin perfil y rutas directas (PostgREST/RPC sin pasar por Middleware).
10. **Concurrencia:** analizar y probar carreras entre flujos asíncronos (login vs. reset, refresh vs. reset, doble ejecución administrativa) y serialización con `FOR UPDATE` / `FOR SHARE`.
11. **Análisis de fallos:** eliminar capturas silenciosas (`EXCEPTION WHEN OTHERS` que devuelvan éxito) durante diagnóstico y verificar si GoTrue consume, rota o conserva tokens tras rechazos HTTP `403`/`500`.
12. **Rollback seguro:** diseñar y verificar el orden de reversión por dependencias antes de ejecutar pruebas (restaurar config externa primero, luego funciones, luego tablas, luego revocar solo permisos nuevos).
13. **Registro de decisiones:** documentar cronología, hallazgos, causas raíz, limitaciones no verificadas y lecciones reutilizables sin mezclar pruebas temporales con migraciones productivas.
14. **Cierre de investigación:** ejecutar rollback completo, confirmar restauración del estado original y emitir veredicto objetivo `GO` / `NO-GO` antes de pasar a implementación definitiva.

---

## Parte 2 — Plantilla Reutilizable de Experimento

```markdown
### Experimento: <ID> — <Título>

- **ID:** <EXP-XXX>
- **Objetivo:** <Qué propiedad de seguridad o comportamiento se quiere demostrar>
- **Hipótesis:** <Qué se espera observar y por qué>
- **Entorno:** <Proyecto / Ref Staging — confirmar explícitamente exclusión de Production>
- **Riesgo:** <Impacto potencial en disponibilidad o datos y cómo se aísla>
- **Precondiciones:** <Pre-snapshot, roles, RLS, usuario de prueba, estado inicial>
- **Cambios autorizados:** <Lista exacta de objetos temporales o configuraciones aprobadas>
- **Pasos:**
  1. <Paso 1>
  2. <Paso 2>
- **Evidencias requeridas:** <Salidas SQL, HTTP status, claims sanitizados, correlación de timestamps>
- **Resultado:** <PASS / FAIL / NOT VERIFIED + datos observados>
- **Conclusión:** <Hechos demostrados vs. hipótesis descartadas o abiertas>
- **Pendientes:** <Bloqueos o siguientes pruebas necesarias>
- **Aprobación:** <Responsable y fecha de autorización>
```
