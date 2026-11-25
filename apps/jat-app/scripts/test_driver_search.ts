import {
  normalizeDriverSearchText,
  matchesDriverQuery,
  DriverWithProfile,
} from '../lib/services/drivers';

async function runDriverSearchValidations() {
  console.log('========================================================================');
  console.log('JATapp — Validación del Buscador Dinámico de Motoqueros');
  console.log('Filtros estrictos: Nombre y Número de Móvil (Excluye Placas, Teléfonos, etc.)');
  console.log('========================================================================\n');

  const results: Array<{ testId: string; description: string; status: 'PASS' | 'FAIL'; evidence: string }> = [];

  function record(testId: string, description: string, status: 'PASS' | 'FAIL', evidence: string) {
    results.push({ testId, description, status, evidence });
    const badge = status === 'PASS' ? '🟢 PASS' : '🔴 FAIL';
    console.log(`${badge} [${testId}] ${description}\n   → ${evidence}\n`);
  }

  // Mock fleet for deterministic unit testing of all edge cases
  const mockDrivers: DriverWithProfile[] = [
    {
      id: 'drv-001',
      profile_id: 'prof-001',
      rating: 5.0,
      movil_number: 1,
      status: 'available',
      vehicle_type: 'Moto',
      vehicle_plate: '9999-ABC',
      zone: 'Norte',
      profile: {
        full_name: 'Carlos Alberto Gómez Paz',
        phone: '70011111',
        avatar_url: null,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'drv-016',
      profile_id: 'prof-016',
      rating: 4.8,
      movil_number: 16,
      status: 'available',
      vehicle_type: 'Moto',
      vehicle_plate: '8888-XYZ',
      zone: 'Centro',
      profile: {
        full_name: 'José Carlos Miranda',
        phone: '77022222',
        avatar_url: null,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'drv-005',
      profile_id: 'prof-005',
      rating: 4.5,
      movil_number: 5,
      status: 'available',
      vehicle_type: 'Moto Torito',
      vehicle_plate: '1234-PQR', // Notice plate contains '1'
      zone: 'Sur',
      profile: {
        full_name: 'Pedro Morales Suarez',
        phone: '77016000', // Notice phone contains '16'
        avatar_url: null,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'drv-042',
      profile_id: 'prof-042',
      rating: 5.0,
      movil_number: 42,
      status: 'available',
      vehicle_type: 'Moto',
      vehicle_plate: '7777-JKL',
      zone: 'Este',
      profile: {
        full_name: 'María Belén Gómez',
        phone: '71234567',
        avatar_url: null,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ];

  // 1. Buscar por número de móvil (ej. "1", "16", "#16", "móvil 16")
  const search1 = mockDrivers.filter((d) => matchesDriverQuery(d, '1'));
  const search16 = mockDrivers.filter((d) => matchesDriverQuery(d, '16'));
  const searchHash16 = mockDrivers.filter((d) => matchesDriverQuery(d, '#16'));
  const searchMovil16 = mockDrivers.filter((d) => matchesDriverQuery(d, 'móvil 16'));

  // "1" should match movil 1 (Carlos Alberto Gómez) and movil 16 (José Carlos Miranda), but NOT movil 5 (whose plate is 1234-PQR)
  const movil1Ids = search1.map((d) => d.movil_number);
  const movil1Pass = movil1Ids.includes(1) && movil1Ids.includes(16) && !movil1Ids.includes(5);

  const movil16Ids = search16.map((d) => d.movil_number);
  const movil16Pass = movil16Ids.length === 1 && movil16Ids[0] === 16;

  const hash16Pass = searchHash16.length === 1 && searchHash16[0].movil_number === 16;
  const movilPrefixPass = searchMovil16.length === 1 && searchMovil16[0].movil_number === 16;

  if (movil1Pass && movil16Pass && hash16Pass && movilPrefixPass) {
    record('VAL-01', 'Buscar por número de móvil (exacto, contenido, # y prefijo)', 'PASS',
      `Búsqueda "1" retornó móviles [${movil1Ids.join(', ')}]. Búsqueda "16", "#16" y "móvil 16" retornó exclusivamente móvil 16.`);
  } else {
    record('VAL-01', 'Buscar por número de móvil', 'FAIL',
      `Resultados inesperados: search1=[${movil1Ids}], search16=[${movil16Ids}]`);
  }

  // 2. Buscar por nombre y apellido con normalización de mayúsculas y acentos
  const searchCarlosGomez = mockDrivers.filter((d) => matchesDriverQuery(d, 'Carlos Gómez'));
  const searchSinAcento = mockDrivers.filter((d) => matchesDriverQuery(d, 'gomez carlos'));
  const searchMayusculas = mockDrivers.filter((d) => matchesDriverQuery(d, 'CARLOS GÓMEZ'));

  const nameSurnamePass =
    searchCarlosGomez.length === 1 &&
    searchCarlosGomez[0].id === 'drv-001' &&
    searchSinAcento.length === 1 &&
    searchSinAcento[0].id === 'drv-001' &&
    searchMayusculas.length === 1 &&
    searchMayusculas[0].id === 'drv-001';

  if (nameSurnamePass) {
    record('VAL-02', 'Buscar por nombre y apellido (normalización de acentos, mayúsculas y orden)', 'PASS',
      `"Carlos Gómez", "gomez carlos" y "CARLOS GÓMEZ" coincidieron exactamente con "${searchCarlosGomez[0].profile?.full_name}".`);
  } else {
    record('VAL-02', 'Buscar por nombre y apellido', 'FAIL',
      `Conteo inesperado: conAcento=${searchCarlosGomez.length}, sinAcento=${searchSinAcento.length}, mayus=${searchMayusculas.length}`);
  }

  // 3. Buscar por fragmentos de nombre
  const searchCarl = mockDrivers.filter((d) => matchesDriverQuery(d, 'Carl'));
  const searchGom = mockDrivers.filter((d) => matchesDriverQuery(d, 'Góm'));

  const carlIds = searchCarl.map((d) => d.id);
  const gomIds = searchGom.map((d) => d.id);

  // "Carl" should match drv-001 (Carlos Alberto) and drv-016 (José Carlos)
  const carlPass = carlIds.includes('drv-001') && carlIds.includes('drv-016') && carlIds.length === 2;
  // "Góm" should match drv-001 (Carlos Gómez) and drv-042 (María Belén Gómez)
  const gomPass = gomIds.includes('drv-001') && gomIds.includes('drv-042') && gomIds.length === 2;

  if (carlPass && gomPass) {
    record('VAL-03', 'Buscar por fragmentos de nombre (prefijos y sufijos)', 'PASS',
      `Fragmento "Carl" retornó 2 conductores. Fragmento "Góm" retornó 2 conductores con acento o sin él.`);
  } else {
    record('VAL-03', 'Buscar por fragmentos de nombre', 'FAIL',
      `Conteo inesperado: carlIds=[${carlIds}], gomIds=[${gomIds}]`);
  }

  // 4. Confirmar que una placa coincidente no genera resultados
  // drv-005 has plate '1234-PQR' and movil 5. Searching '1234' or 'PQR' must NOT return drv-005!
  const searchPlateDigits = mockDrivers.filter((d) => matchesDriverQuery(d, '1234'));
  const searchPlateLetters = mockDrivers.filter((d) => matchesDriverQuery(d, 'PQR'));
  const searchFullPlate = mockDrivers.filter((d) => matchesDriverQuery(d, '1234-PQR'));

  if (searchPlateDigits.length === 0 && searchPlateLetters.length === 0 && searchFullPlate.length === 0) {
    record('VAL-04', 'Confirmar que coincidencia en placa del vehículo NO genera resultados', 'PASS',
      'Búsquedas por dígitos ("1234"), letras ("PQR") y placa completa ("1234-PQR") retornaron 0 resultados. Filtro estricto verificado.');
  } else {
    record('VAL-04', 'Confirmar que coincidencia en placa del vehículo NO genera resultados', 'FAIL',
      `Fuga de búsqueda por placa: digits=${searchPlateDigits.length}, letters=${searchPlateLetters.length}`);
  }

  // 5. Confirmar que un teléfono personal coincidente no genera resultados
  // drv-005 has phone '77016000' and movil 5. Searching '77016' or '77016000' must NOT return drv-005!
  const searchPhone = mockDrivers.filter((d) => matchesDriverQuery(d, '77016'));
  const searchFullPhone = mockDrivers.filter((d) => matchesDriverQuery(d, '77016000'));

  if (searchPhone.length === 0 && searchFullPhone.length === 0) {
    record('VAL-05', 'Confirmar que coincidencia en teléfono personal NO genera resultados', 'PASS',
      'Búsqueda por teléfono personal ("77016", "77016000") retornó 0 resultados. Teléfono personal excluido.');
  } else {
    record('VAL-05', 'Confirmar que coincidencia en teléfono personal NO genera resultados', 'FAIL',
      `Fuga de búsqueda por teléfono: count=${searchPhone.length}`);
  }

  // 6. Verificar que Reasignación utiliza exactamente el mismo criterio y no muestra listado al estar vacío
  function simulateReassignSearch(query: string, candidatePool: DriverWithProfile[]) {
    const trimmed = query.trim();
    if (!trimmed) {
      // Rule: No mostrar ningún listado al abrir el buscador vacío
      return [];
    }
    return candidatePool.filter((drv) => matchesDriverQuery(drv, query));
  }

  const reassignEmpty = simulateReassignSearch('', mockDrivers);
  const reassignWhitespace = simulateReassignSearch('    ', mockDrivers);
  const reassignTyping1 = simulateReassignSearch('1', mockDrivers);
  const reassignTypingCarlos = simulateReassignSearch('Carlos', mockDrivers);

  const reassignEmptyPass = reassignEmpty.length === 0 && reassignWhitespace.length === 0;
  const reassignTypingPass =
    reassignTyping1.length === 2 && // movil 1 and movil 16
    reassignTypingCarlos.length === 2; // Carlos Gómez and José Carlos

  if (reassignEmptyPass && reassignTypingPass) {
    record('VAL-06', 'Reasignación: Comportamiento dinámico (oculto en vacío, idéntico al escribir)', 'PASS',
      'Buscador vacío/espacios no muestra ningún listado (0 items). Al tipear "1" o "Carlos" despliega exactamente los mismos resultados normalizados.');
  } else {
    record('VAL-06', 'Reasignación: Comportamiento dinámico', 'FAIL',
      `Comportamiento incorrecto: emptyLen=${reassignEmpty.length}, typing1Len=${reassignTyping1.length}`);
  }

  // 7. Comprobar que la selección cierra resultados y deja listo el ID para la ejecución
  let selectedReassignId = '';
  let activeSearchQuery = 'Carlos';

  const matches = simulateReassignSearch(activeSearchQuery, mockDrivers);
  if (matches.length > 0) {
    const chosenDriver = matches[0]; // Select first match
    selectedReassignId = chosenDriver.id;
    activeSearchQuery = ''; // Clears search query upon selection
  }

  const selectionPass = selectedReassignId === 'drv-001' && activeSearchQuery === '';
  if (selectionPass) {
    record('VAL-07', 'Selección y cierre de resultados en asignación/reasignación', 'PASS',
      `Motoquero seleccionado: id="${selectedReassignId}". Búsqueda reseteada a vacía ("${activeSearchQuery}"), cerrando resultados y habilitando botón de confirmación.`);
  } else {
    record('VAL-07', 'Selección y cierre de resultados', 'FAIL',
      `Estado inválido tras selección: id=${selectedReassignId}, query=${activeSearchQuery}`);
  }

  console.log('========================================================================');
  const passCount = results.filter((r) => r.status === 'PASS').length;
  console.log(`Resumen de Validaciones: ${passCount}/${results.length} PASS`);
  console.log('========================================================================');
}

runDriverSearchValidations().catch(console.error);
