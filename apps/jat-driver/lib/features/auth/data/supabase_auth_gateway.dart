import 'package:supabase_flutter/supabase_flutter.dart' as sb;

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../../core/storage/secure_session_storage.dart';
import '../domain/auth_gateway.dart';
import '../domain/driver_session.dart';

class OnboardingCandidateException implements Exception {
  const OnboardingCandidateException({
    required this.tokens,
    this.message = 'Cuenta elegible para verificación de onboarding.',
  });

  final PersistedAuthTokens tokens;
  final String message;

  @override
  String toString() => message;
}

class CorporateCandidateException implements Exception {
  const CorporateCandidateException({
    required this.tokens,
    required this.mustChangePassword,
    this.tokenValidAfter,
  });

  final PersistedAuthTokens tokens;
  final bool mustChangePassword;
  final DateTime? tokenValidAfter;
}

class _CorporateRoleDetected implements Exception {
  const _CorporateRoleDetected({
    required this.mustChangePassword,
    this.tokenValidAfter,
  });

  final bool mustChangePassword;
  final DateTime? tokenValidAfter;
}

class SupabaseAuthGateway implements AuthGateway {
  SupabaseAuthGateway(this._client);

  static const String googleOAuthRedirectUri =
      'bo.motojat.jatdriver://login-callback';

  final sb.SupabaseClient _client;

  @override
  Stream<AuthSessionEvent> get sessionEvents {
    return _client.auth.onAuthStateChange.map((data) {
      final session = data.session;
      return switch (data.event) {
        sb.AuthChangeEvent.signedIn when session != null => AuthSessionEvent(
            type: AuthSessionEventType.signedIn,
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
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

      final tokens = PersistedAuthTokens(
        accessToken: session.accessToken,
        refreshToken: session.refreshToken!,
        userId: user.id,
        expiresAtEpochSeconds: session.expiresAt,
      );

      final profile = await _validateActiveDriverAccountInternal(
        userId: user.id,
        accessToken: session.accessToken,
        signOutOnMissingProfile: false,
      );

      return DriverSession(
        tokens: tokens,
        profile: profile,
      );
    } on _CorporateRoleDetected catch (e) {
      final session = _client.auth.currentSession;
      if (session != null && session.refreshToken != null) {
        throw CorporateCandidateException(
          tokens: PersistedAuthTokens(
            accessToken: session.accessToken,
            refreshToken: session.refreshToken!,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
          mustChangePassword: e.mustChangePassword,
          tokenValidAfter: e.tokenValidAfter,
        );
      }
      throw const UnauthorizedRoleException();
    } on AccountInactiveException catch (e) {
      final session = _client.auth.currentSession;
      if (session != null && session.refreshToken != null) {
        throw OnboardingCandidateException(
          tokens: PersistedAuthTokens(
            accessToken: session.accessToken,
            refreshToken: session.refreshToken!,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
          message: e.message,
        );
      }
      rethrow;
    } catch (e) {
      if (e is AppException) rethrow;
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<bool> signInWithGoogle() async {
    try {
      return await _client.auth.signInWithOAuth(
        sb.OAuthProvider.google,
        redirectTo: googleOAuthRedirectUri,
        authScreenLaunchMode: sb.LaunchMode.externalApplication,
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

      final tokens = PersistedAuthTokens(
        accessToken: activeSession.accessToken,
        refreshToken: activeSession.refreshToken!,
        userId: activeSession.user.id,
        expiresAtEpochSeconds: activeSession.expiresAt,
      );

      final profile = await _validateActiveDriverAccountInternal(
        userId: activeSession.user.id,
        accessToken: activeSession.accessToken,
        signOutOnMissingProfile: false,
      );

      return DriverSession(
        tokens: tokens,
        profile: profile,
      );
    } on _CorporateRoleDetected catch (e) {
      final session = _client.auth.currentSession;
      if (session != null && session.refreshToken != null) {
        throw CorporateCandidateException(
          tokens: PersistedAuthTokens(
            accessToken: session.accessToken,
            refreshToken: session.refreshToken!,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
          mustChangePassword: e.mustChangePassword,
          tokenValidAfter: e.tokenValidAfter,
        );
      }
      throw const UnauthorizedRoleException();
    } on AccountInactiveException catch (e) {
      final session = _client.auth.currentSession;
      if (session != null && session.refreshToken != null) {
        throw OnboardingCandidateException(
          tokens: PersistedAuthTokens(
            accessToken: session.accessToken,
            refreshToken: session.refreshToken!,
            userId: session.user.id,
            expiresAtEpochSeconds: session.expiresAt,
          ),
          message: e.message,
        );
      }
      rethrow;
    } catch (e) {
      if (e is AppException) rethrow;
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) =>
      _validateActiveDriverAccountInternal(
        userId: userId,
        accessToken: accessToken,
        signOutOnMissingProfile: true,
      );

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) async {
    try {
      return await _validateActiveDriverAccountInternal(
        userId: tokens.userId,
        accessToken: tokens.accessToken,
        signOutOnMissingProfile: false,
      );
    } on _CorporateRoleDetected catch (e) {
      throw CorporateCandidateException(
        tokens: tokens,
        mustChangePassword: e.mustChangePassword,
        tokenValidAfter: e.tokenValidAfter,
      );
    } on AccountInactiveException catch (e) {
      throw OnboardingCandidateException(
        tokens: tokens,
        message: e.message,
      );
    }
  }

  Future<DriverProfileInfo> _validateActiveDriverAccountInternal({
    required String userId,
    required String accessToken,
    required bool signOutOnMissingProfile,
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
        if (signOutOnMissingProfile) {
          await _safeLocalSignOut();
        }
        throw const AccountInactiveException(
          'No se encontró un perfil válido para esta cuenta.',
        );
      }

      final isActive = profileRow['is_active'] as bool? ?? false;
      if (!isActive) {
        if (signOutOnMissingProfile) {
          await _safeLocalSignOut();
        }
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
      if (role == 'CLIENT_USER') {
        throw _CorporateRoleDetected(
          mustChangePassword:
              profileRow['must_change_password'] as bool? ?? false,
          tokenValidAfter: tokenValidAfter,
        );
      }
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
    } on _CorporateRoleDetected {
      rethrow;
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
