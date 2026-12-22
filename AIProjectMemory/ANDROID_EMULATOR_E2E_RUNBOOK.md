# ANDROID_EMULATOR_E2E_RUNBOOK.md
## Procedimiento Operativo Reproducible — E2E JATapp Android Driver (`emulator-5554`)

- **Proyecto:** JATapp (`D:\Antigravity Projects\workspace\JATapp`)
- **Flutter:** `D:\DevTools\flutter\bin\flutter.bat` (versión `3.50.3`)
- **Android SDK / ADB:** `D:\Android\Sdk` · `D:\Android\Sdk\platform-tools\adb.exe`
- **Emulador:** `emulator-5554` (`Medium_Phone_API_37.0`, Android 17 API 37)
- **Android package:** `bo.motojat.jat_driver`
- **BFF local / emulador:** `http://localhost:3100` · `http://10.0.2.2:3100`
- **Supabase Staging:** `sfasatzcowqwrtgsbagh` (`https://sfasatzcowqwrtgsbagh.supabase.co`)
- **Firebase Staging:** `motojat-staging` (`apps/jat-driver/android/app/google-services.json`, excluido por `.gitignore`)

> **Regla de lectura:** Todos los comandos PowerShell de este runbook están en **una sola línea** para evitar errores de pegado en Windows PowerShell 5.1. Se distingue expresamente entre **comandos confirmados** en el repositorio/entorno y **procedimientos sugeridos** de recuperación.

---

## 1. Requisitos Previos y Comprobaciones

1. Confirmar que el build `.next` y `.env.local` de `apps/jat-app` existen y apuntan exclusivamente a Staging (`sfasatzcowqwrtgsbagh.supabase.co`).
2. Confirmar que `apps/jat-driver/android/app/google-services.json` corresponde a `motojat-staging` y `bo.motojat.jat_driver`.
3. Verificar herramientas y archivos clave (**confirmado**):

```powershell
@('D:\DevTools\flutter\bin\flutter.bat','D:\Android\Sdk\platform-tools\adb.exe','apps\jat-app\.next\BUILD_ID','apps\jat-app\.env.local','apps\jat-driver\build\app\outputs\flutter-apk\app-debug.apk') | ForEach-Object { "$_ -> $(Test-Path -LiteralPath $_)" }
```

---

## 2. Preparación de PS1 — Next.js BFF en Puerto `3100`

**PS1 debe permanecer activo** durante todas las pruebas que requieran BFF (`login`, registro/desactivación `/api/mobile/device-tokens`, cambio obligatorio de contraseña o peticiones desde `10.0.2.2:3100`).

1. Iniciar el BFF vinculado a `0.0.0.0:3100` (**confirmado**):

```powershell
Push-Location 'D:\Antigravity Projects\workspace\JATapp\apps\jat-app'; npx next start -p 3100 -H 0.0.0.0
```

2. Verificar desde otra terminal que responde HTTP `200` en `/login` (**confirmado**):

```powershell
(Invoke-WebRequest -Uri 'http://localhost:3100/login' -UseBasicParsing).StatusCode
```

3. Verificar conectividad desde el emulador hacia `10.0.2.2:3100` (**procedimiento sugerido** si hay dudas de red):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell "curl -s -o /dev/null -w '%{http_code}' http://10.0.2.2:3100/login"
```

---

## 3. Preparación de PS2 — ADB, Emulador, APK y Arranque de la App

1. Verificar que `emulator-5554` está en estado `device` (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' devices
```

2. Compilar APK Debug para Staging si se modificó código Dart/Android (**confirmado**, sin imprimir secretos):

```powershell
Push-Location 'D:\Antigravity Projects\workspace\JATapp\apps\jat-driver'; D:\DevTools\flutter\bin\flutter.bat build apk --debug --dart-define=JAT_ENV=staging --dart-define=SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co --dart-define=SUPABASE_ANON_KEY=<SUPABASE_ANON_KEY_STAGING> --dart-define=BFF_BASE_URL=http://10.0.2.2:3100; Pop-Location
```

