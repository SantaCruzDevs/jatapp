# JATapp — BLOCK 4A-2 / LAB PG17: Checklist Operativo de Preejecución `LAB-02`

> **Estado de `LAB-01`:** `CERRADO FORMALMENTE — APROBADO CON OBSERVACIONES (LAB-01.27)`
> **Estado de `LAB-02`:** `NO AUTORIZADO (0 pruebas ejecutadas; 0 operaciones Docker/PG/SQL)`
> **Referencias:** [BLOCK4A_LAB_PLAN.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_LAB_PLAN.md), [BLOCK4A_LAB_TEST_MATRIX.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/BLOCK4A_LAB_TEST_MATRIX.md), [NEXT_SESSION.md](file:///d:/Antigravity%20Projects/workspace/JATapp/AIProjectMemory/NEXT_SESSION.md)
> **Estados válidos por control:** `PENDIENTE` | `VERIFICADO` | `BLOQUEADO` | `NO APLICA`

---

## Condiciones Operativas Heredadas de `LAB-01` (sin reabrir documentación)

1. **`H25-02` (resuelto documentalmente en `LAB-02-DOC-UPDATE-01`; validación empírica pendiente en `LAB-02`):** Definidos en `BLOCK4A_LAB_PLAN.md` §1.3.2.C los perfiles cuantificables `A`/`B`/`C1`/`C2` (`10/10/5/5`), medición `os.cpus()` + `process.hrtime.bigint()`, reglas `WARNING` vs `INCONCLUSIVE` y recuperación uniforme `recoveryMeanCpuPct <= min(initialRunBaselineCpuPct + 5, 20)`.
2. **`H26-01` (verificado en `LAB-02-READINESS-01`; reconfirmar antes de bootstrap):** Hashes SHA-256 y tamaños de snapshots `V10` y `V1`–`V9` verificados independientemente en auditoría read-only.
3. **`H26-02`:** Discrepancia menor de timestamp en `NEXT_SESSION.md` aclarada y reconciliada en `LAB-01.27`.
4. **`O-01`:** Verificación empírica en `LAB-02` de bootstrap, `POSTGRES_PASSWORD_FILE`, ACL NTFS `:ro`, `pg_hba.conf` observado por `inet_client_addr()`, `SCRAM-SHA-256` TCP y cero fugas en inventario completo (`LAB-SEC-BOOT-01`..`06`).

---

## A. Integridad Documental (`4` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-A-01** | Verificar versiones vigentes de `BLOCK4A_LAB_PLAN.md`, `BLOCK4A_LAB_TEST_MATRIX.md`, `NEXT_SESSION.md` y este checklist | `VERIFICADO` | `LAB-02-DOC-UPDATE-02 (versiones vigentes confirmadas)` |
| **CHK-A-02** | Verificar tamaños exactos y hashes SHA-256 de los documentos vigentes antes de bootstrap | `VERIFICADO` | `Auditoría LAB-02-DOC-UPDATE-02 §C (verificado post-edición sin hash circular; reconfirmar en artifacts/ pre-bootstrap)` |
| **CHK-A-03** | Verificar criptográficamente de forma independiente los snapshots `V10` (`H26-01`) y preservación de `V1`–`V9` | `VERIFICADO` | `LAB-02-READINESS-01` (`Get-FileHash` `v1..v10` ok) |
| **CHK-A-04** | Confirmar repositorio `JATapp`, rama `staging` (`b69c775...`), ausencia de cambios no autorizados y `apps/jat-demo` intacto | `VERIFICADO` | `LAB-02-READINESS-01` (`git rev-parse`/`status` ok) |

---

## B. Preparación del Entorno (`6` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-B-01** | Verificar Docker Desktop operativo y backend WSL2 activo en el host | `PENDIENTE` | `docker version / info en artifacts/` |
| **CHK-B-02** | Fijar imagen exacta PostgreSQL 17 (`postgres:17.x-alpine`) y registrar `RepoDigests` + `docker-entrypoint.sh` real | `PENDIENTE` | `docker image inspect en artifacts/` |
| **CHK-B-03** | Confirmar puerto previsto libre y enlace exclusivo a `127.0.0.1:55432 -> 5432/tcp` | `PENDIENTE` | `Port binding en docker inspect` |
| **CHK-B-04** | Aplicar límites de recursos (`--cpus=2.0`, `--memory=2g`, `shared_buffers=256MB`, `max_connections=100`, `2 GiB` storage) | `PENDIENTE` | `Configuración de contenedor en artifacts/` |
| **CHK-B-05** | Verificar aislamiento de contenedor/volumen exclusivo (`jatapp.project=jatapp`, `jatapp.lab=block4a2`, `jatapp.env=isolated_pg17`) y rechazo de volumen preexistente | `PENDIENTE` | `Labels docker inspect + log pre-check` |
| **CHK-B-06** | Confirmar ausencia total de `.env*`, `.temp/project-ref`, `SUPABASE_DB_URL`, `DATABASE_URL` remotos y `supabase link` | `PENDIENTE` | `Guard de entorno en artifacts/` |

---

## C. Credenciales y Seguridad (`7` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-C-01** | Verificar generación criptográfica en memoria de `postgresInitSecret` y `labRunnerSecret` (CSPRNG independiente) | `PENDIENTE` | `LAB-SEC-BOOT-02 (sin imprimir secretos)` |
| **CHK-C-02** | Confirmar longitud mínima de `24` bytes (`192` bits, `32` chars `Base64URL`) y limpieza `Buffer.fill(0)` en `try/finally` | `PENDIENTE` | `LAB-SEC-BOOT-02 (indicadores booleanos)` |
| **CHK-C-03** | Verificar bootstrap mediante `POSTGRES_PASSWORD_FILE` montado `:ro` y ausencia de secretos en `Config.Env` (`docker inspect`) | `PENDIENTE` | `docker inspect Config.Env en artifacts/` |
| **CHK-C-04** | Verificar derivación `SCRAM-SHA-256` (RFC 7677 / `pg_saslprep`) y autenticación TCP real como `lab_runner` | `PENDIENTE` | `LAB-SEC-BOOT-01 (login TCP ok)` |
| **CHK-C-05** | Verificar protección contra exposición de secretos en logs PG, `docker logs`, `stdout`/`stderr`, excepciones, `argv`, env, temporales, `pg_stat_statements` y extensiones | `PENDIENTE` | `LAB-SEC-BOOT-01 + CHK-C-05 inventario` |
| **CHK-C-06** | Observar `inet_client_addr()` empíricamente, endurecer `pg_hba.conf` únicamente al origen observado (sin loopback automático) y rechazar `0.0.0.0/0` / `trust` / `md5` | `PENDIENTE` | `LAB-SEC-BOOT-04 en artifacts/` |
| **CHK-C-07** | Verificar permisos NTFS restrictivos (`icacls /inheritance:r`) + montaje `:ro` en Docker Desktop/WSL2 sin relajar ACLs | `PENDIENTE` | `LAB-SEC-BOOT-05 en artifacts/` |

---

## D. Manifiesto y `ENV01` (`6` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-D-01** | Verificar validación íntegra de los `7` campos del manifiesto `lab_run_manifest.json` y registro de los `13` campos de muestra `ENV01` | `PENDIENTE` | `LAB-SEC-BOOT-06 + esquema ENV01` |
| **CHK-D-02** | Ejecutar `30` muestras independientes: `10` Grupo A (sin carga), `10` Grupo B (`4` workers `[20%,45%]`), `5` Subgrupo C1 (`14` workers `[75%,100%]`) y `5` Subgrupo C2 (pausas `2/5/10/15/30 s`), con recuperación uniforme `<= min(initialRunBaselineCpuPct + 5, 20)` | `PENDIENTE` | `ENV01-A01..A10, B01..B10, C1-01..05, C2-01..05` |
| **CHK-D-03** | Definición cuantificable de condiciones `A`/`B`/`C1`/`C2` aprobada e incorporada en `BLOCK4A_LAB_PLAN.md` §1.3.2.C (`H25-02`, `LAB-02-READINESS-04` -> `LAB-02-DOC-UPDATE-01`; sujeta a validación empírica en `LAB-02`) | `VERIFICADO` | `BLOCK4A_LAB_PLAN.md §1.3.2.C (validación empírica pendiente en LAB-02)` |
| **CHK-D-04** | Herramienta (`worker_threads` / `Atomics.wait`), intensidad (`os.cpus()` + `hrtime.bigint()` cada `~250 ms`), duración y ventana `tStartMs`–`tEndMs` especificados en `PLAN` §1.3.2.C; registro real por muestra pendiente de `LAB-02` | `PENDIENTE` | `Especificado en PLAN §1.3.2.C; ejecución y registro pendientes de LAB-02` |
| **CHK-D-05** | Verificar captura única de `nowMs = Date.now()` por evaluación (sin llamadas repetidas durante la misma validación) vs `nowMs` inyectado en pruebas lógicas | `PENDIENTE` | `LAB-SEC-BOOT-06-ENV01 + N12..P06` |
| **CHK-D-06** | Ejecutar y conservar evidencias de casos positivos (`P01`–`P06`, `*-BOUNDARY-01`) y negativos (`N01`–`N15`, `*-BOUNDARY-02`) con umbrales `5000`/`60000 ms` provisionales | `PENDIENTE` | `Resultados §3.5.1 en artifacts/` |

---

## E. Runner y Seguridad SQL (`7` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-E-01** | Verificar rol `lab_runner` con `NOINHERIT` y separación estricta `session_user='lab_runner'` vs `current_user='postgres'` en `SECURITY DEFINER` (`SEC-25.10`) | `PENDIENTE` | `SEC-25.10 + catálogo pg_roles` |
| **CHK-E-02** | Verificar roles y `GRANT`/`REVOKE` previstos (`authenticated`, `anon`, `service_role`, columnas `corporate_tickets` y vista `corporate_tickets_requester_v`) | `PENDIENTE` | `SEC-05 / SEC-08 en artifacts/` |
| **CHK-E-03** | Verificar uso obligatorio de transacción explícita `BEGIN; ... COMMIT;` para `SET LOCAL` durante el bootstrap (prohibido autocommit) | `PENDIENTE` | `LAB-SEC-BOOT-01 en artifacts/` |
| **CHK-E-04** | Verificar comprobación efectiva mediante `current_setting(...)` dentro de la transacción antes de ejecutar `ALTER ROLE` | `PENDIENTE` | `LAB-SEC-BOOT-01 en artifacts/` |
| **CHK-E-05** | Validar momento de aplicación y alcance de políticas de logging (`SET LOCAL` activo durante tx, `ROLLBACK` ante fallo y restauración automática post-`COMMIT`/`ROLLBACK`) | `PENDIENTE` | `LAB-SEC-BOOT-01 en artifacts/` |
| **CHK-E-06** | Verificar limpieza exclusiva mediante `lab_run_manifest.json` validado y rutas canónicas (`realpathSync.native` dentro de `%LOCALAPPDATA%\Temp`) | `PENDIENTE` | `LAB-SEC-BOOT-06 en artifacts/` |
| **CHK-E-07** | Verificar aborto seguro sin eliminación ante rutas ambiguas, comodines, `ownerSid` distinto o symlinks/junctions/reparse points | `PENDIENTE` | `LAB-SEC-BOOT-06 casos (2)–(11)` |

---

## F. Ejecución y Evidencia (`7` controles)

| ID | Control de Preejecución | Estado | Evidencia / Referencia |
|---|---|---|---|
| **CHK-F-01** | Registrar configuración inicial del entorno, imagen, digest, límites y guard local en `artifacts/` | `PENDIENTE` | `artifacts/env_snapshot.json` |
| **CHK-F-02** | Registrar evidencia sanitizada completa del bootstrap (sin secretos en claro ni verificadores SCRAM) | `PENDIENTE` | `artifacts/bootstrap_audit.json` |
| **CHK-F-03** | Registrar evidencia de autenticación TCP `scram-sha-256` de `lab_runner` y pruebas de rechazo de red/método | `PENDIENTE` | `artifacts/auth_verification.json` |
| **CHK-F-04** | Ejecutar y registrar resultados completos de `H-32`..`H-35`, `SEC-01`..`SEC-25`, `OFF-01`..`OFF-115` y `LAB-SEC-BOOT-01`..`06` (respetando separación `SQL_PURE` vs `ENVIRONMENT_REAL`) | `PENDIENTE` | `artifacts/suite_results.json` |
| **CHK-F-05** | Registrar cualquier fallo, deadlock (`40P01`), timeout (`57014`), anomalía `ENV01` o cobertura incompleta | `PENDIENTE` | `artifacts/failures_and_anomalies.json` |
| **CHK-F-06** | Verificar limpieza final de secretos en memoria (`Buffer.fill(0)`), archivos temporales, contenedor y volumen etiquetados | `PENDIENTE` | `artifacts/cleanup_verification.json` |
| **CHK-F-07** | Emitir informe final estructurado `PASS` / `FAIL` / `BLOCKED` con trazabilidad completa a evidencias | `PENDIENTE` | `Informe final LAB-02` |

**Resumen actual de controles operativos (`A`–`F`):** `37` controles totales (`5` `VERIFICADO` documentalmente/read-only: `CHK-A-01..04`, `CHK-D-03`; `32` `PENDIENTE` de ejecución/evidencia en `LAB-02`; `0` `BLOQUEADO`; `0` `NO APLICA`).

---

## G. Criterios Objetivos de Salida de `LAB-02` (`H-28-02`)

### Reglas Invariables
- **Regla 1 — Ninguna prueba incompleta equivale a `PASS`:** Una prueba no ejecutada, no documentada o con resultado `INCONCLUSIVE` nunca puede contabilizarse como `PASS`.
- **Regla 2 — Aborto seguro no equivale a aprobación:** Un aborto seguro demuestra que el mecanismo protegió el entorno, pero no acredita que la prueba haya sido completada satisfactoriamente. Si `ENV01` se interrumpe por una anomalía, debe conservarse la evidencia, clasificarse la causa y determinarse si corresponde repetir la muestra o abortar el ensayo.
- **Regla 6 — `INCONCLUSIVE`:** Debe mantenerse como resultado explícito de una prueba o ensayo. No debe transformarse automáticamente en `PASS` ni utilizarse para declarar aprobado `LAB-02`. Si una anomalía provoca aborto seguro, documentar el aborto como tal y mantener la prueba incompleta hasta que exista una repetición válida o un dictamen justificado.

### Dictámenes de Salida
- **Regla 3 — `APROBADO`:** Solo puede emitirse cuando:
  1. Todos los controles aplicables `A`–`F` están `VERIFICADO`, o `NO APLICA` con justificación documentada.
  2. Todas las pruebas `SQL_PURE` y `ENVIRONMENT_REAL` aplicables están en `PASS`.
  3. `ENV01` completa las `30` muestras válidas y satisface sus `7` criterios.
  4. `O-01` queda verificado empíricamente.
  5. No existen fugas de secretos ni fallos de aislamiento.
  6. No existen deadlocks inesperados.
  7. La limpieza final está verificada.
- **Regla 4 — `APROBADO CON OBSERVACIONES`:** Solo puede emitirse cuando:
  1. Todos los controles críticos de seguridad, aislamiento e idempotencia están en `PASS`.
  2. No existen fugas de secretos.
  3. No existen fallos de aislamiento RLS/RPC.
  4. Todas las pruebas críticas aplicables están ejecutadas y documentadas.
  5. Los controles no críticos pendientes o las observaciones están identificados individualmente, con justificación, impacto y plan de resolución.
  6. Ningún resultado `INCONCLUSIVE` se contabiliza como `PASS`.
  7. No se utiliza esta categoría para ocultar cobertura incompleta de controles críticos.
- **Regla 5 — `NO APROBADO`:** Debe emitirse si:
  1. Falla un control crítico.
  2. Existe fuga de secretos o verificadores SCRAM.
  3. Falla el aislamiento `SQL_PURE`, `SECURITY DEFINER` o RLS.
  4. Aparece un deadlock inesperado.
  5. Se detecta acceso remoto o modificación fuera de alcance.
  6. Falla la limpieza de recursos o credenciales.
  7. `ENV01` no consigue una medición válida y reproducible.
  8. Existe cualquier condición que impida demostrar los controles críticos.
