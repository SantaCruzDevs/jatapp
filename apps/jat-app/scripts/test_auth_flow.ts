import { createClient } from '@supabase/supabase-js';
import * as fs from 'fs';
import * as path from 'path';
import ws from 'ws';
import { assertSafeSupabaseUrl } from '../lib/supabase/env-guard';

// Original: // Load environment variables directly from .env.local
// Original: const envPath = path.resolve(__dirname, '../.env.local'); (apuntaba a Producción; prohibido usar .env.local como fallback en scripts de prueba)
const envPath = path.resolve(__dirname, '../.env.development.local');
if (!fs.existsSync(envPath)) {
  throw new Error('[ENV-GUARD] No existe .env.development.local. Ejecución detenida.');
}
const envContent = fs.readFileSync(envPath, 'utf8');
const env: Record<string, string> = {};
envContent.split('\n').forEach((line) => {
  const [k, ...rest] = line.split('=');
  if (k && rest.length > 0) env[k.trim()] = rest.join('=').trim();
});

// Original: const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseUrl = assertSafeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, 'scripts/test_auth_flow');
const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

import { formatAuthError, LoginResult } from '../lib/services/auth';

// Pure simulation of loginWithCredentials using the exact same logic implemented in lib/services/auth.ts
async function simulateLoginWithCredentials(
  client: any,
  identifier: string,
  pass: string
): Promise<LoginResult> {
  // 1. Limpieza preventiva de sesión local previa si existiera
  try {
    const { data: prevSessionData } = await client.auth.getSession();
    if (prevSessionData?.session) {
      await client.auth.signOut({ scope: 'local' });
    }
  } catch {
    // Limpieza preventiva no bloqueante
  }

  // 2. Soporte de acceso corporativo por NIT
  let resolvedEmail = (identifier || '').trim();
  if (!resolvedEmail.includes('@')) {
    const cleanNit = resolvedEmail.replace(/\D/g, '');
    if (cleanNit.length >= 5) {
      resolvedEmail = `${cleanNit}@corp.motojat.com`;
    }
  }

  // 3. Autenticación con Supabase Auth
  const { data, error } = await client.auth.signInWithPassword({
    email: resolvedEmail,
    password: pass,
  });

  if (error || !data.user) {
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: formatAuthError(error),
    };
  }

  // 4. Consulta de perfil y rol autoritativo
  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .maybeSingle();

  if (profileError) {
    await client.auth.signOut({ scope: 'local' });
    return {
      success: false,
      user: null,
      role: null,
      profile: null,
      error: `Error al verificar los permisos del perfil: ${profileError.message}`,
    };
  }

  const role = profile?.role || data.user.user_metadata?.role || 'CLIENT_USER';

  return {
    success: true,
    user: data.user,
    role,
    profile: profile || null,
    error: null,
  };
}

