export const BLOOD_TYPES = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'] as const;
export const ALLOWED_ONBOARDING_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_ONBOARDING_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export type OnboardingBloodType = (typeof BLOOD_TYPES)[number];

export interface DriverDraftInput {
  full_name?: unknown;
  national_id?: unknown;
  birth_date?: unknown;
  phone?: unknown;
  blood_type?: unknown;
  moto_brand?: unknown;
  moto_model?: unknown;
  moto_displacement_cc?: unknown;
  moto_plate?: unknown;
  emergency_contact_name?: unknown;
  emergency_contact_phone?: unknown;
  emergency_contact_relation?: unknown;
}

function optTrimmedString(val: unknown): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function sanitizeDraftPayload(body: DriverDraftInput):
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string } {
  const data: Record<string, unknown> = {};

  const fullName = optTrimmedString(body.full_name);
  if (body.full_name !== undefined && typeof body.full_name !== 'string' && body.full_name !== null) {
    return { ok: false, error: 'El nombre completo debe ser texto.' };
  }
  if (fullName !== undefined) {
    if (fullName !== null && (fullName.length < 3 || fullName.length > 120)) {
      return { ok: false, error: 'El nombre completo debe tener entre 3 y 120 caracteres.' };
    }
    data.full_name = fullName;
  }

  const nationalId = optTrimmedString(body.national_id);
  if (body.national_id !== undefined && typeof body.national_id !== 'string' && body.national_id !== null) {
    return { ok: false, error: 'El número de documento (CI) debe ser texto.' };
  }
  if (nationalId !== undefined) {
    if (nationalId !== null && (nationalId.length < 5 || nationalId.length > 20 || !/^[A-Za-z0-9-]+$/.test(nationalId))) {
      return { ok: false, error: 'El CI debe tener entre 5 y 20 caracteres alfanuméricos.' };
    }
    data.national_id = nationalId ? nationalId.toUpperCase() : null;
  }

  const birthDate = optTrimmedString(body.birth_date);
  if (body.birth_date !== undefined && typeof body.birth_date !== 'string' && body.birth_date !== null) {
    return { ok: false, error: 'La fecha de nacimiento debe tener formato YYYY-MM-DD.' };
  }
  if (birthDate !== undefined) {
    if (birthDate !== null) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || Number.isNaN(Date.parse(birthDate))) {
        return { ok: false, error: 'Fecha de nacimiento inválida (use YYYY-MM-DD).' };
      }
      const parsed = new Date(`${birthDate}T00:00:00Z`);
      const now = new Date();
      const cutoff = new Date(Date.UTC(now.getUTCFullYear() - 18, now.getUTCMonth(), now.getUTCDate()));
      if (parsed > cutoff) {
        return { ok: false, error: 'El solicitante debe ser mayor de 18 años.' };
      }
    }
    data.birth_date = birthDate;
  }

  const phone = optTrimmedString(body.phone);
  if (body.phone !== undefined && typeof body.phone !== 'string' && body.phone !== null) {
    return { ok: false, error: 'El teléfono debe ser texto.' };
  }
  if (phone !== undefined) {
    if (phone !== null) {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 15) {
        return { ok: false, error: 'El teléfono personal debe contener entre 8 y 15 dígitos.' };
      }
    }
    data.phone = phone;
  }

  const bloodType = optTrimmedString(body.blood_type);
  if (body.blood_type !== undefined && typeof body.blood_type !== 'string' && body.blood_type !== null) {
    return { ok: false, error: 'Grupo sanguíneo inválido.' };
  }
  if (bloodType !== undefined) {
    if (bloodType !== null && !BLOOD_TYPES.includes(bloodType as OnboardingBloodType)) {
      return { ok: false, error: 'Grupo sanguíneo no permitido.' };
    }
    data.blood_type = bloodType;
  }

  const motoBrand = optTrimmedString(body.moto_brand);
  if (body.moto_brand !== undefined && typeof body.moto_brand !== 'string' && body.moto_brand !== null) {
    return { ok: false, error: 'La marca de motocicleta debe ser texto.' };
  }
  if (motoBrand !== undefined) {
    if (motoBrand !== null && (motoBrand.length < 2 || motoBrand.length > 50)) {
      return { ok: false, error: 'La marca debe tener entre 2 y 50 caracteres.' };
    }
    data.moto_brand = motoBrand;
  }

  const motoModel = optTrimmedString(body.moto_model);
  if (body.moto_model !== undefined && typeof body.moto_model !== 'string' && body.moto_model !== null) {
    return { ok: false, error: 'El modelo de motocicleta debe ser texto.' };
  }
  if (motoModel !== undefined) {
    if (motoModel !== null && (motoModel.length < 1 || motoModel.length > 50)) {
      return { ok: false, error: 'El modelo debe tener entre 1 y 50 caracteres.' };
    }
    data.moto_model = motoModel;
  }

  if (body.moto_displacement_cc !== undefined) {
    if (body.moto_displacement_cc === null || body.moto_displacement_cc === '') {
      data.moto_displacement_cc = null;
    } else {
      const cc = Number(body.moto_displacement_cc);
      if (!Number.isInteger(cc) || cc < 50 || cc > 2500) {
        return { ok: false, error: 'La cilindrada (cc) debe ser un entero entre 50 y 2500.' };
      }
      data.moto_displacement_cc = cc;
    }
  }

  const motoPlate = optTrimmedString(body.moto_plate);
  if (body.moto_plate !== undefined && typeof body.moto_plate !== 'string' && body.moto_plate !== null) {
    return { ok: false, error: 'La placa debe ser texto.' };
  }
  if (motoPlate !== undefined) {
    if (motoPlate !== null && (motoPlate.length < 4 || motoPlate.length > 15)) {
      return { ok: false, error: 'La placa debe tener entre 4 y 15 caracteres.' };
    }
    data.moto_plate = motoPlate ? motoPlate.toUpperCase() : null;
  }

  const emergName = optTrimmedString(body.emergency_contact_name);
  if (body.emergency_contact_name !== undefined && typeof body.emergency_contact_name !== 'string' && body.emergency_contact_name !== null) {
    return { ok: false, error: 'El nombre de contacto de emergencia debe ser texto.' };
  }
  if (emergName !== undefined) {
    if (emergName !== null && (emergName.length < 3 || emergName.length > 120)) {
      return { ok: false, error: 'El nombre de contacto de emergencia debe tener entre 3 y 120 caracteres.' };
    }
    data.emergency_contact_name = emergName;
  }

  const emergPhone = optTrimmedString(body.emergency_contact_phone);
  if (body.emergency_contact_phone !== undefined && typeof body.emergency_contact_phone !== 'string' && body.emergency_contact_phone !== null) {
    return { ok: false, error: 'El teléfono de emergencia debe ser texto.' };
  }
  if (emergPhone !== undefined) {
    if (emergPhone !== null) {
      const digits = emergPhone.replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 15) {
        return { ok: false, error: 'El teléfono de emergencia debe contener entre 8 y 15 dígitos.' };
      }
    }
    data.emergency_contact_phone = emergPhone;
  }

  const emergRel = optTrimmedString(body.emergency_contact_relation);
  if (body.emergency_contact_relation !== undefined && typeof body.emergency_contact_relation !== 'string' && body.emergency_contact_relation !== null) {
    return { ok: false, error: 'El parentesco debe ser texto.' };
  }
  if (emergRel !== undefined) {
    if (emergRel !== null && (emergRel.length < 2 || emergRel.length > 40)) {
      return { ok: false, error: 'El parentesco debe tener entre 2 y 40 caracteres.' };
    }
    data.emergency_contact_relation = emergRel;
  }

  return { ok: true, data };
}

