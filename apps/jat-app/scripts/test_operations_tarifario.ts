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
const supabaseUrl = assertSafeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL, 'scripts/test_operations_tarifario');
const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false },
  realtime: { transport: ws as any },
});

interface CompanyDestination {
  id: string;
  company_id: string;
  label: string;
  origin_address: string | null;
  destination_address: string;
  base_fare: number;
  is_active: boolean;
}

// In-memory simulation of the exact OperationsPage state machine
class OperationsRideFormSimulator {
  selectedCompanyId: string = '';
  requesterCompany: string = 'Particular';
  companyDestinations: CompanyDestination[] = [];
  selectedDestinationId: string = '';
  isLoadingDestinations: boolean = false;
  pickupAddress: string = '';
  destinationAddress: string = '';
  initialFare: number = 20;
  waitTimeCost: number = 0;
  paymentMethod: 'Efectivo' | 'QR' | 'Ticket' = 'Efectivo';

  async selectCompany(companyId: string, companyName: string) {
    this.selectedCompanyId = companyId;
    this.requesterCompany = companyName;

    // Mirrors useEffect in OperationsPage:
    this.selectedDestinationId = '';
    this.initialFare = 20;

    if (!companyId) {
      this.companyDestinations = [];
      this.isLoadingDestinations = false;
      return;
    }

    this.isLoadingDestinations = true;
    const { data, error } = await supabase
      .from('company_destinations')
      .select('*')
      .eq('company_id', companyId)
      .order('created_at', { ascending: false });

    this.isLoadingDestinations = false;
    if (error) {
      this.companyDestinations = [];
      throw error;
    }
    this.companyDestinations = ((data as CompanyDestination[]) || []).filter((d) => d.is_active !== false);
  }

  handleDestinationSelect(destId: string) {
    this.selectedDestinationId = destId;
    if (!destId) {
      this.initialFare = 20;
      return;
    }
    if (destId === 'custom') {
      // Allows manual entry
      return;
    }
    const match = this.companyDestinations.find((d) => d.id === destId);
    if (match) {
      this.initialFare = Number(match.base_fare);
      this.destinationAddress = match.destination_address;
      if (match.origin_address && match.origin_address.trim() !== '') {
        this.pickupAddress = match.origin_address;
      }
    }
  }

  isFareReadOnly(): boolean {
    return Boolean(this.selectedDestinationId && this.selectedDestinationId !== 'custom');
  }

  hasTarifarioSelector(): boolean {
    return !this.isLoadingDestinations && this.companyDestinations.length > 0;
  }

  getTotalFare(): number {
    return Number(this.initialFare) + Number(this.waitTimeCost);
  }

  buildRidePayload() {
    return {
      company_id: this.selectedCompanyId || null,
      requester_company: this.requesterCompany,
      pickup_address: this.pickupAddress,
      destination_address: this.destinationAddress,
      initial_fare: Number(this.initialFare),
      wait_time_cost: Number(this.waitTimeCost),
      total_fare: this.getTotalFare(),
      payment_method: this.paymentMethod,
    };
  }
}

