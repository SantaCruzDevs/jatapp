# JATapp — ENV-GUARD
## Documentación técnica: aislamiento y protección de entornos Supabase

**Proyecto:** JATapp  
**Módulo:** Seguridad y configuración de infraestructura  
**Componente:** ENV-GUARD  
**Estado:** Implementado y auditado  
**Fecha de cierre:** 22 de noviembre de 2026

---

# 1. Resumen ejecutivo

Se implementó un mecanismo centralizado de protección para garantizar el aislamiento entre los entornos de Desarrollo, Staging y Producción de JATapp.

El objetivo principal fue evitar que una ejecución local de la aplicación, sus servicios administrativos o sus scripts de pruebas pudieran conectarse accidentalmente al proyecto Supabase de Producción.

Antes de esta implementación, las conexiones dependían principalmente de variables de entorno. Aunque este mecanismo funcionaba normalmente, existían diferentes caminos mediante los cuales una aplicación o un script podían terminar utilizando credenciales y URLs de Producción.

La solución consistió en implementar **ENV-GUARD**, un mecanismo de validación fail-closed que comprueba el destino de las conexiones antes de inicializar los clientes Supabase.

También se corrigió la configuración de imágenes, se aislaron los scripts de QA y se reforzó la utilización de las claves administrativas.

La implementación fue sometida a pruebas positivas y negativas, incluyendo escenarios de ejecución local, compilación local, Vercel Preview y Vercel Production.

## Resultado

- Desarrollo local conectado a Staging.
- Vercel Preview conectado a Staging.
- Vercel Production autorizado para conectarse a Producción.
- Conexiones locales hacia Producción bloqueadas.
- Clientes administrativos protegidos.
- Scripts de QA aislados de Producción.
- Validación estricta de URLs y hostnames.
- Configuración de imágenes restringida a proyectos autorizados.

---

# 2. Problema original

## 2.1. Dependencia exclusiva de variables de entorno

Inicialmente, los clientes Supabase utilizaban:

```typescript
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
```

La aplicación no validaba que el Project Ref correspondiera al entorno esperado.

Esto significaba que una configuración incorrecta podía conectar la aplicación local a Producción sin que existiera una protección centralizada que impidiera esa conexión.

## 2.2. Configuración de archivos de entorno

Se identificaron los siguientes archivos:

| Archivo | Función |
|---|---|
| `.env.local` | Configuración anterior que apuntaba a Producción |
| `.env.staging` | Variables de configuración de Staging |
| `.env.development.local` | Configuración local preparada para utilizar Staging |

El problema no estaba en la existencia de estos archivos, sino en la posibilidad de que Next.js o un script seleccionara una configuración distinta de la esperada.

Por ejemplo, una ejecución local con `next build` y `next start`, o la ausencia de `.env.development.local`, podía provocar que se utilizara `.env.local`.

## 2.3. Middleware sin protección

El middleware inicializaba directamente un cliente Supabase mediante las variables públicas.

No existía una validación centralizada del Project Ref antes de establecer la conexión.

## 2.4. Operaciones administrativas

Se encontraron 17 puntos de inicialización administrativa que utilizaban `SUPABASE_SERVICE_ROLE_KEY`.

Estas operaciones incluían:

- Administración de usuarios.
- Gestión de permisos.
- Gestión de credenciales corporativas.
- Backups.
- Exportaciones.
- Configuraciones administrativas.
- Operaciones relacionadas con carreras corporativas.

La clave SERVICE_ROLE tiene privilegios elevados y puede omitir las políticas RLS.

Por lo tanto, una conexión accidental a Producción mediante estas operaciones representaba un riesgo importante.

## 2.5. Scripts de pruebas conectados a Producción

Se detectó que ocho scripts de pruebas cargaban explícitamente:

```typescript
const envPath = path.resolve(__dirname, '../.env.local');
```

Como `.env.local` apuntaba a Producción, los scripts podían ejecutar pruebas sobre el proyecto equivocado.

Además, algunos scripts contenían referencias hardcodeadas al Project Ref de Producción.

## 2.6. Configuración de imágenes

En `next.config.ts` existía una autorización fija para cargar imágenes desde:

```text
kttrzfwgccsukwkgogox.supabase.co
```

Esto correspondía al proyecto de Producción y no contemplaba correctamente el dominio de Staging.

---

# 3. Identificación de los proyectos Supabase

Los proyectos utilizados por JATapp son:

| Entorno | Project Ref | URL |
|---|---|---|
| Staging | `sfasatzcowqwrtgsbagh` | `https://sfasatzcowqwrtgsbagh.supabase.co` |
| Producción | `kttrzfwgccsukwkgogox` | `https://kttrzfwgccsukwkgogox.supabase.co` |

La separación debe respetarse en todos los componentes de la aplicación.

---

# 4. Arquitectura final de entornos

La arquitectura definida queda de la siguiente manera:

## 4.1. Desarrollo local

```text
Desarrollador
     |
     v
localhost:3000
     |
     v
.env.development.local
     |
     v
ENV-GUARD
     |
     v
Supabase STAGING
```

El entorno local utiliza exclusivamente Staging.

Una conexión hacia Producción debe ser bloqueada.

## 4.2. Vercel Preview

```text
Vercel Preview
     |
     v
Variables de entorno Preview
     |
     v
ENV-GUARD
     |
     v
Supabase STAGING
```

Las versiones de prueba y revisión utilizan Staging.

## 4.3. Vercel Production

```text
Vercel Production
     |
     v
Variables de entorno Production
     |
     v
ENV-GUARD
     |
     v
Supabase PRODUCCIÓN
```

La conexión a Producción está permitida únicamente cuando se reconoce un despliegue productivo autorizado.

---

# 5. Solución implementada: ENV-GUARD

## 5.1. Módulo centralizado

Se creó:

```text
lib/supabase/env-guard.ts
```

Este módulo centraliza las validaciones de entorno y destino de las conexiones.

Sus principales responsabilidades son:

1. Validar URLs de Supabase.
2. Comprobar el protocolo HTTPS.
3. Validar hostnames autorizados.
4. Identificar el proyecto de Producción.
5. Bloquear conexiones locales hacia Producción.
6. Reconocer despliegues productivos autorizados.
7. Proteger la inicialización de clientes administrativos.

## 5.2. Política fail-closed

Se adoptó el principio fail-closed.

Esto significa que, ante una configuración incorrecta, desconocida o no autorizada, la aplicación debe detener la inicialización en lugar de intentar conectarse.

Ejemplos:

- URL malformada: bloqueada.
- Protocolo HTTP: bloqueado.
- Hostname falso: bloqueado.
- Proyecto no autorizado: bloqueado.
- Desarrollo local apuntando a Producción: bloqueado.

El mecanismo evita que la aplicación continúe silenciosamente con una conexión potencialmente peligrosa.

## 5.3. Validación estricta de URL

La validación fue reforzada utilizando `new URL()`.

Se exige:

- Protocolo HTTPS.
- Hostname exacto.
- Proyecto autorizado.
- Identificación exacta del destino.

No se utiliza una simple búsqueda por subcadena (`includes`) para identificar Producción.

Esto evita aceptar dominios engañosos como:

```text
https://kttrzfwgccsukwkgogox.evil.com
```

Aunque el dominio contiene el Project Ref de Producción, no corresponde al hostname autorizado.

## 5.4. Autorización de Producción

La autorización de Producción se restringió a condiciones de despliegue reconocidas.

En Vercel se comprueba:

```text
VERCEL=1
VERCEL_ENV=production
```

También existe una bandera de servidor:

```text
JATAPP_PRODUCTION_DEPLOY=true
```

Para el contexto del navegador se comprueba el hostname no local y la variable pública de entorno de despliegue (`NEXT_PUBLIC_VERCEL_ENV=production`).

La variable pública `NEXT_PUBLIC_APP_ENV` dejó de ser suficiente para autorizar conexiones a Producción en el servidor.

**Importante:** los despliegues legítimos fuera de Vercel deben configurar correctamente la bandera server-only de Producción (`JATAPP_PRODUCTION_DEPLOY=true`).

---

# 6. Protección de los clientes Supabase

Se aplicó la validación centralizada en los siguientes componentes:

| Archivo | Responsabilidad |
|---|---|
| `lib/supabase/client.ts` | Cliente de navegador |
| `lib/supabase/server.ts` | Cliente de servidor |
| `middleware.ts` | Autenticación y middleware SSR |
| `lib/offline/status.ts` | Comprobación de conectividad |

Todas las inicializaciones auditadas pasan por `assertSafeSupabaseUrl()`.

De esta manera, las conexiones de navegador, servidor y middleware quedan sujetas a la misma política de seguridad.

---

# 7. Protección de SERVICE_ROLE

Las operaciones administrativas utilizan claves con privilegios elevados.

Se centralizó la validación de estos clientes mediante el mecanismo de protección administrativa.