3. Instalar el APK conservando datos de aplicación (sesión y almacenamiento seguro) mediante `adb install -r` (**confirmado**):

> **Nota importante:** `adb install -r` reemplaza el binario **conservando** los datos de la aplicación (`FlutterSecureStorage`, caché y sesión persistida). No desinstala la app.

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 install -r 'D:\Antigravity Projects\workspace\JATapp\apps\jat-driver\build\app\outputs\flutter-apk\app-debug.apk'
```

4. Abrir la aplicación en el emulador (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell am start -n bo.motojat.jat_driver/.MainActivity
```

5. Alternativa interactiva con `flutter run` (solo cuando se necesite hot-reload, pasando siempre `--dart-define` completos; **confirmado**):

```powershell
Push-Location 'D:\Antigravity Projects\workspace\JATapp\apps\jat-driver'; D:\DevTools\flutter\bin\flutter.bat run -d emulator-5554 --dart-define=JAT_ENV=staging --dart-define=SUPABASE_URL=https://sfasatzcowqwrtgsbagh.supabase.co --dart-define=SUPABASE_ANON_KEY=<SUPABASE_ANON_KEY_STAGING> --dart-define=BFF_BASE_URL=http://10.0.2.2:3100; Pop-Location
```

---

## 4. Preparación de PS3 — Limpieza y Observación de Logcat