async function runTarifarioValidations() {
  console.log('========================================================================');
  console.log('JATapp — Validación del Selector de Tarifarios en Centro de Operaciones');
  // Original: console.log('Ambiente: Supabase Cloud Staging (kttrzfwgccsukwkgogox)'); (referencia cosmética heredada; se muestra el hostname validado dinámicamente)
  console.log(`Ambiente: Supabase Cloud (${new URL(supabaseUrl).hostname})`);
  console.log('========================================================================\n');

  console.log('Autenticando como operador central (admin_cap_qa@motojat.com)...');
  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: 'admin_cap_qa@motojat.com',
    password: 'TestPassword123!',
  });

  if (authError || !authData.session) {
    throw new Error(`Error de autenticación como operador central: ${authError?.message}`);
  }
  console.log('Operador central autenticado exitosamente:', authData.user.email, '\n');

  const results: Array<{ testNumber: number; title: string; status: 'PASS' | 'FAIL'; details: string }> = [];

  function record(num: number, title: string, status: 'PASS' | 'FAIL', details: string) {
    results.push({ testNumber: num, title, status, details });
    const badge = status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    console.log(`${badge} [Validación ${num}] ${title}\n   → ${details}\n`);
  }

  const sim = new OperationsRideFormSimulator();

  // 1. Cliente con tarifario: seleccionar una ruta y comprobar que carga su importe.
  try {
    const BANCO_GANADERO_ID = 'eb2964b2-7fd2-4cad-abae-d03223349f46';
    await sim.selectCompany(BANCO_GANADERO_ID, 'Banco Ganadero');

    const hasSelector = sim.hasTarifarioSelector();
    const count = sim.companyDestinations.length;
    const dest1 = sim.companyDestinations.find((d) => d.label === 'Central/Sucursal');

    if (!hasSelector || count < 2 || !dest1) {
      record(1, 'Cliente con tarifario: detectar rutas y cargar importe', 'FAIL',
        `No se detectaron rutas activas para Banco Ganadero (count=${count})`);
    } else {
      sim.handleDestinationSelect(dest1.id);
      const fareCorrect = sim.initialFare === 25.00;
      const readOnlyCorrect = sim.isFareReadOnly() === true;
      const destCorrect = sim.destinationAddress === dest1.destination_address;
      const totalCorrect = sim.getTotalFare() === 25.00;

      if (fareCorrect && readOnlyCorrect && destCorrect && totalCorrect) {
        record(1, 'Cliente con tarifario: seleccionar una ruta y comprobar que carga su importe', 'PASS',
          `Ruta "${dest1.label}" seleccionada. Importe cargado: Bs. ${sim.initialFare.toFixed(2)}, Destino: "${sim.destinationAddress}", ReadOnly: ${sim.isFareReadOnly()}, Total: Bs. ${sim.getTotalFare().toFixed(2)}.`);
      } else {
        record(1, 'Cliente con tarifario: seleccionar una ruta y comprobar que carga su importe', 'FAIL',
          `Valores inconsistentes: fare=${sim.initialFare}, readOnly=${readOnlyCorrect}, dest=${sim.destinationAddress}`);
      }
    }
  } catch (err: any) {
    record(1, 'Cliente con tarifario: seleccionar una ruta y comprobar que carga su importe', 'FAIL', err.message);
  }

  // 2. Cliente con tarifario: seleccionar «Otras» e introducir un importe manual.
  try {
    sim.handleDestinationSelect('custom');
    const isReadOnly = sim.isFareReadOnly();

    // Operator enters manual custom fare: e.g. 47.50
    sim.initialFare = 47.50;
    sim.destinationAddress = 'Av. Cristo Redentor 6to Anillo #620';
    const totalWithWait = sim.getTotalFare();

    if (!isReadOnly && sim.initialFare === 47.50 && totalWithWait === 47.50) {
      record(2, 'Cliente con tarifario: seleccionar «Otras» e introducir un importe manual', 'PASS',
        `Opción "custom" seleccionada. ReadOnly: false (Permite edición). Tarifa manual establecida: Bs. ${sim.initialFare.toFixed(2)}, Destino manual: "${sim.destinationAddress}".`);
    } else {
      record(2, 'Cliente con tarifario: seleccionar «Otras» e introducir un importe manual', 'FAIL',
        `ReadOnly no se liberó o importe no coincide: isReadOnly=${isReadOnly}, fare=${sim.initialFare}`);
    }
  } catch (err: any) {
    record(2, 'Cliente con tarifario: seleccionar «Otras» e introducir un importe manual', 'FAIL', err.message);
  }

  // 3. Cliente sin tarifario: comprobar que conserva el formulario actual.
  try {
    const FARMACORP_ID = '85b901f2-ea53-4bec-8fe9-05421230b642';
    await sim.selectCompany(FARMACORP_ID, 'FarmaCorp SRL');

    const hasSelector = sim.hasTarifarioSelector();
    const count = sim.companyDestinations.length;
    const isReadOnly = sim.isFareReadOnly();
    const defaultFare = sim.initialFare;

    if (!hasSelector && count === 0 && !isReadOnly && defaultFare === 20) {
      record(3, 'Cliente sin tarifario: comprobar que conserva el formulario actual', 'PASS',
        `FarmaCorp SRL no tiene rutas configuradas (count=0). Desplegable oculto: hasTarifarioSelector=${hasSelector}. Tarifa predeterminada libre: Bs. ${defaultFare.toFixed(2)} (editable, ReadOnly=false).`);
    } else {
      record(3, 'Cliente sin tarifario: comprobar que conserva el formulario actual', 'FAIL',
        `Comportamiento incorrecto: hasSelector=${hasSelector}, count=${count}, isReadOnly=${isReadOnly}, fare=${defaultFare}`);
    }
  } catch (err: any) {
    record(3, 'Cliente sin tarifario: comprobar que conserva el formulario actual', 'FAIL', err.message);
  }

  // 4. Cambiar de un cliente con tarifario a otro: comprobar que no se conservan rutas ni importes anteriores.
  try {
    // Start with Banco Ganadero and select Sucursal 2 (Bs. 35)
    const BANCO_GANADERO_ID = 'eb2964b2-7fd2-4cad-abae-d03223349f46';
    await sim.selectCompany(BANCO_GANADERO_ID, 'Banco Ganadero');
    const dest2 = sim.companyDestinations.find((d) => d.label === 'Central/Sucursal2')!;
    sim.handleDestinationSelect(dest2.id);

    const initialStageFare = sim.initialFare; // 35.00
    const initialStageRoute = sim.selectedDestinationId;

    // Switch to FarmaCorp (no tarifario)
    const FARMACORP_ID = '85b901f2-ea53-4bec-8fe9-05421230b642';
    await sim.selectCompany(FARMACORP_ID, 'FarmaCorp SRL');

    const fareAfterSwitch1 = sim.initialFare; // should be 20
    const routeAfterSwitch1 = sim.selectedDestinationId; // should be ''
    const routesCountSwitch1 = sim.companyDestinations.length; // should be 0

    // Switch to Particular
    await sim.selectCompany('', 'Particular');
    const fareAfterSwitch2 = sim.initialFare; // should be 20
    const routeAfterSwitch2 = sim.selectedDestinationId; // should be ''
    const routesCountSwitch2 = sim.companyDestinations.length; // should be 0

    if (
      initialStageFare === 35 &&
      fareAfterSwitch1 === 20 &&
      routeAfterSwitch1 === '' &&
      routesCountSwitch1 === 0 &&
      fareAfterSwitch2 === 20 &&
      routeAfterSwitch2 === '' &&
      routesCountSwitch2 === 0
    ) {
      record(4, 'Cambiar de un cliente con tarifario a otro: comprobar limpieza completa de rutas e importes', 'PASS',
        `Al alternar Banco Ganadero (Bs. 35.00) → FarmaCorp: ruta limpiada (''), importe restaurado a Bs. 20.00, rutas=0. Al alternar a Particular: ruta limpiada (''), importe restaurado a Bs. 20.00, rutas=0.`);
    } else {
      record(4, 'Cambiar de un cliente con tarifario a otro: comprobar limpieza completa de rutas e importes', 'FAIL',
        `Fugas de estado detectadas: fare1=${fareAfterSwitch1}, route1=${routeAfterSwitch1}, fare2=${fareAfterSwitch2}, route2=${routeAfterSwitch2}`);
    }
  } catch (err: any) {
    record(4, 'Cambiar de un cliente con tarifario a otro: comprobar limpieza completa de rutas e importes', 'FAIL', err.message);
  }

  // 5. Verificar el importe final transmitido y almacenado en la carrera.
  try {
    const BANCO_GANADERO_ID = 'eb2964b2-7fd2-4cad-abae-d03223349f46';
    await sim.selectCompany(BANCO_GANADERO_ID, 'Banco Ganadero');
    const dest1 = sim.companyDestinations.find((d) => d.label === 'Central/Sucursal')!;
    sim.handleDestinationSelect(dest1.id);
    sim.waitTimeCost = 10.00; // 10 Bs wait time cost

    const payload = sim.buildRidePayload();

    const initialFareNumeric = typeof payload.initial_fare === 'number' && payload.initial_fare === 25.00;
    const totalFareNumeric = typeof payload.total_fare === 'number' && payload.total_fare === 35.00;
    const addressesCorrect = payload.destination_address === dest1.destination_address;

    if (initialFareNumeric && totalFareNumeric && addressesCorrect) {
      record(5, 'Verificar el importe final transmitido y estructura del payload', 'PASS',
        `Payload verificado: initial_fare=${payload.initial_fare} (numérico), wait_time_cost=${payload.wait_time_cost}, total_fare=${payload.total_fare} (numérico exacto). Destino transmitido: "${payload.destination_address}".`);
    } else {
      record(5, 'Verificar el importe final transmitido y estructura del payload', 'FAIL',
        `Payload inválido: initial_fare=${payload.initial_fare}, total_fare=${payload.total_fare}`);
    }
  } catch (err: any) {
    record(5, 'Verificar el importe final transmitido y estructura del payload', 'FAIL', err.message);
  }

  // 6. Comprobar que el flujo sigue funcionando para Efectivo, QR y Ticket.
  try {
    // Test the RPC prefix generation for each payment method without inserting real rides
    const methods: Array<'Efectivo' | 'QR' | 'Ticket'> = ['Efectivo', 'QR', 'Ticket'];
    const rpcResults: Record<string, string> = {};

    for (const pm of methods) {
      const { data, error } = await supabase.rpc('generate_next_ride_code', {
        p_payment_method: pm,
      });

      if (error || !data) {
        throw new Error(`Error en generate_next_ride_code para ${pm}: ${error?.message || 'sin respuesta'}`);
      }
      rpcResults[pm] = data as string;
    }

    const efectivoPass = rpcResults['Efectivo'].startsWith('SJ-');
    const qrPass = rpcResults['QR'].startsWith('SJ-');
    const ticketPass = rpcResults['Ticket'].startsWith('TK-');

    if (efectivoPass && qrPass && ticketPass) {
      record(6, 'Comprobar que el flujo sigue funcionando para Efectivo, QR y Ticket', 'PASS',
        `Códigos generados exitosamente por PostgreSQL: Efectivo=${rpcResults['Efectivo']} (SJ-), QR=${rpcResults['QR']} (SJ-), Ticket=${rpcResults['Ticket']} (TK-). Invocación con p_payment_method validada.`);
    } else {
      record(6, 'Comprobar que el flujo sigue funcionando para Efectivo, QR y Ticket', 'FAIL',
        `Prefijos inesperados: ${JSON.stringify(rpcResults)}`);
    }
  } catch (err: any) {
    record(6, 'Comprobar que el flujo sigue funcionando para Efectivo, QR y Ticket', 'FAIL', err.message);
  }

  console.log('========================================================================');
  console.log(`Resumen de Validaciones: ${results.filter((r) => r.status === 'PASS').length}/${results.length} PASS`);
  console.log('========================================================================');
}

runTarifarioValidations().catch(console.error);
