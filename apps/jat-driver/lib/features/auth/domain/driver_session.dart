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

class DriverSession {
  const DriverSession({
    required this.tokens,
    required this.profile,
  });

  final PersistedAuthTokens tokens;
  final DriverProfileInfo profile;
}

enum AuthStatus {
  initial,
  loading,
  authenticated,
  mustChangePassword,
  onboarding,
  unauthenticated,
}

class AuthState {
  const AuthState({
    required this.status,
    this.session,
    this.onboardingTokens,
    this.errorMessage,
  });

  const AuthState.initial()
      : status = AuthStatus.initial,
        session = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.loading()
      : status = AuthStatus.loading,
        session = null,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.authenticated(DriverSession this.session)
      : status = AuthStatus.authenticated,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.mustChangePassword(DriverSession this.session)
      : status = AuthStatus.mustChangePassword,
        onboardingTokens = null,
        errorMessage = null;

  const AuthState.onboarding(PersistedAuthTokens this.onboardingTokens)
      : status = AuthStatus.onboarding,
        session = null,
        errorMessage = null;

  const AuthState.unauthenticated({this.errorMessage})
      : status = AuthStatus.unauthenticated,
        session = null,
        onboardingTokens = null;

  final AuthStatus status;
  final DriverSession? session;
  final PersistedAuthTokens? onboardingTokens;
  final String? errorMessage;

  bool get isAuthenticated => status == AuthStatus.authenticated;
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