Se revisaron los 17 puntos originales de inicialización distribuidos entre rutas API y servicios.

Entre las áreas protegidas se encuentran:

- Backups.
- Permisos.
- Usuarios.
- Credenciales corporativas.
- Exportaciones.
- Configuración administrativa.
- Operaciones corporativas.
- Cambio forzado de contraseñas.
- Procesos de backup programados.

La auditoría también confirmó que no existen referencias a `SUPABASE_SERVICE_ROLE_KEY` en archivos `'use client'` ni en `lib/supabase/client.ts`.

**Regla permanente:** SERVICE_ROLE debe permanecer exclusivamente en el servidor y nunca debe exponerse al navegador.

---

# 8. Aislamiento de scripts de QA

Se corrigieron ocho scripts para que utilicen exclusivamente:

```text
.env.development.local
```

Se eliminó la lectura activa de `.env.local` como configuración de pruebas.

Los scripts deben detenerse si:

- No existe `.env.development.local`.
- Falta `NEXT_PUBLIC_SUPABASE_URL`.
- La URL está malformada.
- La URL apunta a Producción.
- El proyecto no está autorizado.

También se corrigió la derivación del Project Ref en `test_etapa1_validation.ts`, evitando mantener una referencia fija a Producción.

Scripts revisados:

```text
scripts/check_profiles.ts
scripts/test_auth_flow.ts
scripts/test_capacity_qa.ts
scripts/test_etapa1_validation.ts
scripts/test_operations_mandatory_fields.ts
scripts/test_operations_tarifario.ts
scripts/test_reassignment_qa.ts
scripts/test_sec05_e2e_flow.ts
```

**Regla permanente:** ningún script local de QA debe utilizar `.env.local` como alternativa de conexión.

Antes de ejecutar pruebas que puedan escribir datos, debe revisarse su comportamiento y autorizarse expresamente la ejecución.

---

# 9. Configuración de imágenes

Se modificó `next.config.ts`.

La configuración de `images.remotePatterns` utiliza una lista restringida de dominios.

Dominios autorizados:

```text
images.unsplash.com
sfasatzcowqwrtgsbagh.supabase.co
kttrzfwgccsukwkgogox.supabase.co
```

El dominio de Producción se incorpora únicamente cuando existe un despliegue productivo autorizado y la URL corresponde al proyecto esperado.

No se permiten hostnames arbitrarios procedentes de variables de entorno.

Esta configuración permite que los avatares y demás imágenes almacenadas en Supabase funcionen en ambos entornos sin dejar una autorización abierta.

---

# 10. Pruebas y validaciones realizadas

Se realizaron pruebas no destructivas del mecanismo ENV-GUARD.

## 10.1. Pruebas de conexión

| Escenario | Resultado |
|---|---|
| Desarrollo + Staging | PERMITIDO |
| Desarrollo + Producción | BLOQUEADO |
| Build local + Producción | BLOQUEADO |
| Vercel Production + Producción | PERMITIDO |
| Vercel Preview + Staging | PERMITIDO |

## 10.2. Pruebas de validación de URL

| Escenario | Resultado |
|---|---|
| Hostname falso con Project Ref de Producción | BLOQUEADO |
| URL HTTP | BLOQUEADO |
| URL malformada | BLOQUEADO |
| Hostname Staging para imágenes | ACEPTADO |
| Hostname arbitrario para imágenes | RECHAZADO |
| Hostname Producción en despliegue autorizado | ACEPTADO |

## 10.3. Verificación de código

| Verificación | Resultado |
|---|---|
| TypeScript `npx tsc --noEmit` | PASS |
| ESLint en archivos intervenidos | PASS |
| Fugas SERVICE_ROLE en cliente | 0 detectadas |
| Scripts leyendo `.env.local` | 0 coincidencias activas |
| `apps/jat-demo` | Sin modificaciones |
| Archivos `.env` | Sin modificaciones |

El último `git diff --check` identificó líneas preexistentes en otros archivos del workspace, no atribuibles a ENV-GUARD.

## 10.4. Alcance de las pruebas

Las pruebas anteriores validaron la lógica de protección y configuración sin realizar escrituras ni operaciones contra Producción.

La comprobación operativa de inicio de sesión y navegación real desde localhost debe realizarse como una validación independiente antes de dar por comprobado el funcionamiento integral de la aplicación.

---

# 11. Historial y trazabilidad de modificaciones

Durante la implementación se respetó la regla de conservar las configuraciones originales.

