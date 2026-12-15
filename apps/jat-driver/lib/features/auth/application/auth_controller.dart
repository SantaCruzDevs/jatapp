import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/config/env_config.dart';
import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../../core/storage/secure_session_storage.dart';
import '../data/bff_auth_service.dart';
import '../domain/auth_gateway.dart';
import '../domain/driver_session.dart';

final envConfigProvider = Provider<EnvConfig>((ref) {
  throw UnimplementedError('envConfigProvider must be overridden at bootstrap');
});

final secureStorageProvider = Provider<SecureSessionStorage>((ref) {
  throw UnimplementedError(
      'secureStorageProvider must be overridden at bootstrap');
});

final authGatewayProvider = Provider<AuthGateway>((ref) {
  throw UnimplementedError('authGatewayProvider must be overridden at bootstrap');
});

final bffAuthServiceProvider = Provider<BffAuthService>((ref) {
  return HttpBffAuthService(env: ref.watch(envConfigProvider));
});

final authControllerProvider =
    NotifierProvider<AuthController, AuthState>(AuthController.new);

class AuthController extends Notifier<AuthState> {
  StreamSubscription<AuthSessionEvent>? _subscription;

  AuthGateway get _gateway => ref.read(authGatewayProvider);
  BffAuthService get _bffAuth => ref.read(bffAuthServiceProvider);
  SecureSessionStorage get _storage => ref.read(secureStorageProvider);

  @override
  AuthState build() {
    _subscription?.cancel();
    _subscription = _gateway.sessionEvents.listen(_handleSessionEvent);
    ref.onDispose(() {
      _subscription?.cancel();
    });
    return const AuthState.initial();
  }

  Future<void> restoreSession() async {
    state = const AuthState.loading();
    try {
      final saved = await _storage.loadTokens();
      if (saved == null) {
        state = const AuthState.unauthenticated();
        return;
      }

      final session = await _gateway.restoreSession(
        refreshToken: saved.refreshToken,
      );
      if (session == null) {
        await _storage.clearAll();
        state = const AuthState.unauthenticated(
          errorMessage: 'Su sesión expiró. Inicie sesión nuevamente.',
        );
        return;
      }

      await _storage.saveTokens(session.tokens);
      state = session.profile.mustChangePassword
          ? AuthState.mustChangePassword(session)
          : AuthState.authenticated(session);
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      if (mapped is SessionRevokedException ||
          mapped is AccountInactiveException ||
          mapped is UnauthorizedRoleException ||
          mapped is DriverProfileMissingException ||
          mapped is AuthCredentialsException) {
        await _storage.clearAll();
        await _gateway.signOut();
      }
      state = AuthState.unauthenticated(errorMessage: mapped.message);
    }
  }

  Future<void> signIn({
    required String email,
    required String password,
  }) async {
    state = const AuthState.loading();
    try {
      final session = await _gateway.signInWithPassword(
        email: email,
        password: password,
      );
      await _storage.saveTokens(session.tokens);
      state = session.profile.mustChangePassword
          ? AuthState.mustChangePassword(session)
          : AuthState.authenticated(session);
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      await _storage.clearAll();
      state = AuthState.unauthenticated(errorMessage: mapped.message);
    }
  }

  Future<void> signOut({String? reason}) async {
    await _gateway.signOut();
    await _storage.clearAll();
    state = AuthState.unauthenticated(errorMessage: reason);
  }

  /// Completa el cambio obligatorio de contraseña mediante `/api/auth/force-password-change`
  /// con Bearer `access_token` (`D-055`) y actualiza la sesión en memoria + almacenamiento seguro.
  /// Retorna `null` si tuvo éxito o un mensaje de error si debe permanecer en pantalla.
  Future<String?> completeForcedPasswordChange({
    required String currentPassword,
    required String newPassword,
  }) async {
    final currentSession = state.session;
    if (currentSession == null) {
      await signOut(reason: 'Su sesión expiró. Inicie sesión nuevamente.');
      return 'Sesión no disponible.';
    }

    try {
      await _bffAuth.changeForcedPassword(
        accessToken: currentSession.tokens.accessToken,
        currentPassword: currentPassword,
        newPassword: newPassword,
      );

      final refreshed = await _gateway.restoreSession(
        refreshToken: currentSession.tokens.refreshToken,
      );

      if (refreshed == null) {
        await signOut(reason: 'Su sesión expiró. Inicie sesión nuevamente.');
        return 'Su sesión expiró.';
      }

      await _storage.saveTokens(refreshed.tokens);
      state = refreshed.profile.mustChangePassword
          ? AuthState.mustChangePassword(refreshed)
          : AuthState.authenticated(refreshed);
      return null;
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      if (mapped is SessionRevokedException ||
          mapped is AccountInactiveException ||
          mapped is UnauthorizedRoleException ||
          mapped is DriverProfileMissingException) {
        await signOut(reason: mapped.message);
      }
      return mapped.message;
    }
  }

  Future<void> _handleSessionEvent(AuthSessionEvent event) async {
    switch (event.type) {
      case AuthSessionEventType.signedOut:
      case AuthSessionEventType.sessionExpired:
        await _storage.clearAll();
        if (state.status != AuthStatus.unauthenticated) {
          state = const AuthState.unauthenticated(
            errorMessage: 'Su sesión finalizó. Inicie sesión nuevamente.',
          );
        }
      case AuthSessionEventType.tokenRefreshed:
        final access = event.accessToken;
        final refresh = event.refreshToken;
        final userId = event.userId;
        if (access != null && refresh != null && userId != null) {
          await _storage.saveTokens(
            PersistedAuthTokens(
              accessToken: access,
              refreshToken: refresh,
              userId: userId,
              expiresAtEpochSeconds: event.expiresAtEpochSeconds,
            ),
          );
          final current = state.session;
          if (current != null) {
            try {
              final validated = await _gateway.validateActiveDriverAccount(
                userId: userId,
                accessToken: access,
              );
              final updated = DriverSession(
                tokens: PersistedAuthTokens(
                  accessToken: access,
                  refreshToken: refresh,
                  userId: userId,
                  expiresAtEpochSeconds: event.expiresAtEpochSeconds,
                ),
                profile: validated,
              );
              state = validated.mustChangePassword
                  ? AuthState.mustChangePassword(updated)
                  : AuthState.authenticated(updated);
            } catch (e) {
              final mapped = ErrorMapper.map(e);
              await signOut(reason: mapped.message);
            }
          }
        }
    }
  }
}
