import 'package:supabase_flutter/supabase_flutter.dart' as sb;

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../../core/storage/secure_session_storage.dart';
import '../domain/auth_gateway.dart';
import '../domain/driver_session.dart';

class SupabaseAuthGateway implements AuthGateway {
  SupabaseAuthGateway(this._client);

  final sb.SupabaseClient _client;

  @override
  Stream<AuthSessionEvent> get sessionEvents {
    return _client.auth.onAuthStateChange.map((data) {
      final session = data.session;
      return switch (data.event) {
        sb.AuthChangeEvent.signedOut => const AuthSessionEvent(
            type: AuthSessionEventType.signedOut,
          ),
        sb.AuthChangeEvent.tokenRefreshed when session != null =>
          AuthSessionEvent(
            type: AuthSessionEventType.tokenRefreshed,
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
        _ when session == null => const AuthSessionEvent(
            type: AuthSessionEventType.sessionExpired,
          ),
        _ => AuthSessionEvent(
            type: AuthSessionEventType.tokenRefreshed,
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
      };
    });
  }

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    try {
      final response = await _client.auth.signInWithPassword(
        email: email.trim(),
        password: password,
      );
      final session = response.session;
      final user = response.user;
      if (session == null || user == null || session.refreshToken == null) {
        throw const AuthCredentialsException();
      }

      final profile = await validateActiveDriverAccount(
        userId: user.id,
        accessToken: session.accessToken,
      );

      return DriverSession(
        tokens: PersistedAuthTokens(
          accessToken: session.accessToken,
          refreshToken: session.refreshToken!,
          userId: user.id,
          expiresAtEpochSeconds: session.expiresAt,
        ),
        profile: profile,
      );
    } catch (e) {
      if (e is AppException) rethrow;
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverSession?> restoreSession({
    required String refreshToken,
  }) async {
    try {
      final current = _client.auth.currentSession;
      sb.Session? activeSession = current;

      if (activeSession == null || activeSession.isExpired) {
        final refreshed = await _client.auth.setSession(refreshToken);
        activeSession = refreshed.session;
      }

      if (activeSession == null || activeSession.refreshToken == null) {
        return null;
      }

      final profile = await validateActiveDriverAccount(
        userId: activeSession.user.id,
        accessToken: activeSession.accessToken,
      );

      return DriverSession(
        tokens: PersistedAuthTokens(
          accessToken: activeSession.accessToken,
          refreshToken: activeSession.refreshToken!,
          userId: activeSession.user.id,
          expiresAtEpochSeconds: activeSession.expiresAt,
        ),
        profile: profile,
      );
    } catch (e) {
      if (e is AppException) rethrow;
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async {
    try {
      final profileRow = await _client
          .from('profiles')
          .select(
            'id, full_name, role, avatar_url, is_active, must_change_password, token_valid_after',
          )
          .eq('id', userId)
          .maybeSingle();

      if (profileRow == null) {
        await _safeLocalSignOut();
        throw const AccountInactiveException(
          'No se encontró un perfil válido para esta cuenta.',
        );
      }

      final isActive = profileRow['is_active'] as bool? ?? false;
      if (!isActive) {
        await _safeLocalSignOut();
        throw const AccountInactiveException();
      }

      final rawValidAfter = profileRow['token_valid_after'] as String?;
      final tokenValidAfter =
          rawValidAfter != null ? DateTime.tryParse(rawValidAfter) : null;
      if (isJwtIssuedBeforeCutoff(accessToken, tokenValidAfter)) {
        await _safeLocalSignOut();
        throw const SessionRevokedException();
      }

      final role = (profileRow['role'] as String? ?? '').toUpperCase();
      if (role != 'DRIVER') {
        await _safeLocalSignOut();
        throw const UnauthorizedRoleException();
      }

      final driverRow = await _client
          .from('drivers')
          .select('id, movil_number, status')
          .eq('profile_id', userId)
          .maybeSingle();

      if (driverRow == null) {
        await _safeLocalSignOut();
        throw const DriverProfileMissingException();
      }

      final driverStatus = (driverRow['status'] as String? ?? 'offline');
      if (driverStatus == 'baja') {
        await _safeLocalSignOut();
        throw const AccountInactiveException(
          'Tu registro de motoquero se encuentra dado de baja.',
        );
      }

      return DriverProfileInfo(
        profileId: profileRow['id'] as String,
        fullName: (profileRow['full_name'] as String?) ?? 'Motoquero',
        role: role,
        isActive: isActive,
        mustChangePassword:
            profileRow['must_change_password'] as bool? ?? false,
        driverId: driverRow['id'] as String,
        movilNumber: driverRow['movil_number'] as int?,
        driverStatus: driverStatus,
        avatarUrl: profileRow['avatar_url'] as String?,
        tokenValidAfter: tokenValidAfter,
      );
    } catch (e) {
      if (e is AppException) rethrow;
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async {
    final email = _client.auth.currentUser?.email;
    if (email == null || email.trim().isEmpty) {
      throw const SessionRevokedException(
        'No se pudo identificar el correo del usuario. Inicie sesión nuevamente.',
      );
    }
    return signInWithPassword(email: email, password: newPassword);
  }

  @override
  Future<void> signOut() async {
    await _safeLocalSignOut();
  }

  Future<void> _safeLocalSignOut() async {
    try {
      await _client.auth
          .signOut(scope: sb.SignOutScope.local)
          .timeout(const Duration(seconds: 5));
    } catch (_) {
      // Ignorar errores de red al limpiar sesión local.
    }
  }
}
