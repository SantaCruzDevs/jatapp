import 'dart:convert';

import '../../../core/storage/secure_session_storage.dart';

class DriverProfileInfo {
  const DriverProfileInfo({
    required this.profileId,
    required this.fullName,
    required this.role,
    required this.isActive,
    required this.mustChangePassword,
    required this.driverId,
    required this.movilNumber,
    required this.driverStatus,
    this.avatarUrl,
    this.tokenValidAfter,
  });

  final String profileId;
  final String fullName;
  final String role;
  final bool isActive;
  final bool mustChangePassword;
  final String driverId;
  final int? movilNumber;
  final String driverStatus;
  final String? avatarUrl;
  final DateTime? tokenValidAfter;
}

enum CorporateRole {
  primaryAdmin,
  requester;

  static CorporateRole? tryParse(String? raw) {
    switch (raw?.trim().toUpperCase()) {
      case 'PRIMARY_ADMIN':
        return CorporateRole.primaryAdmin;
      case 'REQUESTER':
        return CorporateRole.requester;
      default:
        return null;
    }
  }

  String get label {
    switch (this) {
      case CorporateRole.primaryAdmin:
        return 'Administrador Principal';
      case CorporateRole.requester:
        return 'Solicitante';
    }
  }
}

class CorporateProfileInfo {
  const CorporateProfileInfo({
    required this.profileId,
    required this.fullName,
    required this.role,
    required this.isActive,
    required this.mustChangePassword,
    required this.companyId,
    required this.rootCompanyId,
    required this.companyName,
    required this.businessName,
    required this.corporateRole,
    required this.ticketAllowed,
    required this.favoriteDriversEnabled,
    this.nit,
    this.phone,
    this.contractWarning,
    this.tokenValidAfter,
  });

  final String profileId;
  final String fullName;
  final String role;
  final bool isActive;
  final bool mustChangePassword;
  final String companyId;
  final String rootCompanyId;
  final String companyName;
  final String businessName;
  final String? nit;
  final String? phone;
  final CorporateRole corporateRole;
  final bool ticketAllowed;
  final bool favoriteDriversEnabled;
  final String? contractWarning;
  final DateTime? tokenValidAfter;
}

sealed class AppSession {
  const AppSession();

  PersistedAuthTokens get tokens;
  String get profileId;
  String get fullName;
  String get role;
  bool get mustChangePassword;
  DateTime? get tokenValidAfter;
}

class DriverSession extends AppSession {
  const DriverSession({
    required this.tokens,
    required this.profile,
  });

  @override
  final PersistedAuthTokens tokens;
  final DriverProfileInfo profile;

  @override
  String get profileId => profile.profileId;

  @override
  String get fullName => profile.fullName;

  @override
  String get role => profile.role;

  @override
  bool get mustChangePassword => profile.mustChangePassword;

  @override
  DateTime? get tokenValidAfter => profile.tokenValidAfter;
}

class CorporateSession extends AppSession {
  const CorporateSession({
    required this.tokens,
    required this.profile,
  });

  @override
  final PersistedAuthTokens tokens;
  final CorporateProfileInfo profile;

  @override
  String get profileId => profile.profileId;

  @override
  String get fullName => profile.fullName;

  @override
  String get role => profile.role;

  @override
  bool get mustChangePassword => profile.mustChangePassword;

  @override
  DateTime? get tokenValidAfter => profile.tokenValidAfter;
}

enum AuthStatus {
  initial,
  loading,
  authenticated,
  authenticatedCorporate,
  mustChangePassword,
  onboarding,
  unauthenticated,
}

class AuthState {
  const AuthState({
    required this.status,
    this.session,
    this.corporateSession,
    this.onboardingTokens,
    this.errorMessage,
  });

  const AuthState.initial()
      : status = AuthStatus.initial,
        session = null,
        corporateSession = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.loading()
      : status = AuthStatus.loading,
        session = null,
        corporateSession = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.authenticated(DriverSession this.session)
      : status = AuthStatus.authenticated,
        corporateSession = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.authenticatedCorporate(CorporateSession this.corporateSession)
      : status = AuthStatus.authenticatedCorporate,
        session = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.mustChangePassword(DriverSession this.session)
      : status = AuthStatus.mustChangePassword,
        corporateSession = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.mustChangePasswordCorporate(
      CorporateSession this.corporateSession)
      : status = AuthStatus.mustChangePassword,
        session = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.onboarding(PersistedAuthTokens this.onboardingTokens)
      : status = AuthStatus.onboarding,
        session = null,
        corporateSession = null,
        errorMessage = null;

  const AuthState.unauthenticated({this.errorMessage})
      : status = AuthStatus.unauthenticated,
        session = null,
        corporateSession = null,
        onboardingTokens = null;

  final AuthStatus status;
  final DriverSession? session;
  final CorporateSession? corporateSession;
  final PersistedAuthTokens? onboardingTokens;
  final String? errorMessage;

  AppSession? get activeSession => corporateSession ?? session;

  PersistedAuthTokens? get activeTokens =>
      corporateSession?.tokens ?? session?.tokens ?? onboardingTokens;

  bool get isAuthenticated =>
      status == AuthStatus.authenticated ||
      status == AuthStatus.authenticatedCorporate;
}

/// Extrae `iat` (epoch seconds) de un JWT de Supabase Auth sin verificar firma
/// local (la firma la valida GoTrue/PostgreSQL; aquí se usa para corte fail-closed
/// frente a `profiles.token_valid_after`, igual que `require-active-user.ts`).
int? decodeJwtIatSeconds(String? jwt) {
  if (jwt == null || jwt.trim().isEmpty) return null;
  final parts = jwt.split('.');
  if (parts.length != 3) return null;
  try {
    final normalized = base64Url.normalize(parts[1]);
    final decoded = utf8.decode(base64Url.decode(normalized));
    final map = jsonDecode(decoded) as Map<String, dynamic>;
    final iat = map['iat'];
    if (iat is int) return iat;
    if (iat is num) return iat.toInt();
    return null;
  } catch (_) {
    return null;
  }
}

bool isJwtIssuedBeforeCutoff(String? accessToken, DateTime? tokenValidAfter) {
  if (tokenValidAfter == null) return false;
  final iat = decodeJwtIatSeconds(accessToken);
  if (iat == null) return true; // Fail-closed si falta iat
  final cutoffSeconds = tokenValidAfter.toUtc().millisecondsSinceEpoch ~/ 1000;
  return iat < cutoffSeconds;
}