export function mapOnboardingRpcError(msg: string): { status: number; error: string } {
  if (msg.includes('UNAUTHORIZED') || msg.includes('ONBOARDING_APPLICANT_NOT_ELIGIBLE') || msg.includes('APPLICANT_PROFILE_NOT_ELIGIBLE')) {
    return { status: 403, error: 'No autorizado para ejecutar esta operación.' };
  }
  if (msg.includes('FORBIDDEN_')) {
    return { status: 403, error: 'Su rol no tiene permisos para aprobar o rechazar solicitudes.' };
  }
  if (msg.includes('REQUEST_NOT_FOUND')) {
    return { status: 404, error: 'Solicitud de registro no encontrada.' };
  }
  if (msg.includes('REQUEST_NOT_IN_DRAFT') || msg.includes('REQUEST_NOT_APPROVABLE') || msg.includes('REQUEST_NOT_REJECTABLE')) {
    return { status: 409, error: 'La solicitud ya fue procesada o no se encuentra en un estado válido.' };
  }
  if (msg.includes('MOTO_PLATE_ALREADY_REGISTERED') || msg.includes('idx_drr_active_moto_plate')) {
    return { status: 409, error: 'La placa ingresada ya se encuentra registrada en otra solicitud o conductor activo.' };
  }
  if (msg.includes('idx_drr_active_national_id')) {
    return { status: 409, error: 'El documento de identidad (CI) ya se encuentra registrado en una solicitud activa o aprobada.' };
  }
  if (msg.includes('MOVIL_NUMBER_ALREADY_IN_USE')) {
    return { status: 409, error: 'El número de móvil seleccionado ya está asignado a otro conductor activo.' };
  }
  if (msg.includes('DRIVER_PROFILE_ALREADY_EXISTS')) {
    return { status: 409, error: 'El solicitante ya posee una ficha de conductor registrada.' };
  }
  if (msg.includes('DRIVER_PHOTO_MISSING_OR_INVALID') || msg.includes('MOTO_PHOTO_MISSING_OR_INVALID') || msg.includes('INVALID_PHOTO_PATHS')) {
    return { status: 422, error: 'Ambas fotografías válidas (conductor y motocicleta) deben estar cargadas antes de enviar.' };
  }
  if (msg.includes('INVALID_DRIVER_ZONE')) {
    return { status: 400, error: 'Debe seleccionar una zona operativa válida para aprobar el conductor.' };
  }
  if (msg.includes('INVALID_REJECTION_REASON')) {
    return { status: 400, error: 'El motivo de rechazo debe tener entre 10 y 500 caracteres.' };
  }
  if (msg.includes('INVALID_') || msg.includes('REQUEST_INCOMPLETE')) {
    return { status: 422, error: 'Faltan campos obligatorios o existen datos inválidos en la solicitud.' };
  }
  return { status: 500, error: 'Error interno al procesar la solicitud.' };
}