1. Limpiar el buffer de Logcat antes de iniciar una prueba (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 logcat -c
```

2. Observar en tiempo real filtrando `[JAT-FCM]`, `FlutterFirebaseMessagingBackgroundService` (`FLTFireMsgService`) y `FATAL EXCEPTION` (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 logcat -v time | Select-String -Pattern '\[JAT-FCM\]|FlutterFirebaseMessagingBackgroundService|FLTFireMsgService|FATAL EXCEPTION'
```

3. Captura puntual (dump del buffer actual sin bloquear la terminal; **confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 logcat -d -v time | Select-String -Pattern '\[JAT-FCM\]|FlutterFirebaseMessagingBackgroundService|FLTFireMsg|FATAL EXCEPTION' | Select-Object -Last 40
```

---

## 5. Comandos de Diagnóstico (`emulator-5554`)

- Verificar PID del proceso (`bo.motojat.jat_driver`; **confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell pidof bo.motojat.jat_driver
```

- Verificar actividad en primer plano (`topResumedActivity`; **confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell dumpsys activity activities | Select-String -Pattern 'topResumedActivity|mResumedActivity' | Select-Object -First 3
```

- Verificar notificaciones activas en el panel Android (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell dumpsys notification --noredact | Select-String -Pattern 'bo\.motojat\.jat_driver|jat_driver_rides_channel|FCM-Notification' -Context 0,3 | Select-Object -First 25
```

- Verificar textos visibles en pantalla mediante `uiautomator` (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell uiautomator dump /sdcard/jat_ui.xml; $x = & 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell cat /sdcard/jat_ui.xml; & 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell rm -f /sdcard/jat_ui.xml; [regex]::Matches($x, '(text|content-desc)="([^"]+)"') | ForEach-Object { $_.Groups[2].Value } | Where-Object { $_ } | Select-Object -Unique
```

---

## 6. Cómo Detener Correctamente `flutter run`, BFF y Logcat

- **`flutter run` (si está activo en PS2):** presionar `q` en la consola de Flutter (o `Ctrl+C` si no responde) para desconectar limpiamente la sesión de depuración.
- **Logcat en seguimiento continuo (PS3):** presionar `Ctrl+C` en PS3.
- **Next.js BFF (PS1):** presionar `Ctrl+C` en PS1 y confirmar que el puerto `3100` quedó libre (**confirmado**):

```powershell
Get-NetTCPConnection -LocalPort 3100 -ErrorAction SilentlyContinue
```

---

## 7. Diferencia entre Cierre Normal y `Force Stop`

- **Cierre normal (deslizar hacia arriba desde Recientes):** el proceso termina (`pidof` vacío), pero Android mantiene `stopped=false`. Los mensajes FCM de alta prioridad despiertan el servicio (`FLTFireMsgService`) normalmente en estado **TERMINATED**.
- **`Force Stop` (*Forzar detención* o `am force-stop`):** coloca el paquete en estado **`stopped=true`**, donde Android bloquea receivers implícitos hasta que el usuario abra manualmente la app. **Prohibido usar `Force Stop` en pruebas FCM Terminated.**
- Verificar estado `stopped=` (**confirmado**):

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' -s emulator-5554 shell dumpsys package bo.motojat.jat_driver | Select-String -Pattern 'stopped=' | Select-Object -First 2
```

---

## 8. Cómo Comprobar Staging vs. Producción (Sin Exponer Secretos)

1. En `apps/jat-app/.env.local`: verificar que `NEXT_PUBLIC_SUPABASE_URL` resuelve a `sfasatzcowqwrtgsbagh.supabase.co` y **no** a `kttrzfwgccsukwkgogox` (**confirmado**):

```powershell
Get-Content -LiteralPath 'D:\Antigravity Projects\workspace\JATapp\apps\jat-app\.env.local' | Select-String -Pattern 'SUPABASE_URL' | ForEach-Object { ([uri](($_.Line -split '=',2)[1].Trim().Trim('"').Trim("'"))).Host }
```

2. En `apps/jat-app/.next`: confirmar `0` URLs completas de Producción en `.next/server` y `.next/static` (**confirmado**):

```powershell
@(Get-ChildItem -Path 'D:\Antigravity Projects\workspace\JATapp\apps\jat-app\.next\server','D:\Antigravity Projects\workspace\JATapp\apps\jat-app\.next\static' -Recurse -File | Select-String -Pattern 'https://kttrzfwgccsukwkgogox.supabase.co' -SimpleMatch).Count
```

3. En `apps/jat-driver`: confirmar el chip `STAGING` en `DriverHomeScreen` y `project_id = motojat-staging` en `apps/jat-driver/android/app/google-services.json` (**confirmado**):

```powershell
(Get-Content -LiteralPath 'D:\Antigravity Projects\workspace\JATapp\apps\jat-driver\android\app\google-services.json' -Raw | ConvertFrom-Json).project_info.project_id
```

---

## 9. Qué Hacer Cuando `adb` No Se Reconoce

El ejecutable `adb` no está agregado al `PATH` global de PowerShell en este equipo. **No improvisar**: utilizar siempre la ruta absoluta confirmada:

```powershell
D:\Android\Sdk\platform-tools\adb.exe
```

---

## 10. Procedimientos de Recuperación (Sugeridos)

- **Si el emulador `emulator-5554` no aparece en `adb devices`:**
  1. Reiniciar servidor ADB y verificar dispositivos:

```powershell
& 'D:\Android\Sdk\platform-tools\adb.exe' kill-server; & 'D:\Android\Sdk\platform-tools\adb.exe' start-server; & 'D:\Android\Sdk\platform-tools\adb.exe' devices
```

  2. Si continúa ausente, listar AVDs disponibles y lanzar `Medium_Phone_API_37.0`:

```powershell
D:\DevTools\flutter\bin\flutter.bat emulators --launch Medium_Phone_API_37.0
```

- **Si el puerto `3100` está ocupado antes de iniciar PS1:**
  1. Identificar el PID que escucha en `3100` y su proceso:

```powershell
Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Get-Process -Id $_.OwningProcess | Select-Object Id, ProcessName, StartTime }
```

  2. Detener únicamente el proceso Node.js correspondiente tras verificar su identidad:

```powershell
Stop-Process -Id <PID_VERIFICADO>
```
