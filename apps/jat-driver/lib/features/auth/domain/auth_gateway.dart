import '../../../core/storage/secure_session_storage.dart';
import 'driver_session.dart';

enum AuthSessionEventType {
  signedIn,
  signedOut,
  tokenRefreshed,
  sessionExpired,
}

class AuthSessionEvent {
  const AuthSessionEvent({
    required this.type,
    this.accessToken,
    this.refreshToken,
    this.userId,
    this.expiresAtEpochSeconds,
  });

  final AuthSessionEventType type;
  final String? accessToken;
  final String? refreshToken;
  final String? userId;
  final int? expiresAtEpochSeconds;
}

/// Contrato desacoplado para autenticación sobre Supabase Auth (`D-055`).
abstract interface class AuthGateway {
  Stream<AuthSessionEvent> get sessionEvents;

  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  });

  Future<bool> signInWithGoogle();

  Future<DriverSession?> restoreSession({
    required String refreshToken,
  });

  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  });

  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  });

  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  });

  Future<void> signOut();
}
