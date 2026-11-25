import { generateSecureTemporaryPassword, validatePasswordComplexity } from '../lib/utils/password-generator';

function runPasswordGeneratorTests() {
  console.log('=== INICIANDO PRUEBAS UNITARIAS: GENERADOR DE CONTRASEÑAS TEMPORALES ===\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  // TEST 1: Longitud exacta por defecto (14 caracteres)
  const pwd1 = generateSecureTemporaryPassword();
  assert(pwd1.length === 14, `Longitud por defecto es 14 caracteres (obtenido: ${pwd1.length})`);

  // TEST 2: Longitud personalizada
  const pwdCustom = generateSecureTemporaryPassword(18);
  assert(pwdCustom.length === 18, `Longitud personalizada es 18 caracteres (obtenido: ${pwdCustom.length})`);

  // TEST 3: Rechazo de longitud insuficiente (<10)
  try {
    generateSecureTemporaryPassword(8);
    assert(false, 'Debe arrojar error si la longitud es menor a 10');
  } catch (err: any) {
    assert(true, `Rechaza longitud insegura (<10): ${err.message}`);
  }

  // TEST 4: Composición obligatoria en una muestra grande (1,000 contraseñas)
  console.log('\n--- Probando 1,000 generaciones aleatorias ---');
  let allHaveUpper = true;
  let allHaveLower = true;
  let allHaveDigit = true;
  let allHaveSymbol = true;
  let allWithoutAmbiguous = true;
  const uniqueSet = new Set<string>();

  const ambiguousRegex = /[0Ool1I]/;

  for (let i = 0; i < 1000; i++) {
    const p = generateSecureTemporaryPassword();
    uniqueSet.add(p);

    if (!/[A-Z]/.test(p)) allHaveUpper = false;
    if (!/[a-z]/.test(p)) allHaveLower = false;
    if (!/[0-9]/.test(p)) allHaveDigit = false;
    if (!/[!@#$%*-_+=]/.test(p)) allHaveSymbol = false;
    if (ambiguousRegex.test(p)) allWithoutAmbiguous = false;
  }

  assert(allHaveUpper, 'El 100% de las contraseñas contiene al menos 1 mayúscula');
  assert(allHaveLower, 'El 100% de las contraseñas contiene al menos 1 minúscula');
  assert(allHaveDigit, 'El 100% de las contraseñas contiene al menos 1 dígito');
  assert(allHaveSymbol, 'El 100% de las contraseñas contiene al menos 1 símbolo permitido');
  assert(allWithoutAmbiguous, 'El 100% de las contraseñas excluye caracteres ambiguos (0, O, o, 1, l, I)');
  assert(uniqueSet.size === 1000, `Cero colisiones en 1,000 generaciones (100% únicas: ${uniqueSet.size}/1000)`);

  // TEST 5: Validador de complejidad
  console.log('\n--- Probando validador de complejidad ---');
  const validCheck = validatePasswordComplexity('MotoJAT#2026Secure', ['102030405']);
  assert(validCheck.valid, 'Contraseña compleja válida es aceptada');

  const invalidShort = validatePasswordComplexity('Ab1!');
  assert(!invalidShort.valid && invalidShort.errors.some(e => e.includes('10 caracteres')), 'Rechaza contraseña corta');

  const invalidNoSymbol = validatePasswordComplexity('PasswordSegura123');
  assert(!invalidNoSymbol.valid && invalidNoSymbol.errors.some(e => e.includes('símbolo')), 'Rechaza contraseña sin símbolos');

  const invalidForbiddenNIT = validatePasswordComplexity('ClaveSegura#102030405', ['102030405']);
  assert(!invalidForbiddenNIT.valid && invalidForbiddenNIT.errors.some(e => e.includes('datos corporativos')), 'Rechaza contraseña que contiene el NIT corporativo');

  console.log(`\n=== RESULTADO: ${passed} pasadas, ${failed} fallidas ===`);
  if (failed > 0) process.exit(1);
}

runPasswordGeneratorTests();
