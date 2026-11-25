import { randomInt } from 'node:crypto';

/**
 * Alfabetos de caracteres para generación de contraseñas temporales de alta entropía.
 * Se excluyen deliberadamente caracteres ambiguos (0, O, o, 1, l, I) y símbolos
 * conflictivos con parseadores HTML/Shell para facilitar la lectura manual y copiado.
 */
const UPPERCASE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 24 caracteres (sin I, O)
const LOWERCASE_CHARS = 'abcdefghijkmnpqrstuvwxyz';  // 24 caracteres (sin l, o)
const DIGIT_CHARS = '23456789';                      // 8 caracteres (sin 0, 1)
const SYMBOL_CHARS = '!@#$%*-_+=';                  // 10 caracteres seguros

const ALL_SAFE_CHARS = UPPERCASE_CHARS + LOWERCASE_CHARS + DIGIT_CHARS + SYMBOL_CHARS;

export const DEFAULT_TEMP_PASSWORD_LENGTH = 14;

/**
 * Genera una contraseña temporal aleatoria criptográficamente segura.
 * Cumple con los requisitos de entropía (>80 bits) y composición obligatoria:
 * - Longitud exacta: 14 caracteres por defecto.
 * - Al menos 1 mayúscula, 1 minúscula, 1 número y 1 símbolo seguro.
 * - Utiliza node:crypto (randomInt), garantizando seguridad CSPRNG.
 * - NUNCA utiliza Math.random().
 */
export function generateSecureTemporaryPassword(length: number = DEFAULT_TEMP_PASSWORD_LENGTH): string {
  if (length < 10) {
    throw new Error('La longitud mínima permitida para contraseñas temporales es de 10 caracteres.');
  }

  // 1. Garantizar al menos un carácter de cada conjunto obligatorio
  const passwordChars: string[] = [
    UPPERCASE_CHARS[randomInt(UPPERCASE_CHARS.length)],
    LOWERCASE_CHARS[randomInt(LOWERCASE_CHARS.length)],
    DIGIT_CHARS[randomInt(DIGIT_CHARS.length)],
    SYMBOL_CHARS[randomInt(SYMBOL_CHARS.length)],
  ];

  // 2. Rellenar los caracteres restantes desde el conjunto completo seguro
  const remainingCount = length - passwordChars.length;
  for (let i = 0; i < remainingCount; i++) {
    passwordChars.push(ALL_SAFE_CHARS[randomInt(ALL_SAFE_CHARS.length)]);
  }

  // 3. Mezcla criptográfica (Fisher-Yates shuffle con CSPRNG)
  for (let i = passwordChars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const temp = passwordChars[i];
    passwordChars[i] = passwordChars[j];
    passwordChars[j] = temp;
  }

  return passwordChars.join('');
}

/**
 * Validador de complejidad para la nueva contraseña que el cliente debe establecer
 * en su primer inicio de sesión o al cambiarla.
 */
export function validatePasswordComplexity(password: string, forbiddenTerms: string[] = []): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (!password || password.length < 10) {
    errors.push('La contraseña debe tener al menos 10 caracteres.');
  }

  if (!/[A-Z]/.test(password)) {
    errors.push('Debe incluir al menos una letra mayúscula.');
  }

  if (!/[a-z]/.test(password)) {
    errors.push('Debe incluir al menos una letra minúscula.');
  }

  if (!/[0-9]/.test(password)) {
    errors.push('Debe incluir al menos un número.');
  }

  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) {
    errors.push('Debe incluir al menos un símbolo o carácter especial.');
  }

  // Comprobar términos prohibidos (ej: el NIT, nombre de empresa, contraseñas triviales)
  for (const term of forbiddenTerms) {
    if (term && term.trim().length >= 3 && password.toLowerCase().includes(term.trim().toLowerCase())) {
      errors.push(`La contraseña no puede contener datos corporativos identificables ("${term.trim()}").`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