Cuando se reemplazó una línea o bloque de configuración, se mantuvo la versión anterior comentada y acompañada de una explicación.

No se duplicaron claves, tokens ni secretos en los comentarios.

Esto permite:

- Comprender el motivo del cambio.
- Consultar la configuración anterior.
- Mantener trazabilidad técnica.
- Facilitar futuras revisiones.

---

# 12. Archivos y áreas intervenidas

La implementación inicial comprendió:

- Nuevo `lib/supabase/env-guard.ts`.
- Clientes Supabase.
- Middleware.
- Configuración de Next.js.
- Estado offline.
- Rutas administrativas.
- Servicios administrativos.
- Ocho scripts de pruebas.

Posteriormente se realizó un endurecimiento adicional de cinco archivos:

- `lib/supabase/env-guard.ts`
- `next.config.ts`
- `scripts/test_auth_flow.ts`
- `scripts/test_operations_mandatory_fields.ts`
- `scripts/test_operations_tarifario.ts`

Los archivos de entorno no fueron modificados durante estas etapas.

Tampoco se modificó `apps/jat-demo`.

---

# 13. Reglas operativas permanentes

A partir del cierre de ENV-GUARD, se establecen las siguientes reglas:

1. El desarrollo local utiliza Staging.
2. Vercel Preview utiliza Staging.
3. Vercel Production utiliza Producción.
4. No se permite una conexión local accidental a Producción.
5. Toda inicialización Supabase debe pasar por las validaciones correspondientes.
6. SERVICE_ROLE nunca debe exponerse al navegador.
7. Los scripts locales deben utilizar `.env.development.local`.
8. No debe existir fallback de scripts hacia `.env.local`.
9. Los proyectos Supabase nuevos deben incorporarse explícitamente a la lista de proyectos autorizados.
10. Los cambios en la infraestructura de entornos deben probarse antes de desplegar.
11. Las configuraciones originales reemplazadas deben conservarse comentadas, sin secretos.
12. Las pruebas que escriben datos requieren revisión y autorización antes de ejecutarse.

---

# 14. Consideraciones para futuras modificaciones

Si en el futuro se agrega un nuevo entorno, proyecto Supabase o mecanismo de despliegue, se deberá revisar:

- `lib/supabase/env-guard.ts`.
- Variables de entorno del despliegue.
- Inicializaciones de clientes browser y server.
- Middleware.
- Clientes administrativos.
- Scripts de pruebas.
- `next.config.ts`.
- Políticas de acceso y RLS.

No se debe introducir una conexión alternativa que omita ENV-GUARD.

Si se migra el hosting fuera de Vercel, deberá configurarse y probarse la autorización server-only correspondiente antes del despliegue productivo.

---

# 15. Estado final

**ENV-GUARD — IMPLEMENTADO Y AUDITADO**

La separación entre Desarrollo, Staging y Producción cuenta con validaciones centralizadas y pruebas positivas y negativas satisfactorias.

La configuración local quedó preparada para utilizar Staging, mientras que las conexiones a Producción requieren un despliegue autorizado.

No se realizaron modificaciones a Producción durante esta implementación.

**Cierre técnico:** 22 de noviembre de 2026.

**Próxima actividad:** validación operativa de JATapp desde localhost contra Staging y continuación del desarrollo funcional.

---

# 16. Resolución de avatares multi-entorno

## 16.1. Causa del problema

Tras implementar **ENV-GUARD** y restringir `images.remotePatterns` en `next.config.ts`, al renderizar la interfaz en desarrollo local contra Staging apareció el error:

```text
Invalid src prop: hostname kttrzfwgccsukwkgogox.supabase.co is not configured under images
```

La causa fue que `uploadAvatar()` en `lib/services/storage.ts` persistía la URL absoluta devuelta por `getPublicUrl()` en `public.profiles.avatar_url`. Al clonar Producción → Staging, `2` de los `11` perfiles en Staging (`ADMIN` y `OPERATOR`) conservaron URLs absolutas apuntando a `kttrzfwgccsukwkgogox.supabase.co`, aunque sus archivos (`<userId>/profile.webp`) ya existían en el bucket público `avatars` de Staging (`sfasatzcowqwrtgsbagh`). Además, `app/(dashboard)/admin/users/page.tsx` usaba `<img>` nativos que podían disparar peticiones directas hacia Producción.

## 16.2. Solución implementada y funcionamiento de `resolveAvatarUrl()`

Se implementó el helper central `resolveAvatarUrl(rawAvatarUrl, rawBaseSupabaseUrl?)` en `lib/services/storage.ts`, validando siempre la URL base con `assertSafeSupabaseUrl()` de ENV-GUARD:

