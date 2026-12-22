import 'dart:typed_data';

const List<String> kBloodTypes = [
  'O+',
  'O-',
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
];

const int kMaxOnboardingPhotoBytes = 5 * 1024 * 1024; // 5 MB

const Set<String> kAllowedPhotoMimes = {
  'image/jpeg',
  'image/png',
  'image/webp',
};

enum OnboardingRequestStatus {
  none,
  draft,
  pending,
  inReview,
  approved,
  rejected,
  cancelled;

  static OnboardingRequestStatus fromApi(String? raw) {
    return switch (raw?.toUpperCase()) {
      'DRAFT' => OnboardingRequestStatus.draft,
      'PENDING' => OnboardingRequestStatus.pending,
      'IN_REVIEW' => OnboardingRequestStatus.inReview,
      'APPROVED' => OnboardingRequestStatus.approved,
      'REJECTED' => OnboardingRequestStatus.rejected,
      'CANCELLED' => OnboardingRequestStatus.cancelled,
      _ => OnboardingRequestStatus.none,
    };
  }
}

class DriverRegistrationRequest {
  const DriverRegistrationRequest({
    required this.id,
    required this.attemptNumber,
    required this.status,
    this.previousRequestId,
    this.fullName,
    this.nationalId,
    this.birthDate,
    this.phone,
    this.bloodType,
    this.driverPhotoPath,
    this.motoPhotoPath,
    this.hasDriverPhoto = false,
    this.hasMotoPhoto = false,
    this.motoBrand,
    this.motoModel,
    this.motoDisplacementCc,
    this.motoPlate,
    this.emergencyContactName,
    this.emergencyContactPhone,
    this.emergencyContactRelation,
    this.submittedAt,
    this.reviewedAt,
    this.rejectionReason,
    this.assignedMovilNumber,
  });

  final String id;
  final int attemptNumber;
  final String? previousRequestId;
  final OnboardingRequestStatus status;
  final String? fullName;
  final String? nationalId;
  final String? birthDate;
  final String? phone;
  final String? bloodType;
  final String? driverPhotoPath;
  final String? motoPhotoPath;
  final bool hasDriverPhoto;
  final bool hasMotoPhoto;
  final String? motoBrand;
  final String? motoModel;
  final int? motoDisplacementCc;
  final String? motoPlate;
  final String? emergencyContactName;
  final String? emergencyContactPhone;
  final String? emergencyContactRelation;
  final String? submittedAt;
  final String? reviewedAt;
  final String? rejectionReason;
  final int? assignedMovilNumber;

  factory DriverRegistrationRequest.fromJson(Map<String, dynamic> json) {
    final drvPath = json['driver_photo_path'] as String?;
    final motoPath = json['moto_photo_path'] as String?;
    return DriverRegistrationRequest(
      id: (json['id'] ?? '') as String,
      attemptNumber: (json['attempt_number'] as num?)?.toInt() ?? 1,
      previousRequestId: json['previous_request_id'] as String?,
      status: OnboardingRequestStatus.fromApi(json['status'] as String?),
      fullName: json['full_name'] as String?,
      nationalId: json['national_id'] as String?,
      birthDate: json['birth_date'] as String?,
      phone: json['phone'] as String?,
      bloodType: json['blood_type'] as String?,
      driverPhotoPath: drvPath,
      motoPhotoPath: motoPath,
      hasDriverPhoto:
          (json['has_driver_photo'] as bool?) ?? (drvPath != null && drvPath.isNotEmpty),
      hasMotoPhoto:
          (json['has_moto_photo'] as bool?) ?? (motoPath != null && motoPath.isNotEmpty),
      motoBrand: json['moto_brand'] as String?,
      motoModel: json['moto_model'] as String?,
      motoDisplacementCc: (json['moto_displacement_cc'] as num?)?.toInt(),
      motoPlate: json['moto_plate'] as String?,
      emergencyContactName: json['emergency_contact_name'] as String?,
      emergencyContactPhone: json['emergency_contact_phone'] as String?,
      emergencyContactRelation: json['emergency_contact_relation'] as String?,
      submittedAt: json['submitted_at'] as String?,
      reviewedAt: json['reviewed_at'] as String?,
      rejectionReason: json['rejection_reason'] as String?,
      assignedMovilNumber: (json['assigned_movil_number'] as num?)?.toInt(),
    );
  }
}

class DriverOnboardingStatus {
  const DriverOnboardingStatus({
    required this.eligible,
    required this.userId,
    required this.hasRequest,
    required this.canEditDraft,
    required this.canSubmit,
    required this.attemptCount,
    this.email,
    this.currentRequest,
  });

  final bool eligible;
  final String userId;
  final String? email;
  final bool hasRequest;
  final DriverRegistrationRequest? currentRequest;
  final bool canEditDraft;
  final bool canSubmit;
  final int attemptCount;

