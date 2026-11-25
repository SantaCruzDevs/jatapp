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
const supabaseUrl = assertSafeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, 'scripts/test_sec05_e2e_flow');
const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const TEST_RIDE_ID = 'e0000000-0000-0000-0000-000000000006';
const TEST_RIDE_CODE = 'TEST-SEC05-E2E';

async function runE2EValidation() {
  console.log('============================================================');
  console.log('JATapp — Validación E2E de SEC-05 en Supabase Cloud Staging');
  console.log('Carrera Sintética:', TEST_RIDE_CODE, `(${TEST_RIDE_ID})`);
  console.log('============================================================\n');

  const results: Array<{ testId: string; description: string; status: 'PASS' | 'FAIL'; evidence: string }> = [];

  function record(testId: string, description: string, status: 'PASS' | 'FAIL', evidence: string) {
    results.push({ testId, description, status, evidence });
    const icon = status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    console.log(`${icon} [${testId}] ${description} — ${evidence}`);
  }

  // 1. Auth Clients
  const driverClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
    realtime: { transport: ws as any },
  });
  const centralClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
    realtime: { transport: ws as any },
  });

  console.log('1. Autenticando identidades en Staging...');
  const { data: driverAuth, error: driverAuthErr } = await driverClient.auth.signInWithPassword({
    email: 'driver_cap_qa@motojat.com',
    password: 'TestPassword123!',
  });
  if (driverAuthErr || !driverAuth.session) {
    throw new Error(`Fallo autenticación chofer: ${driverAuthErr?.message}`);
  }
  console.log('   Chofer autenticado exitosamente:', driverAuth.user.email, `(id: ${driverAuth.user.id})`);

  const { data: centralAuth, error: centralAuthErr } = await centralClient.auth.signInWithPassword({
    email: 'admin_cap_qa@motojat.com',
    password: 'TestPassword123!',
  });
  if (centralAuthErr || !centralAuth.session) {
    throw new Error(`Fallo autenticación Central: ${centralAuthErr?.message}`);
  }
  console.log('   Central autenticado exitosamente:', centralAuth.user.email, `(id: ${centralAuth.user.id})\n`);

  // 2. Inicio de Carrera por Motoquero
  console.log('2. Iniciando carrera sintética asignada...');
  const { data: startData, error: startErr } = await driverClient.rpc('update_ride_status_atomic', {
    p_ride_id: TEST_RIDE_ID,
    p_new_status: 'ontheway',
    p_payment_method: 'Efectivo',
    p_reason: 'Inicio de carrera E2E TEST-SEC05-E2E',
  });

  if (startErr || (startData as any)?.success === false) {
    record('E2E-01', 'Inicio de carrera por motoquero vía update_ride_status_atomic', 'FAIL', startErr?.message || (startData as any)?.error);
  } else {
    record('E2E-01', 'Inicio de carrera por motoquero vía update_ride_status_atomic', 'PASS', `Transición exitosa a ontheway. Mensaje: ${(startData as any)?.message}`);
  }

  // 3. Solicitud de Sobrecargo por Motoquero
  console.log('\n3. Solicitando sobrecargo desde la cuenta del motoquero...');
  const { data: surchargeData, error: surchargeErr } = await driverClient.rpc('request_ride_surcharge_atomic', {
    p_ride_id: TEST_RIDE_ID,
    p_amount: 15.00,
    p_reason: 'Tiempo de espera en recepción 25 min TEST-SEC05-E2E',
  });

  if (surchargeErr || (surchargeData as any)?.success === false) {
    record('E2E-02', 'Solicitud de sobrecargo desde cuenta del motoquero vía RPC', 'FAIL', surchargeErr?.message || (surchargeData as any)?.error);
  } else {
    record('E2E-02', 'Solicitud de sobrecargo desde cuenta del motoquero vía RPC', 'PASS', `Sobrecargo registrado en pending: Bs. ${(surchargeData as any)?.surcharge_amount}`);
  }

  // 4. Visualización de Solicitud en Central
  console.log('\n4. Visualizando solicitud de sobrecargo en panel de Central...');
  const { data: centralRide, error: centralFetchErr } = await centralClient
    .from('rides')
    .select('id, ride_code, status, total_fare, surcharge_amount, surcharge_reason, surcharge_status')
    .eq('id', TEST_RIDE_ID)
    .single();

  if (centralFetchErr || !centralRide) {
    record('E2E-03', 'Visualización de solicitud de sobrecargo en Central', 'FAIL', centralFetchErr?.message || 'Carrera no encontrada');
  } else if (
    centralRide.surcharge_status === 'pending' &&
    Number(centralRide.surcharge_amount) === 15.00 &&
    centralRide.surcharge_reason === 'Tiempo de espera en recepción 25 min TEST-SEC05-E2E'
  ) {
    record('E2E-03', 'Visualización de solicitud de sobrecargo en Central', 'PASS', `Central visualiza pending: Bs. ${centralRide.surcharge_amount} — Motivo: "${centralRide.surcharge_reason}"`);
  } else {
    record('E2E-03', 'Visualización de solicitud de sobrecargo en Central', 'FAIL', `Valores no coinciden: status=${centralRide.surcharge_status}, amount=${centralRide.surcharge_amount}`);
  }

  // 5. Rechazo del Sobrecargo desde Central
  console.log('\n5. Rechazando sobrecargo desde panel de Central...');
  // Central updates rides (allowed by RLS rides_update_policy for Central roles)
  const { error: rejectErr } = await centralClient
    .from('rides')
    .update({
      surcharge_status: 'rejected',
      total_fare: 25.00, // Tarifa base intacta
      updated_at: new Date().toISOString(),
    })
    .eq('id', TEST_RIDE_ID);

  if (rejectErr) {
    record('E2E-04', 'Rechazo del sobrecargo desde Central (UPDATE permitido por RLS)', 'FAIL', rejectErr.message);
  } else {
    // Inserta evento en timeline de rechazo
    const { error: timelineErr } = await centralClient.from('ride_timeline').insert({
      ride_id: TEST_RIDE_ID,
      status_from: 'ontheway',
      status_to: 'ontheway',
      event_title: 'Sobrecargo Rechazado',
      event_description: 'Sobrecargo RECHAZADO por el operador. Tarifa autorizada se mantiene en Bs. 25.00.',
      actor_id: centralAuth.user.id,
    });

    if (timelineErr) {
      record('E2E-04', 'Rechazo del sobrecargo desde Central (UPDATE permitido por RLS)', 'FAIL', `Error en timeline: ${timelineErr.message}`);
    } else {
      record('E2E-04', 'Rechazo del sobrecargo desde Central (UPDATE permitido por RLS)', 'PASS', 'Sobrecargo actualizado a rejected y evento registrado por Central');
    }
  }

  // 6. Confirmación de Recepción de Rechazo por el Motoquero y Finalización con Tarifa Base
  console.log('\n6. Motoquero recibe rechazo y finaliza carrera con tarifa base...');
  const { data: driverRideAfterReject, error: driverFetchErr } = await driverClient
    .from('rides')
    .select('id, ride_code, status, total_fare, surcharge_status')
    .eq('id', TEST_RIDE_ID)
    .single();

  if (driverFetchErr || !driverRideAfterReject) {
    record('E2E-05', 'Recepción de rechazo por el motoquero', 'FAIL', driverFetchErr?.message || 'No se pudo leer la carrera');
  } else if (driverRideAfterReject.surcharge_status === 'rejected' && Number(driverRideAfterReject.total_fare) === 25.00) {
    record('E2E-05', 'Recepción de rechazo por el motoquero', 'PASS', `Estado rejected recibido. Tarifa se mantiene en Bs. ${driverRideAfterReject.total_fare}`);
  } else {
    record('E2E-05', 'Recepción de rechazo por el motoquero', 'FAIL', `Valores: status=${driverRideAfterReject.surcharge_status}, total_fare=${driverRideAfterReject.total_fare}`);
  }

  // Motoquero finaliza la carrera vía update_ride_status_atomic
  const { data: completeData, error: completeErr } = await driverClient.rpc('update_ride_status_atomic', {
    p_ride_id: TEST_RIDE_ID,
    p_new_status: 'completed',
    p_payment_method: 'Efectivo',
    p_reason: 'Carrera finalizada tras rechazo de sobrecargo TEST-SEC05-E2E',
  });

  if (completeErr || (completeData as any)?.success === false) {
    record('E2E-06', 'Finalización de carrera por motoquero tras rechazo de sobrecargo', 'FAIL', completeErr?.message || (completeData as any)?.error);
  } else {
    record('E2E-06', 'Finalización de carrera por motoquero tras rechazo de sobrecargo', 'PASS', `Carrera completada exitosamente. Código: ${(completeData as any)?.ride_code}`);
  }

  // 7. Verificación de Auditoría en Timeline y Ausencia de Duplicados
  console.log('\n7. Verificando eventos de auditoría en ride_timeline...');
  const { data: timelineEvents, error: timelineQueryErr } = await driverClient
    .from('ride_timeline')
    .select('id, event_title, event_description, status_from, status_to, created_at')
    .eq('ride_id', TEST_RIDE_ID)
    .order('created_at', { ascending: true });

  if (timelineQueryErr || !timelineEvents) {
    record('E2E-07', 'Verificación de eventos de auditoría en ride_timeline', 'FAIL', timelineQueryErr?.message || 'No se pudieron consultar eventos');
  } else {
    const titles = timelineEvents.map((e) => e.event_title);
    console.log('   Eventos en timeline:', JSON.stringify(titles));
    const hasOntheway = titles.includes('En Camino / En Curso');
    const hasSurchargeReq = titles.includes('Sobrecargo Solicitado');
    const hasSurchargeRej = titles.includes('Sobrecargo Rechazado');
    const hasCompleted = titles.includes('Servicio Completado — Motoquero');
    const countReq = titles.filter((t) => t === 'Sobrecargo Solicitado').length;

    if (hasOntheway && hasSurchargeReq && hasSurchargeRej && hasCompleted && countReq === 1 && timelineEvents.length === 4) {
      record('E2E-07', 'Verificación de eventos de auditoría en ride_timeline', 'PASS', `Exactamente 4 eventos secuenciales sin duplicados: [${titles.join(' -> ')}]`);
    } else {
      record('E2E-07', 'Verificación de eventos de auditoría en ride_timeline', 'FAIL', `Eventos inesperados (total ${timelineEvents.length}): ${titles.join(', ')}`);
    }
  }

  console.log('\n============================================================');
  console.log('RESUMEN DE RESULTADOS E2E:');
  console.log('============================================================');
  console.log(JSON.stringify(results, null, 2));

  return results;
}

runE2EValidation().catch((err) => {
  console.error('ERROR FATAL EN E2E:', err);
  process.exit(1);
});