async function runAuthValidationSuite() {
  console.log('========================================================================');
  console.log('JATapp — Validación del Flujo de Autenticación y Manejo de Errores');
  // Original: console.log('Ambiente: Supabase Cloud Staging (kttrzfwgccsukwkgogox)'); (referencia cosmética heredada; se muestra el hostname validado dinámicamente)
  console.log(`Ambiente: Supabase Cloud (${new URL(supabaseUrl).hostname})`);
  console.log('========================================================================\n');

  const client = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
    realtime: { transport: ws as any },
  });

  const results: Array<{ testId: string; description: string; status: 'PASS' | 'FAIL'; evidence: string }> = [];

  function record(testId: string, description: string, status: 'PASS' | 'FAIL', evidence: string) {
    results.push({ testId, description, status, evidence });
    const badge = status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    console.log(`${badge} [${testId}] ${description}\n   → ${evidence}\n`);
  }

  const ADMIN_EMAIL = 'admin_cap_qa@motojat.com';
  const DRIVER_EMAIL = 'driver_cap_qa@motojat.com';
  const VALID_PASS = 'TestPassword123!';
  const WRONG_PASS = 'WrongPassword999!';

  // PRUEBA 1: Login con contraseña incorrecta
  try {
    const res1 = await simulateLoginWithCredentials(client, ADMIN_EMAIL, WRONG_PASS);

    const isSuccessFalse = res1.success === false;
    const hasNullUser = res1.user === null;
    const hasFriendlyError =
      res1.error === 'Correo o contraseña incorrectos. Por favor verifique sus datos.';

    if (isSuccessFalse && hasNullUser && hasFriendlyError) {
      record('TEST-01', 'Login con contraseña incorrecta (manejo controlado sin excepción)', 'PASS',
        `Retorno: success=false, error="${res1.error}". Cero excepciones lanzadas.`);
    } else {
      record('TEST-01', 'Login con contraseña incorrecta', 'FAIL',
        `Respuesta inesperada: success=${res1.success}, error="${res1.error}"`);
    }
  } catch (err: any) {
    record('TEST-01', 'Login con contraseña incorrecta', 'FAIL',
      `Excepción no controlada lanzada: ${err.message}`);
  }

  // PRUEBA 2: Reintento inmediato con contraseña correcta
  try {
    const res2 = await simulateLoginWithCredentials(client, ADMIN_EMAIL, VALID_PASS);

    const isSuccessTrue = res2.success === true;
    const isErrorNull = res2.error === null;
    const isCorrectUser = res2.user?.email === ADMIN_EMAIL;
    const isCorrectRole = res2.role === 'ADMIN';

    if (isSuccessTrue && isErrorNull && isCorrectUser && isCorrectRole) {
      record('TEST-02', 'Reintento con contraseña correcta tras intento fallido', 'PASS',
        `Autenticación exitosa inmediata: User="${res2.user.email}", Rol="${res2.role}", error=${res2.error}.`);
    } else {
      record('TEST-02', 'Reintento con contraseña correcta tras intento fallido', 'FAIL',
        `Fallo al reintentar: success=${res2.success}, role=${res2.role}, error=${res2.error}`);
    }
  } catch (err: any) {
    record('TEST-02', 'Reintento con contraseña correcta tras intento fallido', 'FAIL',
      `Excepción no controlada: ${err.message}`);
  }

  // PRUEBA 3: Login incorrecto seguido de login con otro usuario diferente
  try {
    // 3a. Intento fallido con DRIVER y clave mala
    const failDriver = await simulateLoginWithCredentials(client, DRIVER_EMAIL, WRONG_PASS);
    // 3b. Login exitoso con ADMIN
    const successAdmin = await simulateLoginWithCredentials(client, ADMIN_EMAIL, VALID_PASS);

    const driverFailed = failDriver.success === false;
    const adminSucceeded = successAdmin.success === true;
    const adminEmailMatch = successAdmin.user?.email === ADMIN_EMAIL;
    const adminRoleMatch = successAdmin.role === 'ADMIN';

    if (driverFailed && adminSucceeded && adminEmailMatch && adminRoleMatch) {
      record('TEST-03', 'Login incorrecto seguido de login con otro usuario', 'PASS',
        `Fallo inicial controlado con ${DRIVER_EMAIL}. Siguiente login con ${ADMIN_EMAIL} autenticó correctamente con rol ${adminRoleMatch ? 'ADMIN' : 'OTRO'}.`);
    } else {
      record('TEST-03', 'Login incorrecto seguido de login con otro usuario', 'FAIL',
        `Inconsistencia: driverFailed=${driverFailed}, adminSucceeded=${adminSucceeded}, role=${successAdmin.role}`);
    }
  } catch (err: any) {
    record('TEST-03', 'Login incorrecto seguido de login con otro usuario', 'FAIL', err.message);
  }

  // PRUEBA 4: Login exitoso sin necesidad de F5 (verificación de higiene de estado y respuesta limpia)
  try {
    const res4 = await simulateLoginWithCredentials(client, DRIVER_EMAIL, VALID_PASS);

    if (res4.success === true && res4.error === null && res4.profile !== null) {
      record('TEST-04', 'Login exitoso con respuesta limpia (error=null, sin necesidad de F5)', 'PASS',
        `Objeto de resultado libre de errores residuales: success=true, error=null. Perfil recuperado: "${res4.profile.full_name}".`);
    } else {
      record('TEST-04', 'Login exitoso con respuesta limpia', 'FAIL',
        `error=${res4.error}, success=${res4.success}`);
    }
  } catch (err: any) {
    record('TEST-04', 'Login exitoso con respuesta limpia', 'FAIL', err.message);
  }

  // PRUEBA 5: Cierre de sesión y nuevo login con otro rol
  try {
    // 5a. Login como ADMIN
    const adminLogin = await simulateLoginWithCredentials(client, ADMIN_EMAIL, VALID_PASS);
    // 5b. Cierre de sesión
    await client.auth.signOut();
    const { data: sessionAfterLogout } = await client.auth.getSession();
    const isLoggedOut = !sessionAfterLogout?.session;

    // 5c. Login como DRIVER
    const driverLogin = await simulateLoginWithCredentials(client, DRIVER_EMAIL, VALID_PASS);

    if (
      adminLogin.role === 'ADMIN' &&
      isLoggedOut &&
      driverLogin.role === 'DRIVER' &&
      driverLogin.user?.email === DRIVER_EMAIL
    ) {
      record('TEST-05', 'Cierre de sesión y nuevo login con otro rol (ADMIN → SignOut → DRIVER)', 'PASS',
        `Transición validada: Sesión ADMIN cerrada exitosamente. Nueva sesión DRIVER activa para ${driverLogin.user.email} con rol BD: ${driverLogin.role}.`);
    } else {
      record('TEST-05', 'Cierre de sesión y nuevo login con otro rol', 'FAIL',
        `Inconsistencia en sesión: adminRole=${adminLogin.role}, isLoggedOut=${isLoggedOut}, driverRole=${driverLogin.role}`);
    }
  } catch (err: any) {
    record('TEST-05', 'Cierre de sesión y nuevo login con otro rol', 'FAIL', err.message);
  }

  // PRUEBA 6: Confirmación de que no se conserva una sesión anterior incorrectamente
  try {
    // 6a. Dejar sesión activa como ADMIN
    await simulateLoginWithCredentials(client, ADMIN_EMAIL, VALID_PASS);
    const { data: checkSession1 } = await client.auth.getSession();
    const hadSession = Boolean(checkSession1?.session);

    // 6b. Intentar login con otro usuario (DRIVER) pero con clave errónea
    const badLogin = await simulateLoginWithCredentials(client, DRIVER_EMAIL, WRONG_PASS);

    // 6c. Verificar que la sesión previa de ADMIN fue limpiada preventivamente y NO quedó activa
    const { data: checkSession2 } = await client.auth.getSession();
    const noLingeringSession = !checkSession2?.session;

    if (hadSession && badLogin.success === false && noLingeringSession) {
      record('TEST-06', 'No conservación de sesión anterior tras intento fallido de otra cuenta', 'PASS',
        'La sesión anterior de ADMIN fue invalidada preventivamente. El intento fallido no heredó ni retuvo tokens previos.');
    } else {
      record('TEST-06', 'No conservación de sesión anterior tras intento fallido de otra cuenta', 'FAIL',
        `Fuga de sesión detectada: hadSession=${hadSession}, badLoginSuccess=${badLogin.success}, noLingeringSession=${noLingeringSession}`);
    }
  } catch (err: any) {
    record('TEST-06', 'No conservación de sesión anterior', 'FAIL', err.message);
  }

  console.log('========================================================================');
  const passCount = results.filter((r) => r.status === 'PASS').length;
  console.log(`Resumen de Validaciones: ${passCount}/${results.length} PASS`);
  console.log('========================================================================');
}

runAuthValidationSuite().catch(console.error);