  factory DriverOnboardingStatus.fromJson(Map<String, dynamic> json) {
    final reqJson = json['currentRequest'];
    return DriverOnboardingStatus(
      eligible: (json['eligible'] as bool?) ?? false,
      userId: (json['userId'] ?? '') as String,
      email: json['email'] as String?,
      hasRequest: (json['hasRequest'] as bool?) ?? false,
      currentRequest: reqJson is Map<String, dynamic>
          ? DriverRegistrationRequest.fromJson(reqJson)
          : null,
      canEditDraft: (json['canEditDraft'] as bool?) ?? false,
      canSubmit: (json['canSubmit'] as bool?) ?? false,
      attemptCount: (json['attemptCount'] as num?)?.toInt() ?? 0,
    );
  }
}

class OnboardingUploadTicket {
  const OnboardingUploadTicket({
    required this.requestId,
    required this.kind,
    required this.path,
    required this.signedUrl,
    required this.token,
  });

  final String requestId;
  final String kind;
  final String path;
  final String signedUrl;
  final String token;

  factory OnboardingUploadTicket.fromJson(Map<String, dynamic> json) {
    return OnboardingUploadTicket(
      requestId: (json['requestId'] ?? '') as String,
      kind: (json['kind'] ?? '') as String,
      path: (json['path'] ?? '') as String,
      signedUrl: (json['signedUrl'] ?? '') as String,
      token: (json['token'] ?? '') as String,
    );
  }
}

class OnboardingValidator {
  static String? validateFullName(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 3 || v.length > 120) {
      return 'Ingrese su nombre completo (3 a 120 caracteres).';
    }
    return null;
  }

  static String? validateNationalId(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 5 || v.length > 20 || !RegExp(r'^[A-Za-z0-9-]+$').hasMatch(v)) {
      return 'CI inválido (5 a 20 caracteres alfanuméricos).';
    }
    return null;
  }

  static String? validateBirthDate(String? value) {
    final v = (value ?? '').trim();
    if (!RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(v)) {
      return 'Use el formato YYYY-MM-DD.';
    }
    final parsed = DateTime.tryParse('${v}T00:00:00Z');
    if (parsed == null) {
      return 'Fecha de nacimiento inválida.';
    }
    final now = DateTime.now().toUtc();
    final cutoff = DateTime.utc(now.year - 18, now.month, now.day);
    if (parsed.isAfter(cutoff)) {
      return 'Debe ser mayor de 18 años para registrarse.';
    }
    return null;
  }

  static String? validatePhone(String? value) {
    final digits = (value ?? '').replaceAll(RegExp(r'\D'), '');
    if (digits.length < 8 || digits.length > 15) {
      return 'Teléfono inválido (8 a 15 dígitos).';
    }
    return null;
  }

  static String? validateBloodType(String? value) {
    if (value == null || !kBloodTypes.contains(value)) {
      return 'Seleccione su grupo sanguíneo.';
    }
    return null;
  }

  static String? validateMotoBrand(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 2 || v.length > 50) {
      return 'Ingrese la marca de su motocicleta (2 a 50 caracteres).';
    }
    return null;
  }

  static String? validateMotoModel(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty || v.length > 50) {
      return 'Ingrese el modelo de su motocicleta (1 a 50 caracteres).';
    }
    return null;
  }

  static String? validateDisplacementCc(String? value) {
    final parsed = int.tryParse((value ?? '').trim());
    if (parsed == null || parsed < 50 || parsed > 2500) {
      return 'Cilindrada válida: entre 50 y 2500 cc.';
    }
    return null;
  }

  static String? validateMotoPlate(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 4 || v.length > 15) {
      return 'Placa inválida (4 a 15 caracteres).';
    }
    return null;
  }

  static String? validateEmergencyName(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 3 || v.length > 120) {
      return 'Ingrese el nombre del contacto de emergencia.';
    }
    return null;
  }

  static String? validateEmergencyPhone(String? value, String? personalPhone) {
    final err = validatePhone(value);
    if (err != null) return err;
    final pDigits = (personalPhone ?? '').replaceAll(RegExp(r'\D'), '');
    final eDigits = (value ?? '').replaceAll(RegExp(r'\D'), '');
    if (pDigits.isNotEmpty && eDigits == pDigits) {
      return 'El contacto de emergencia debe tener un teléfono distinto al suyo.';
    }
    return null;
  }

  static String? validateEmergencyRelation(String? value) {
    final v = (value ?? '').trim();
    if (v.length < 2 || v.length > 40) {
      return 'Indique el parentesco (ej. Madre, Cónyuge).';
    }
    return null;
  }

  static String? inferMimeFromPath(String fileNameOrPath) {
    final lower = fileNameOrPath.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return null;
  }

  static String? validateImageFile({
    required Uint8List bytes,
    required String? mimeType,
  }) {
    if (bytes.isEmpty) {
      return 'El archivo de imagen está vacío.';
    }
    if (bytes.length > kMaxOnboardingPhotoBytes) {
      return 'La imagen excede el máximo permitido de 5 MB.';
    }
    if (mimeType == null || !kAllowedPhotoMimes.contains(mimeType.toLowerCase())) {
      return 'Formato no permitido. Use JPEG, PNG o WEBP.';
    }
    return null;
  }
}
