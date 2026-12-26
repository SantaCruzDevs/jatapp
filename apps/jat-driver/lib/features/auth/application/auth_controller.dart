import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/config/env_config.dart';
import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../../core/storage/secure_session_storage.dart';
import '../../corporate/data/corporate_bff_service.dart';
import '../../corporate/data/pending_invitation_store.dart';
import '../../notifications/application/notification_controller.dart';
import '../../onboarding/application/onboarding_controller.dart';
import '../../onboarding/data/onboarding_bff_service.dart';
import '../data/bff_auth_service.dart';
import '../data/supabase_auth_gateway.dart';
import '../domain/auth_gateway.dart';
import '../domain/driver_session.dart';

final envConfigProvider = Provider<EnvConfig>((ref) {
  throw UnimplementedError('envConfigProvider must be overridden at bootstrap');
});

final secureKeyStoreProvider = Provider<SecureKeyValueStore>((ref) {
  return FlutterSecureKeyValueStore();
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

final corporateBffServiceProvider = Provider<CorporateBffService>((ref) {
  return HttpCorporateBffService(env: ref.watch(envConfigProvider));
});

final pendingInvitationStoreProvider = Provider<PendingInvitationStore>((ref) {
  return PendingInvitationStore(ref.watch(secureKeyStoreProvider));
});

final authControllerProvider =
    NotifierProvider<AuthController, AuthState>(AuthController.new);

class AuthController extends Notifier<AuthState> {
  StreamSubscription<AuthSessionEvent>? _subscription;
  bool _isSigningOut = false;
  bool _isManualSignIn = false;
  bool _isRestoringSession = false;
  bool _isProcessingSignedIn = false;

  AuthGateway get _gateway => ref.read(authGatewayProvider);
  BffAuthService get _bffAuth => ref.read(bffAuthServiceProvider);
  CorporateBffService get _corporateBff => ref.read(corporateBffServiceProvider);
  PendingInvitationStore get _pendingInvites =>
      ref.read(pendingInvitationStoreProvider);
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
    if (_isRestoringSession || _isManualSignIn || _isSigningOut) return;
    _isRestoringSession = true;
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
      if (session.profile.mustChangePassword) {
        state = AuthState.mustChangePassword(session);
      } else {
        state = AuthState.authenticated(session);
        unawaited(
          ref
              .read(notificationControllerProvider.notifier)
              .syncForAuthenticatedSession(session),
        );
      }
    } on CorporateCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        mustChangePassword: e.mustChangePassword,
        tokenValidAfter: e.tokenValidAfter,
        fromInactiveCandidate: false,
      );
    } on OnboardingCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        fromInactiveCandidate: true,
        fallbackMessage: e.message,
      );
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
    } finally {
      _isRestoringSession = false;
    }
  }

  Future<void> signIn({
    required String email,
    required String password,
  }) async {
    _isManualSignIn = true;
    state = const AuthState.loading();
    try {
      final session = await _gateway.signInWithPassword(
        email: email,
        password: password,
      );
      await _storage.saveTokens(session.tokens);
      if (session.profile.mustChangePassword) {
        state = AuthState.mustChangePassword(session);
      } else {
        state = AuthState.authenticated(session);
        unawaited(
          ref
              .read(notificationControllerProvider.notifier)
              .syncForAuthenticatedSession(session),
        );
      }
    } on CorporateCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        mustChangePassword: e.mustChangePassword,
        tokenValidAfter: e.tokenValidAfter,
        fromInactiveCandidate: false,
      );
    } on OnboardingCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        fromInactiveCandidate: true,
        fallbackMessage: e.message,
      );
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      await _storage.clearAll();
      state = AuthState.unauthenticated(errorMessage: mapped.message);
    } finally {
      _isManualSignIn = false;
    }
  }

  Future<bool> signInWithGoogle() async {
    try {
      final launched = await _gateway.signInWithGoogle();
      if (!launched) {
        state = const AuthState.unauthenticated(
          errorMessage: 'No se pudo iniciar el flujo de Google OAuth.',
        );
      }
      return launched;
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      state = AuthState.unauthenticated(errorMessage: mapped.message);
      return false;
    }
  }

  Future<void> handleIncomingInvitationLink(String rawLink) async {
    final uri = Uri.tryParse(rawLink.trim());
    if (uri == null) return;
    final token = PendingInvitationStore.extractTokenFromUri(uri);
    if (token == null) return;

    await _pendingInvites.saveToken(token);

    if (state.status == AuthStatus.authenticated) {
      await _pendingInvites.clear();
      return;
    }

    final activeTokens = state.activeTokens;
    if (activeTokens != null &&
        (state.status == AuthStatus.authenticatedCorporate ||
            state.status == AuthStatus.onboarding)) {
      await _resolveCorporateOrInvitation(
        activeTokens,
        fromInactiveCandidate: state.status == AuthStatus.onboarding,
      );
    }
  }

  Future<void> _resolveCorporateOrInvitation(
    PersistedAuthTokens tokens, {
    bool mustChangePassword = false,
    DateTime? tokenValidAfter,
    required bool fromInactiveCandidate,
    String? fallbackMessage,
  }) async {
    final pendingToken = await _pendingInvites.loadValidToken();
    if (pendingToken != null) {
      try {
        await _corporateBff.acceptInvitation(
          accessToken: tokens.accessToken,
          invitationToken: pendingToken,
        );
        await _pendingInvites.clear();
      } on CorporateBffException catch (e) {
        if (e.isTerminalInvitationError) {
          await _pendingInvites.clear();
        }
        await _storage.clearAll();
        await _gateway.signOut();
        final msg = e.message.contains('INVITATION_EMAIL_MISMATCH')
            ? 'El correo autenticado no coincide con la invitación corporativa. Inicie sesión con el correo invitado.'
            : e.message;
        state = AuthState.unauthenticated(errorMessage: msg);
        return;
      } catch (_) {
        state = const AuthState.unauthenticated(
          errorMessage:
              'No se pudo validar la invitación corporativa con el servidor. Verifique su conexión e intente nuevamente.',
        );
        return;
      }
    } else if (fromInactiveCandidate) {
      await _tryEnterOnboardingOrReject(
        tokens,
        fallbackMessage:
            fallbackMessage ?? 'Cuenta elegible para verificación de onboarding.',
      );
      return;
    }

    if (mustChangePassword) {
      await _storage.saveTokens(tokens);
      final pendingProfile = CorporateProfileInfo(
        profileId: tokens.userId,
        fullName: 'Usuario Corporativo',
        role: 'CLIENT_USER',
        isActive: true,
        mustChangePassword: true,
        companyId: '',
        rootCompanyId: '',
        companyName: '',
        businessName: '',
        corporateRole: CorporateRole.requester,
        ticketAllowed: false,
        favoriteDriversEnabled: false,
        tokenValidAfter: tokenValidAfter,
      );
      state = AuthState.mustChangePasswordCorporate(
        CorporateSession(tokens: tokens, profile: pendingProfile),
      );
      return;
    }

    try {
      final ctx = await _corporateBff.fetchContext(
        accessToken: tokens.accessToken,
        mustChangePassword: false,
        tokenValidAfter: tokenValidAfter,
      );
      await _storage.saveTokens(tokens);
      state = AuthState.authenticatedCorporate(
        CorporateSession(tokens: tokens, profile: ctx.profile),
      );
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await _storage.clearAll();
        await _gateway.signOut();
        state = AuthState.unauthenticated(errorMessage: e.message);
        return;
      }
      state = AuthState.unauthenticated(errorMessage: e.message);
    } catch (_) {
      state = const AuthState.unauthenticated(
        errorMessage:
            'No se pudo obtener el contexto corporativo. Verifique su conexión e intente nuevamente.',
      );
    }
  }

  Future<void> _tryEnterOnboardingOrReject(
    PersistedAuthTokens tokens, {
    required String fallbackMessage,
  }) async {
    const connectivityMsg =
        'No se pudo verificar el estado de registro con el servidor. Verifique su conexión e intente nuevamente.';
    try {
      final bffUri = Uri.tryParse(ref.read(envConfigProvider).bffBaseUrl.trim());
      if (bffUri == null || !bffUri.hasScheme || bffUri.host.isEmpty) {
        state = const AuthState.unauthenticated(
          errorMessage: 'Configuración de servidor inválida (BFF_BASE_URL).',
        );
        return;
      }

      final st = await ref
          .read(onboardingBffServiceProvider)
          .fetchStatus(accessToken: tokens.accessToken);
      if (st.eligible) {
        await _storage.saveTokens(tokens);
        state = AuthState.onboarding(tokens);
        return;
      }
      await _storage.clearAll();
      await _gateway.signOut();
      state = AuthState.unauthenticated(errorMessage: fallbackMessage);
    } on OnboardingBffException catch (e) {
      if (e.statusCode >= 500) {
        await _storage.saveTokens(tokens);
        state = const AuthState.unauthenticated(errorMessage: connectivityMsg);
        return;
      }
      await _storage.clearAll();
      await _gateway.signOut();
      state = AuthState.unauthenticated(errorMessage: e.message);
    } on FormatException {
      state = const AuthState.unauthenticated(
        errorMessage: 'Configuración de servidor inválida (BFF_BASE_URL).',
      );
    } on ArgumentError {
      state = const AuthState.unauthenticated(
        errorMessage: 'Configuración de servidor inválida (BFF_BASE_URL).',
      );
    } catch (_) {
      await _storage.saveTokens(tokens);
      state = const AuthState.unauthenticated(errorMessage: connectivityMsg);
    }
  }

  void updateDriverStatus(String newStatus) {
    final current = state.session;
    if (state.status != AuthStatus.authenticated || current == null) {
      return;
    }
    final old = current.profile;
    if (old.driverStatus == newStatus) {
      return;
    }
    final updatedProfile = DriverProfileInfo(
      profileId: old.profileId,
      fullName: old.fullName,
      role: old.role,
      isActive: old.isActive,
      mustChangePassword: old.mustChangePassword,
      driverId: old.driverId,
      movilNumber: old.movilNumber,
      driverStatus: newStatus,
      avatarUrl: old.avatarUrl,
      tokenValidAfter: old.tokenValidAfter,
    );
    state = AuthState.authenticated(
      DriverSession(tokens: current.tokens, profile: updatedProfile),
    );
  }

  Future<void> signOut({
    String? reason,
    bool preservePendingInvitation = false,
  }) async {
    if (_isSigningOut) return;
    _isSigningOut = true;
    final accessToken = state.activeTokens?.accessToken;
    final logoutId = _generateUuidV4();
    try {
      if (!preservePendingInvitation) {
        await _pendingInvites.clear();
      }
      try {
        await ref
            .read(notificationControllerProvider.notifier)
            .deactivateOnSignOut(accessToken: accessToken);
      } catch (_) {
        // No bloquear cierre de sesión local si falla desactivación FCM.
      }
      if (accessToken != null && accessToken.isNotEmpty) {
        try {
          final confirmed = await _bffAuth.logoutGlobal(
            accessToken: accessToken,
            logoutId: logoutId,
          );
          if (!confirmed) {
            await Future<void>.delayed(const Duration(milliseconds: 300));
            await _bffAuth.logoutGlobal(
              accessToken: accessToken,
              logoutId: logoutId,
            );
          }
        } catch (_) {
          // Garantizar logout local aun si falla el BFF o no hay red.
        }
      }
      try {
        await _gateway.signOut();
      } catch (_) {
        // Garantizar limpieza local aun si el gateway falla.
      }
    } finally {
      await _storage.clearAll();
      state = AuthState.unauthenticated(errorMessage: reason);
      _isSigningOut = false;
    }
  }

  static String _generateUuidV4() {
    final now = DateTime.now().toUtc().microsecondsSinceEpoch;
    final a = ((now ^ 0x5f3759df) & 0xffffffff).toRadixString(16).padLeft(8, '0');
    final b = ((now >> 8) & 0xffff).toRadixString(16).padLeft(4, '0');
    final c = (0x4000 | ((now >> 16) & 0x0fff)).toRadixString(16).padLeft(4, '0');
    final d = (0x8000 | ((now >> 24) & 0x3fff)).toRadixString(16).padLeft(4, '0');
    final e = ((now * 2654435761) & 0xffffffffffff).toRadixString(16).padLeft(12, '0');
    return '$a-$b-$c-$d-$e';
  }

  /// Completa el cambio obligatorio de contraseña mediante `/api/auth/force-password-change`
  /// con Bearer `access_token` (`D-055`) y actualiza la sesión en memoria + almacenamiento seguro.
  /// Retorna `null` si tuvo éxito o un mensaje de error si debe permanecer en pantalla.
  Future<String?> completeForcedPasswordChange({
    required String currentPassword,
    required String newPassword,
  }) async {
    final currentSession = state.activeSession;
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
    } on CorporateCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        mustChangePassword: e.mustChangePassword,
        tokenValidAfter: e.tokenValidAfter,
        fromInactiveCandidate: false,
      );
      return null;
    } on OnboardingCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        fromInactiveCandidate: true,
        fallbackMessage: e.message,
      );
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

    try {
      final newSession = await _gateway.reauthenticateAfterPasswordChange(
        newPassword: newPassword,
      );
      await _storage.saveTokens(newSession.tokens);
      if (newSession.profile.mustChangePassword) {
        state = AuthState.mustChangePassword(newSession);
      } else {
        state = AuthState.authenticated(newSession);
        unawaited(
          ref
              .read(notificationControllerProvider.notifier)
              .syncForAuthenticatedSession(newSession),
        );
      }
      return null;
    } on CorporateCandidateException catch (e) {
      await _resolveCorporateOrInvitation(
        e.tokens,
        mustChangePassword: e.mustChangePassword,
        tokenValidAfter: e.tokenValidAfter,
        fromInactiveCandidate: false,
      );
      return null;
    } catch (_) {
      const msg =
          'Contraseña actualizada. Inicie sesión nuevamente con su nueva contraseña.';
      await signOut(reason: msg);
      return msg;
    }
  }

  Future<void> _handleSessionEvent(AuthSessionEvent event) async {
    switch (event.type) {
      case AuthSessionEventType.signedIn:
        if (_isManualSignIn ||
            _isRestoringSession ||
            _isSigningOut ||
            _isProcessingSignedIn) {
          return;
        }
        if (state.status == AuthStatus.authenticated ||
            state.status == AuthStatus.authenticatedCorporate ||
            state.status == AuthStatus.mustChangePassword ||
            state.status == AuthStatus.onboarding) {
          return;
        }
        final access = event.accessToken;
        final refresh = event.refreshToken;
        final userId = event.userId;
        if (access == null || refresh == null || userId == null) return;
        _isProcessingSignedIn = true;
        state = const AuthState.loading();
        final tokens = PersistedAuthTokens(
          accessToken: access,
          refreshToken: refresh,
          userId: userId,
          expiresAtEpochSeconds: event.expiresAtEpochSeconds,
        );
        try {
          final validated = await _gateway.validateSessionForSignIn(
            tokens: tokens,
          );
          final session = DriverSession(tokens: tokens, profile: validated);
          await _storage.saveTokens(tokens);
          if (validated.mustChangePassword) {
            state = AuthState.mustChangePassword(session);
          } else {
            state = AuthState.authenticated(session);
            unawaited(
              ref
                  .read(notificationControllerProvider.notifier)
                  .syncForAuthenticatedSession(session),
            );
          }
        } on CorporateCandidateException catch (e) {
          await _resolveCorporateOrInvitation(
            e.tokens,
            mustChangePassword: e.mustChangePassword,
            tokenValidAfter: e.tokenValidAfter,
            fromInactiveCandidate: false,
          );
        } on OnboardingCandidateException catch (e) {
          await _resolveCorporateOrInvitation(
            e.tokens,
            fromInactiveCandidate: true,
            fallbackMessage: e.message,
          );
        } catch (e) {
          final mapped = ErrorMapper.map(e);
          await _storage.clearAll();
          await _gateway.signOut();
          state = AuthState.unauthenticated(errorMessage: mapped.message);
        } finally {
          _isProcessingSignedIn = false;
        }
      case AuthSessionEventType.signedOut:
      case AuthSessionEventType.sessionExpired:
        if (_isSigningOut) return;
        final accessToken = state.activeTokens?.accessToken;
        unawaited(
          ref
              .read(notificationControllerProvider.notifier)
              .deactivateOnSignOut(accessToken: accessToken),
        );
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
          if (_isRestoringSession || _isManualSignIn || _isSigningOut) return;
          final currentDriver = state.session;
          final currentCorp = state.corporateSession;
          if (currentDriver != null) {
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
              if (validated.mustChangePassword) {
                state = AuthState.mustChangePassword(updated);
              } else {
                state = AuthState.authenticated(updated);
                unawaited(
                  ref
                      .read(notificationControllerProvider.notifier)
                      .syncForAuthenticatedSession(updated),
                );
              }
            } on OnboardingCandidateException catch (e) {
              await _resolveCorporateOrInvitation(
                e.tokens,
                fromInactiveCandidate: true,
                fallbackMessage: e.message,
              );
            } catch (e) {
              final mapped = ErrorMapper.map(e);
              await signOut(reason: mapped.message);
            }
          } else if (currentCorp != null) {
            final newTokens = PersistedAuthTokens(
              accessToken: access,
              refreshToken: refresh,
              userId: userId,
              expiresAtEpochSeconds: event.expiresAtEpochSeconds,
            );
            if (currentCorp.mustChangePassword) {
              state = AuthState.mustChangePasswordCorporate(
                CorporateSession(tokens: newTokens, profile: currentCorp.profile),
              );
              return;
            }
            try {
              final ctx = await _corporateBff.fetchContext(
                accessToken: access,
                mustChangePassword: false,
                tokenValidAfter: currentCorp.tokenValidAfter,
              );
              state = AuthState.authenticatedCorporate(
                CorporateSession(tokens: newTokens, profile: ctx.profile),
              );
            } on CorporateBffException catch (e) {
              if (e.isAuthInvalid || e.isForbidden) {
                await signOut(reason: e.message);
              }
            } catch (_) {
              // Mantener sesión corporativa en memoria ante fallo transitorio de red.
            }
          }
        }
    }
  }
}
