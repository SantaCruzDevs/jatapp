# ANDROID EMULATOR DIAGNOSTIC REPORT (`emulator-5554`)

**Fecha:** `2026-12-22`  
**Incidente reportado:** `Permission controller isn't responding` (`Close app` / `Wait`) en `emulator-5554`.  
**Alcance:** Diagnóstico **READ-ONLY / no destructivo** del anfitrión, AVD y emulador.

---

## 1. Recursos Reales del Equipo Anfitrión

- **CPU:** `AMD Ryzen 7 5700X 8-Core Processor` (`8` núcleos físicos / `16` hilos lógicos), carga actual `19%`.
- **RAM física:** `63.92 GB` totales / **`28.45 GB` disponibles** (`free`).
- **Virtualización:** `HypervisorPresent = True`, `VirtualizationFirmwareEnabled = True`, **`WHPX(10.0.26300)` instalado y usable (`accel: 0`)**.
- **Almacenamiento:**
  - `C:` `445.97 GB` totales / `22.95 GB` libres *(aquí reside `C:\Users\Murichi\.android\avd\`)*
  - `D:` `465.76 GB` totales / `444.65 GB` libres *(SDK en `D:\Android\Sdk`)*
- **Android Emulator:** `37.3.10.0 (build_id 16970787)`.
- **Top procesos por RAM:** `qemu-system-x86_64` (`7640.5 MB`), `Memory Compression` (`5613.4 MB`), `vmmemWSL` (`1502.2 MB`), `studio64` (`963 MB`), `ChatGPT Classic` (`864.5 MB`), `chrome` (`553.3 MB`), `Antigravity IDE` (~`900 MB`), `dart` (`441.4 MB`).

**Conclusión de anfitrión:** El equipo anfitrión **NO** sufre saturación de CPU ni agotamiento de RAM (`28.45 GB` libres).

---

## 2. Configuración Actual del AVD (`Medium_Phone_API_37.0`)

Archivo inspeccionado: `C:\Users\Murichi\.android\avd\Medium_Phone.avd\config.ini`

| Parámetro | Valor actual | Observación |
| :--- | :--- | :--- |
| `target` / `image.sysdir.1` | `android-37.0` (`google_apis_playstore\x86_64`) | Imagen API 37 con Play Store (pesada en procesos GMS/background) |
| `hw.ramSize` | `6144` MB (`free -h`: `5.7G` total, `1.0G` libre, `455M` swap) | Suficiente, pero `4.7G` consumidos por Play Store/GMS + system |
| `vm.heapSize` | `336` MB | Estándar |
| `hw.cpu.ncore` | `8` (`nproc` en guest reporta `6`, `0-5`) | Igualar a `8` núcleos físicos puede generar contención de scheduling con IDE/Chrome/Next.js |
| `hw.lcd.*` | `1080x2400` @ `420 dpi` | Estándar |
| `hw.gpu.enabled` / `hw.gpu.mode` | `yes` / `auto` | Aceleración GPU automática |
| `disk.dataPartition.size` | `10G` (`df -h`: `2.4G` usados, `7.1G` libres, `26%`) | Espacio libre suficiente |
| `fastboot.forceFastBoot` | `yes` | **Quick Boot snapshot habilitado** |

---

## 3. Evidencias Recopiladas del Emulador (`emulator-5554`)

- `adb devices -l`: `emulator-5554 device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa`.
- `dumpsys cpuinfo`: `Load: 3.34 / 2.98 / 1.24`, `729/system_server` al `22%` (`18% kernel`!), `com.google.android.tts` `11%`, `com.google.android.gms` `10%`, con decenas de miles de *minor page faults* (`108,266` en `dialer`, `48,963` en `gms`, `46,453` en `system_server`).
- `logcat`:
  - `ActivityManager: freezing 1482 com.google.android.permissioncontroller` → `sync unfroze 1482 com.google.android.permissioncontroller` → `PermissionControllerServiceImpl: Updating user sensitive for user 0`.
  - `Looper : Slow delivery took 80598ms android.bg app=com.google.android.gms.unstable ... SQLiteConnectionPool$IdleConnectionHandler` (**80.6 segundos** de bloqueo).
  - `Looper : Slow delivery took 70997ms android.bg app=android.process.acore ... SQLiteConnectionPool$IdleConnectionHandler` (**71.0 segundos** de bloqueo).
- `/data/anr`: `11` archivos `anr_2026-12-22-*` (entre `09:53` y `10:32`) + `trace_00..02`. En el arranque actual (`uptime ~154s`) `dumpsys activity lastanr` reporta `<no ANR has occurred since boot>`.

---

## 4. Causa Probable y Relación con JATapp

- **¿Lo causa Flutter / `bo.motojat.jat_driver`?** **No directamente.** `PermissionController` (`com.google.android.permissioncontroller`) es un proceso del sistema Android. Durante las pruebas previas también ocurrieron ANRs en `jat_driver` al arrancar en frío mientras GMS/Play Store/SQLite sufrían bloqueos de `70–80 s` en el hilo de background.
- **Causas probables combinadas:**
  1. **Snapshot Quick Boot degradado (`fastboot.forceFastBoot=yes`):** Múltiples sesiones/instalaciones acumuladas sobre un snapshot de **API 37 Play Store** producen desincronización de *App Freezer* (`freezing/unfreezing permissioncontroller`), colas de binder y bloqueos de `SQLiteConnectionPool`.
  2. **Contención de vCPUs y `system_server` kernel (`18% kernel`):** Asignar `hw.cpu.ncore=8` en un host de 8 núcleos físicos compite por tiempo de CPU con el resto del entorno de desarrollo, provocando retrasos en `Looper` y disparos del watchdog ANR (5–10 s).
  3. **Imagen API 37 con Google Play:** Mayor consumo en segundo plano (`gms`, `tts`, `vending`, `search`) que presiona `system_server` e I/O virtualizado.

---

## 5. Estrategia Escalonada de Recuperación (Menor a Mayor Impacto)

*(No se ejecutó ninguna acción destructiva en esta sesión).*

1. **Cierre normal y reinicio del emulador:** Cerrar limpiamente desde Emulator UI / `adb emu kill` y volver a iniciar.
2. **Cold Boot (sin snapshot Quick Boot):** Iniciar con `-no-snapshot-load` (o *Cold Boot Now* desde Android Studio Device Manager) para descartar estado corrupto de memoria/freezer en el snapshot.
3. **Ajuste de CPU (y revisión de RAM) del AVD:** Reducir `hw.cpu.ncore` de `8` a **`4`** (manteniendo `hw.ramSize=4096` o `6144`, ya que el host tiene `28.45 GB` libres) para eliminar contención de scheduling en el Ryzen 7 5700X.
4. **Verificación de Graphics Acceleration:** Si persiste lentitud UI, probar `hw.gpu.mode=host` (o `swiftshader_indirect` solo si hay incompatibilidad de driver GPU) en lugar de `auto`.
5. **Desactivar Quick Boot temporalmente (`fastboot.forceColdBoot=yes`)** o limpiar únicamente el snapshot corrupto tras confirmar que Cold Boot estabiliza el sistema.
6. **Crear un AVD alternativo limpio para comparación** (por ejemplo API 35/36 `google_apis` o `google_apis_playstore` con 4 cores / 4096 MB RAM, sin eliminar `Medium_Phone_API_37.0`).
7. **Wipe Data:** Último recurso únicamente si Cold Boot + nuevo snapshot fallan y con autorización expresa del usuario.

---

## 6. Evaluación de Capacidad Simultánea del Anfitrión

Con **`63.92 GB` RAM (`28.45 GB` libres)** y **Ryzen 7 5700X (8C/16T, `19%` uso)**:
- El equipo **SÍ tiene capacidad holgada** para ejecutar simultáneamente Antigravity IDE, Next.js (`:3105`), Chrome, `flutter build` y Android Emulator.
- **Configuración recomendada para el AVD:** `hw.cpu.ncore = 4`, `hw.ramSize = 4096` (o `6144` MB), `vm.heapSize = 336` MB, `Cold Boot` cuando se detecten bloqueos de snapshot.

---

## 7. Validación Posterior al Reinicio (`2026-12-22 10:50`)

Tras ajustar el usuario **`hw.cpu.ncore = 4`** en `Medium_Phone.avd\config.ini` y reiniciar `emulator-5554`:

- **`adb devices -l`:** `emulator-5554 device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64` (`BOOT_COMPLETED=1`).
- **Configuración verificada:** `hw.cpu.ncore = 4` (`nproc = 4`), `hw.ramSize = 6144` (`free -h`: `5.7G` total, `1.5G` libres, `4.1G` usados), `hw.gpu.mode = auto`, `fastboot.forceFastBoot = yes`, `/data`: `10G` (`7.1G` libres, `26%`).
- **Pruebas de estabilidad:**
  1. Arranque e inicialización completos sin ANRs (`dumpsys activity lastanr`: `<no ANR has occurred since boot>`).
  2. Apertura de **Play Store** (`com.android.vending`, `28 ms`) y **Chrome** (`com.android.chrome`, `85 ms`).
  3. Apertura de **`bo.motojat.jat_driver`** (`54 ms`), navegación `LoginScreen` → `RegisterAccountScreen` → `LoginScreen` y prueba de autenticación contra Supabase Staging (`sfasatzcowqwrtgsbagh`).
  4. **Estado de Permission Controller y sistema:** sin bloqueos ni `Slow delivery` ni `ANR` en `logcat`. **Dictamen: ESTABLE (`PASS`).**
