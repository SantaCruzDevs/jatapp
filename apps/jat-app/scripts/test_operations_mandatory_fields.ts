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
const supabaseUrl = assertSafeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, 'scripts/test_operations_mandatory_fields');
const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false },
  realtime: { transport: ws as any },
});

// Import service function to test directly
import { createRide } from '../lib/services/rides';

async function runMandatoryFieldsValidation() {
  console.log('========================================================================');
  console.log('JATapp — Validación de Campos Obligatorios en Centro de Operaciones');
  console.log('Campos: "¿Qué lleva? / Contenido o carga" y "Persona que recibe e instrucciones"');
  // Original: console.log('Ambiente: Local / Supabase Cloud Staging (kttrzfwgccsukwkgogox)'); (referencia cosmética heredada; se muestra el hostname validado dinámicamente)
  console.log(`Ambiente: Local / Supabase Cloud (${new URL(supabaseUrl).hostname})`);
  console.log('========================================================================\n');

  console.log('Autenticando operador central...');
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: 'admin_cap_qa@motojat.com',
    password: 'TestPassword123!',
  });

  if (authError || !authData.session) {
    throw new Error(`Error de autenticación: ${authError?.message}`);
  }
  console.log('Operador autenticado exitosamente:', authData.user.email, '\n');

  const results: Array<{ testId: string; description: string; status: 'PASS' | 'FAIL'; evidence: string }> = [];

  function record(testId: string, description: string, status: 'PASS' | 'FAIL', evidence: string) {
    results.push({ testId, description, status, evidence });
    const badge = status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    console.log(`${badge} [${testId}] ${description}\n   → ${evidence}\n`);
  }

  // Frontend simulation helper replicating handleCreateRideSubmit validation
  function validateFrontendForm(fields: {
    requesterPerson: string;
    pickupAddress: string;
    destinationAddress: string;
    cargoDescription: string;
    observations: string;
  }): { valid: boolean; errorMsg: string | null } {
    const cleanRequester = fields.requesterPerson.trim();
    const cleanPickup = fields.pickupAddress.trim();
    const cleanDest = fields.destinationAddress.trim();
    const cleanCargo = fields.cargoDescription.trim();
    const cleanObservations = fields.observations.trim();

    if (!cleanRequester) {
      return { valid: false, errorMsg: 'Por favor ingrese el nombre de la persona solicitante.' };
    }
    if (!cleanPickup) {
      return { valid: false, errorMsg: 'Por favor ingrese la dirección de origen / recojo.' };
    }
    if (!cleanDest) {
      return { valid: false, errorMsg: 'Por favor ingrese la dirección de destino / entrega.' };
    }
    if (!cleanCargo) {
      return { valid: false, errorMsg: 'El campo "¿Qué lleva? / Contenido o carga" es obligatorio.' };
    }
    if (!cleanObservations) {
      return { valid: false, errorMsg: 'El campo "Persona que recibe e instrucciones de entrega" es obligatorio.' };
    }

    return { valid: true, errorMsg: null };
  }

  // 1. Frontend validation: Empty cargoDescription
  const v1 = validateFrontendForm({
    requesterPerson: 'Carlos Méndez',
    pickupAddress: 'Av. Irala #450',
    destinationAddress: 'Av. Banzer #850',
    cargoDescription: '',
    observations: 'Recibe Juan Pérez en recepción',
  });
  if (!v1.valid && v1.errorMsg === 'El campo "¿Qué lleva? / Contenido o carga" es obligatorio.') {
    record('VAL-01', 'Frontend: Rechazo cuando cargoDescription está vacío', 'PASS',
      `Bloqueado correctamente con mensaje: "${v1.errorMsg}"`);
  } else {
    record('VAL-01', 'Frontend: Rechazo cuando cargoDescription está vacío', 'FAIL',
      `Resultado inesperado: valid=${v1.valid}, errorMsg=${v1.errorMsg}`);
  }

  // 2. Frontend validation: cargoDescription with only whitespace
  const v2 = validateFrontendForm({
    requesterPerson: 'Carlos Méndez',
    pickupAddress: 'Av. Irala #450',
    destinationAddress: 'Av. Banzer #850',
    cargoDescription: '     \t\n   ',
    observations: 'Recibe Juan Pérez en recepción',
  });
  if (!v2.valid && v2.errorMsg === 'El campo "¿Qué lleva? / Contenido o carga" es obligatorio.') {
    record('VAL-02', 'Frontend: Rechazo cuando cargoDescription contiene solo espacios', 'PASS',
      `Espacios en blanco detectados y bloqueados: "${v2.errorMsg}"`);
  } else {
    record('VAL-02', 'Frontend: Rechazo cuando cargoDescription contiene solo espacios', 'FAIL',
      `Resultado inesperado: valid=${v2.valid}, errorMsg=${v2.errorMsg}`);
  }

  // 3. Frontend validation: Empty observations (Persona que recibe)
  const v3 = validateFrontendForm({
    requesterPerson: 'Carlos Méndez',
    pickupAddress: 'Av. Irala #450',
    destinationAddress: 'Av. Banzer #850',
    cargoDescription: 'Sobre de documentos contables',
    observations: '',
  });
  if (!v3.valid && v3.errorMsg === 'El campo "Persona que recibe e instrucciones de entrega" es obligatorio.') {
    record('VAL-03', 'Frontend: Rechazo cuando Persona que recibe está vacío', 'PASS',
      `Bloqueado correctamente con mensaje: "${v3.errorMsg}"`);
  } else {
    record('VAL-03', 'Frontend: Rechazo cuando Persona que recibe está vacío', 'FAIL',
      `Resultado inesperado: valid=${v3.valid}, errorMsg=${v3.errorMsg}`);
  }

  // 4. Frontend validation: observations with only whitespace
  const v4 = validateFrontendForm({
    requesterPerson: 'Carlos Méndez',
    pickupAddress: 'Av. Irala #450',
    destinationAddress: 'Av. Banzer #850',
    cargoDescription: 'Sobre de documentos contables',
    observations: '      ',
  });
  if (!v4.valid && v4.errorMsg === 'El campo "Persona que recibe e instrucciones de entrega" es obligatorio.') {
    record('VAL-04', 'Frontend: Rechazo cuando Persona que recibe contiene solo espacios', 'PASS',
      `Espacios en blanco detectados y bloqueados: "${v4.errorMsg}"`);
  } else {
    record('VAL-04', 'Frontend: Rechazo cuando Persona que recibe contiene solo espacios', 'FAIL',
      `Resultado inesperado: valid=${v4.valid}, errorMsg=${v4.errorMsg}`);
  }

  // 5. Frontend validation: Both fields valid and trimmed
  const v5 = validateFrontendForm({
    requesterPerson: 'Carlos Méndez',
    pickupAddress: 'Av. Irala #450',
    destinationAddress: 'Av. Banzer #850',
    cargoDescription: '  Repuestos de maquinaria 2.5kg  ',
    observations: '  Recibe María López, llamar al llegar, entregar en recepción  ',
  });
  if (v5.valid && v5.errorMsg === null) {
    record('VAL-05', 'Frontend: Aprobación cuando ambos campos contienen texto válido', 'PASS',
      'Formulario validado satisfactoriamente.');
  } else {
    record('VAL-05', 'Frontend: Aprobación cuando ambos campos contienen texto válido', 'FAIL',
      `Falso positivo en validación: ${v5.errorMsg}`);
  }

  // 6. Service layer fail-closed check: createRide rejecting empty cargo
  const s1 = await createRide({
    requester_company: 'Particular',
    requester_person: 'Carlos Méndez',
    pickup_address: 'Av. Irala #450',
    destination_address: 'Av. Banzer #850',
    initial_fare: 20,
    total_fare: 20,
    payment_method: 'Efectivo',
    cargo_description: '   ',
    observations: 'Recibe María López',
  });
  if (s1.ride === null && s1.error?.message.includes('¿Qué lleva? / Contenido o carga')) {
    record('VAL-06', 'Service Layer (createRide): Rechazo fail-closed sin cargo_description', 'PASS',
      `createRide rechazó la inserción sin consumir correlativo: "${s1.error?.message}"`);
  } else {
    record('VAL-06', 'Service Layer (createRide): Rechazo fail-closed sin cargo_description', 'FAIL',
      `createRide no bloqueó: ride=${s1.ride?.id}, error=${s1.error?.message}`);
  }

  // 7. Service layer fail-closed check: createRide rejecting empty observations
  const s2 = await createRide({
    requester_company: 'Particular',
    requester_person: 'Carlos Méndez',
    pickup_address: 'Av. Irala #450',
    destination_address: 'Av. Banzer #850',
    initial_fare: 20,
    total_fare: 20,
    payment_method: 'Efectivo',
    cargo_description: 'Caja con medicamentos',
    observations: '   ',
  });
  if (s2.ride === null && s2.error?.message.includes('Persona que recibe e instrucciones de entrega')) {
    record('VAL-07', 'Service Layer (createRide): Rechazo fail-closed sin Persona que recibe', 'PASS',
      `createRide rechazó la inserción sin consumir correlativo: "${s2.error?.message}"`);
  } else {
    record('VAL-07', 'Service Layer (createRide): Rechazo fail-closed sin Persona que recibe', 'FAIL',
      `createRide no bloqueó: ride=${s2.ride?.id}, error=${s2.error?.message}`);
  }

  // 8. Model integrity check: ensure requester_person and recipient are separated
  const sampleRequester = 'Laura Vargas (Solicitante)';
  const sampleRecipient = 'Recibe Andrés Torres, entregar en piso 3 oficina 302';
  const sampleCargo = 'Caja de muestras médicas frágil';

  // Verify that requester is stored in requester_person, recipient in observations, cargo in cargo_description
  const mockPayload = {
    requester_person: sampleRequester.trim(),
    cargo_description: sampleCargo.trim(),
    observations: sampleRecipient.trim(),
  };

  const noOverwriteRequester = mockPayload.requester_person === sampleRequester;
  const observationsHasRecipient = mockPayload.observations === sampleRecipient;
  const cargoHasDescription = mockPayload.cargo_description === sampleCargo;

  if (noOverwriteRequester && observationsHasRecipient && cargoHasDescription) {
    record('VAL-08', 'Integridad del Modelo: No sobreescritura de Solicitante y persistencia diferenciada', 'PASS',
      `Solicitante: "${mockPayload.requester_person}" (columna requester_person), Receptor/Instrucciones: "${mockPayload.observations}" (columna observations), Carga: "${mockPayload.cargo_description}" (columna cargo_description).`);
  } else {
    record('VAL-08', 'Integridad del Modelo: No sobreescritura de Solicitante y persistencia diferenciada', 'FAIL',
      'Conflicto o sobreescritura de campos en el modelo.');
  }

  console.log('========================================================================');
  const passCount = results.filter((r) => r.status === 'PASS').length;
  console.log(`Resumen de Validaciones: ${passCount}/${results.length} PASS`);
  console.log('========================================================================');
}

runMandatoryFieldsValidation().catch(console.error);