- **Valor `null` o vacío:** devuelve `""`.
- **Ruta relativa válida** (ej. `<userId>/profile.webp?v=...`): construye `https://<host-activo>/storage/v1/object/public/avatars/<ruta>` preservando `?v=`.
- **URL absoluta legacy de Supabase** (`kttrzfwgccsukwkgogox.supabase.co` o `sfasatzcowqwrtgsbagh.supabase.co` bajo `/storage/v1/object/public/avatars/`): extrae únicamente la ruta del objeto y el parámetro `v`, y reconstruye la URL con el hostname del entorno activo (impidiendo solicitudes a Producción desde localhost o Staging).
- **URL externa expresamente autorizada** (`images.unsplash.com`): se conserva sin cambios (para mantener el fallback visual).
- **URLs HTTP, malformadas o de proyectos Supabase desconocidos:** son rechazadas devolviendo `""`.

## 16.3. Nuevo formato de almacenamiento relativo

`uploadAvatar()` en `lib/services/storage.ts` ahora guarda únicamente la ruta relativa con parámetro de caché en `public.profiles.avatar_url`:

```text
USER_ID/profile.webp?v=TIMESTAMP
```

La función retorna `resolveAvatarUrl(relativeAvatarPath)` para actualizar inmediatamente la interfaz, manteniendo compatibilidad total con `deleteAvatar()` y `updateProfile()` en `lib/services/users.ts`.

## 16.4. Archivos modificados

| Archivo | Cambio realizado |
|---|---|
| `lib/services/storage.ts` | Implementación de `resolveAvatarUrl()` y guardado de ruta relativa en `uploadAvatar()` |
| `components/layout/Sidebar.tsx` | Uso de `resolveAvatarUrl(avatarUrl)` en `cleanAvatarUrl` antes de `<Image>` |
| `app/(dashboard)/admin/users/page.tsx` | Uso de `resolveAvatarUrl()` en los `<img>` de `prof.avatar_url` y `editingProfile.avatar_url` |

## 16.5. Resultados de las 8 pruebas unitarias (sin escrituras en BD)

| # | Escenario | Resultado |
|---:|---|---|
| 1 | URL antigua de Producción convertida a Staging en desarrollo | **PASS** (`https://sfasatzcowqwrtgsbagh.supabase.co/...?v=1789093874411`) |
| 2 | Ruta relativa convertida a Staging | **PASS** (`https://sfasatzcowqwrtgsbagh.supabase.co/...?v=1789093874411`) |
| 3 | URL de Staging conservada correctamente | **PASS** (`https://sfasatzcowqwrtgsbagh.supabase.co/...?v=1790002821622`) |
| 4 | URL externa autorizada (`images.unsplash.com`) conservada | **PASS** |
| 5 | URL Supabase de proyecto desconocido rechazada | **PASS** (`""`) |
| 6 | URL HTTP rechazada | **PASS** (`""`) |
| 7 | Parámetro `v` de caché conservado | **PASS** |
| 8 | Ausencia de URL de Producción en solicitudes desde localhost | **PASS** (`has_prod_leak = false`) |

## 16.6. Estado actual

- **Implementación de código:** completada (`3` archivos modificados, conservando líneas originales comentadas).
- **TypeScript (`npx tsc --noEmit`):** PASS.
- **Pruebas unitarias (`resolveAvatarUrl`):** `8/8` PASS.
- **Inicio de sesión `ADMIN` en Staging:** comprobado.
- **Validación visual completa de avatares:** pendiente.
- **Normalización de los dos registros históricos de Staging:** pendiente (requiere autorización independiente).

## 16.7. Compatibilidad futura

Al almacenar únicamente rutas relativas (`<userId>/profile.webp?v=...`) en `public.profiles.avatar_url`, los datos de perfil quedan completamente desacoplados del dominio del proyecto Supabase. En **Staging** y **Desarrollo**, `resolveAvatarUrl()` resuelve automáticamente contra `sfasatzcowqwrtgsbagh.supabase.co`; en un despliegue autorizado de **Producción**, la misma ruta relativa se resuelve automáticamente contra `kttrzfwgccsukwkgogox.supabase.co` sin requerir transformaciones en base de datos ni debilitar ENV-GUARD.

---

*Documento técnico de referencia del proyecto JATapp. Las modificaciones futuras relacionadas con conexiones Supabase deben respetar las reglas y controles definidos en esta documentación.*
