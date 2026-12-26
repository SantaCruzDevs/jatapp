import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:jat_driver/app/router.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/data/supabase_auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/corporate/data/corporate_bff_service.dart';
import 'package:jat_driver/features/corporate/data/pending_invitation_store.dart';
import 'package:jat_driver/features/corporate/domain/corporate_context.dart';
import 'package:jat_driver/features/corporate/domain/corporate_ride_models.dart';
import 'package:jat_driver/features/onboarding/application/onboarding_controller.dart';
import 'package:jat_driver/features/onboarding/data/onboarding_bff_service.dart';
import 'package:jat_driver/features/onboarding/domain/onboarding_models.dart';

class _InMemoryKeyValueStore implements SecureKeyValueStore {
  final Map<String, String> _data = {};

  @override
  Future<void> delete(String key) async => _data.remove(key);

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async {
    _data[key] = value;
  }
}

class _FakeBffAuthService implements BffAuthService {
  int logoutCalls = 0;

  @override
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  }) async {}

  @override
  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  }) async {
    logoutCalls += 1;
    return true;
  }
}

class _FakeOnboardingBffService implements OnboardingBffService {
  bool eligible = false;

  @override
  Future<DriverOnboardingStatus> fetchStatus({
    required String accessToken,
  }) async {
    return DriverOnboardingStatus(
      userId: 'user-1',
      eligible: eligible,
      hasRequest: false,
      canEditDraft: eligible,
      canSubmit: eligible,
      attemptCount: 0,
    );
  }

  @override
  Future<DriverRegistrationRequest> saveDraft({
    required String accessToken,
    required Map<String, dynamic> payload,
  }) {
    throw UnimplementedError();
  }

  @override
  Future<OnboardingUploadTicket> createUploadUrl({
    required String accessToken,
    required String kind,
    required String contentType,
    required int sizeBytes,
  }) {
    throw UnimplementedError();
  }

  @override
  Future<void> uploadImageToSignedUrl({
    required String signedUrl,
    required Uint8List bytes,
    required String contentType,
  }) async {}

  @override
  Future<void> submitRequest({
    required String accessToken,
    required String requestId,
  }) async {}
}

class _FakeCorporateBffService implements CorporateBffService {
  CorporateRole roleToReturn = CorporateRole.primaryAdmin;
  CorporateBffException? contextError;
  CorporateBffException? acceptError;
  int fetchContextCalls = 0;
  int acceptInvitationCalls = 0;

  @override
  Future<CorporateContextPayload> fetchContext({
    required String accessToken,
    bool mustChangePassword = false,
    DateTime? tokenValidAfter,
  }) async {
    fetchContextCalls += 1;
    if (contextError != null) throw contextError!;
    return CorporateContextPayload(
      profile: CorporateProfileInfo(
        profileId: 'corp-user-1',
        fullName: roleToReturn == CorporateRole.primaryAdmin
            ? 'Admin Corporativo'
            : 'Solicitante Corporativo',
        role: 'CLIENT_USER',
        isActive: true,
        mustChangePassword: mustChangePassword,
        companyId: 'comp-1',
        rootCompanyId: 'comp-1',
        companyName: 'Empresa QA',
        businessName: 'Empresa QA S.R.L.',
        nit: '1234567',
        corporateRole: roleToReturn,
        ticketAllowed: true,
        favoriteDriversEnabled: false,
        tokenValidAfter: tokenValidAfter,
      ),
      destinationCount: 2,
      favoriteDriverCount: 0,
    );
  }

  @override
  Future<InvitationAcceptanceResult> acceptInvitation({
    required String accessToken,
    required String invitationToken,
  }) async {
    acceptInvitationCalls += 1;
    if (acceptError != null) throw acceptError!;
    return InvitationAcceptanceResult(
      success: true,
      corporateRole: roleToReturn,
    );
  }

  @override
  Future<CorporateRidesPageResult> fetchRides({
    required String accessToken,
    int page = 1,
    int pageSize = 20,
    String status = 'all',
    String period = 'all',
  }) async {
    return const CorporateRidesPageResult(
      rides: [],
      pagination: CorporateRidesPagination(
        page: 1,
        pageSize: 20,
        totalCount: 0,
        unfilteredTotalCount: 0,
        totalPages: 1,
      ),
    );
  }

  @override
  Future<CorporateActiveSyncResult> fetchActiveSync({
    required String accessToken,
    String? ifNoneMatch,
  }) async {
    return const CorporateActiveSyncResult(notModified: false, rides: []);
  }

  @override
  Future<CreateCorporateRideResult> createRide({
    required String accessToken,
    required CreateCorporateRideInput input,
  }) async {
    throw UnimplementedError();
  }

  @override
  Future<CorporateRide> fetchRideDetail({
    required String accessToken,
    required String rideId,
  }) async {
    throw UnimplementedError();
  }

  @override
  Future<QuoteResponseResult> respondToQuote({
    required String accessToken,
    required String rideId,
    required String quoteId,
    required String decision,
    String? reason,
  }) async {
    throw UnimplementedError();
  }

  @override
  Future<CorporateDigitalTicket> fetchDigitalTicket({
    required String accessToken,
    required String rideId,
  }) async {
    throw UnimplementedError();
  }
}

class _FakeAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();

  String mode = 'driver'; // driver | corporate | corporateMustChange | inactiveDriver | inactiveClient | unauthorized
  bool googleSignInLaunched = true;
  bool slowRestore = false;

  DriverSession _driverSession(PersistedAuthTokens tokens) => DriverSession(
        tokens: tokens,
        profile: const DriverProfileInfo(
          profileId: 'drv-1',
          fullName: 'Motoquero QA',
          role: 'DRIVER',
          isActive: true,
          mustChangePassword: false,
          driverId: 'driver-row-1',
          movilNumber: 7,
          driverStatus: 'offline',
        ),
      );

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  void emitEvent(AuthSessionEvent event) => _events.add(event);

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    const tokens = PersistedAuthTokens(
      accessToken: 'jwt-access-1',
      refreshToken: 'refresh-1',
      userId: 'user-1',
    );
    switch (mode) {
      case 'driver':
        return _driverSession(tokens);
      case 'corporate':
        throw const CorporateCandidateException(
          tokens: tokens,
          mustChangePassword: false,
        );
      case 'corporateMustChange':
        throw const CorporateCandidateException(
          tokens: tokens,
          mustChangePassword: true,
        );
      case 'inactiveDriver':
        throw const AccountInactiveException('Tu registro se encuentra dado de baja.');
      case 'inactiveClient':
        throw const OnboardingCandidateException(tokens: tokens);
      default:
        throw const UnauthorizedRoleException();
    }
  }

  @override
  Future<bool> signInWithGoogle() async => googleSignInLaunched;

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async {
    if (slowRestore) {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
    final tokens = PersistedAuthTokens(
      accessToken: 'jwt-restored',
      refreshToken: refreshToken,
      userId: 'user-1',
    );
    if (mode == 'corporate') {
      throw CorporateCandidateException(
        tokens: tokens,
        mustChangePassword: false,
      );
    }
    return _driverSession(tokens);
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async {
    return _driverSession(
      PersistedAuthTokens(
        accessToken: accessToken,
        refreshToken: 'r',
        userId: userId,
      ),
    ).profile;
  }

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) async {
    if (mode == 'corporate') {
      throw CorporateCandidateException(
        tokens: tokens,
        mustChangePassword: false,
      );
    }
    if (mode == 'inactiveClient') {
      throw OnboardingCandidateException(tokens: tokens);
    }
    return _driverSession(tokens).profile;
  }

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async {
    return signInWithPassword(email: 'a@b.com', password: newPassword);
  }

  @override
  Future<void> signOut() async {}
}

ProviderContainer _createContainer({
  required _FakeAuthGateway gateway,
  required _FakeCorporateBffService corpBff,
  required _FakeBffAuthService bffAuth,
  required _FakeOnboardingBffService onboardingBff,
  required _InMemoryKeyValueStore kv,
}) {
  return ProviderContainer(
    overrides: [
      envConfigProvider.overrideWithValue(
        const EnvConfig(
          environment: AppEnvironment.staging,
          supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          supabaseAnonKey: 'anon-key',
          bffBaseUrl: 'https://staging.motojat.santacruzdevs.com',
        ),
      ),
      secureKeyStoreProvider.overrideWithValue(kv),
      secureStorageProvider.overrideWithValue(SecureSessionStorage(kv)),
      authGatewayProvider.overrideWithValue(gateway),
      corporateBffServiceProvider.overrideWithValue(corpBff),
      bffAuthServiceProvider.overrideWithValue(bffAuth),
      onboardingBffServiceProvider.overrideWithValue(onboardingBff),
    ],
  );
}

void main() {
  test('1-2. Login DRIVER y resolución DriverSession', () async {
    final container = _createContainer(
      gateway: _FakeAuthGateway()..mode = 'driver',
      corpBff: _FakeCorporateBffService(),
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: _InMemoryKeyValueStore(),
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'drv@motojat.test', password: 'secret');

    final state = container.read(authControllerProvider);
    expect(state.status, AuthStatus.authenticated);
    expect(state.session, isA<DriverSession>());
    expect(state.corporateSession, isNull);
    expect(state.activeSession, isA<DriverSession>());
  });

  test('3-4. Login CLIENT_USER PRIMARY_ADMIN y CorporateSession', () async {
    final corpBff = _FakeCorporateBffService()
      ..roleToReturn = CorporateRole.primaryAdmin;
    final container = _createContainer(
      gateway: _FakeAuthGateway()..mode = 'corporate',
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: _InMemoryKeyValueStore(),
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'admin@empresa.test', password: 'secret');

    final state = container.read(authControllerProvider);
    expect(state.status, AuthStatus.authenticatedCorporate);
    expect(state.corporateSession, isA<CorporateSession>());
    expect(state.corporateSession!.profile.corporateRole, CorporateRole.primaryAdmin);
    expect(state.session, isNull);
  });

  test('5-6. Login CLIENT_USER REQUESTER y CorporateSession', () async {
    final corpBff = _FakeCorporateBffService()
      ..roleToReturn = CorporateRole.requester;
    final container = _createContainer(
      gateway: _FakeAuthGateway()..mode = 'corporate',
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: _InMemoryKeyValueStore(),
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'req@empresa.test', password: 'secret');

    final state = container.read(authControllerProvider);
    expect(state.status, AuthStatus.authenticatedCorporate);
    expect(state.corporateSession!.profile.corporateRole, CorporateRole.requester);
  });

  test('7-9. Rechazo DRIVER inactivo, CLIENT_USER inactivo no elegible y rol no admitido', () async {
    final kv = _InMemoryKeyValueStore();
    final gw = _FakeAuthGateway()..mode = 'inactiveDriver';
    final corpBff = _FakeCorporateBffService();
    final onboardingBff = _FakeOnboardingBffService()..eligible = false;
    final container = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: onboardingBff,
      kv: kv,
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'a@b.com', password: 'p');
    expect(container.read(authControllerProvider).status, AuthStatus.unauthenticated);

    gw.mode = 'inactiveClient';
    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'a@b.com', password: 'p');
    expect(container.read(authControllerProvider).status, AuthStatus.unauthenticated);

    gw.mode = 'unauthorized';
    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'a@b.com', password: 'p');
    expect(container.read(authControllerProvider).status, AuthStatus.unauthenticated);
  });

  test('10-12. Logout global, tokenRefreshed y restoreSession corporativo', () async {
    final kv = _InMemoryKeyValueStore();
    final gw = _FakeAuthGateway()..mode = 'corporate';
    final corpBff = _FakeCorporateBffService()
      ..roleToReturn = CorporateRole.primaryAdmin;
    final bffAuth = _FakeBffAuthService();
    final container = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: bffAuth,
      onboardingBff: _FakeOnboardingBffService(),
      kv: kv,
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'admin@empresa.test', password: 'p');
    expect(container.read(authControllerProvider).status, AuthStatus.authenticatedCorporate);

    // Token refresh updates CorporateSession
    gw.emitEvent(
      const AuthSessionEvent(
        type: AuthSessionEventType.tokenRefreshed,
        accessToken: 'jwt-refreshed-2',
        refreshToken: 'refresh-2',
        userId: 'user-1',
      ),
    );
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(container.read(authControllerProvider).corporateSession?.tokens.accessToken, 'jwt-refreshed-2');

    // Restore session after app restart
    final container2 = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: bffAuth,
      onboardingBff: _FakeOnboardingBffService(),
      kv: kv,
    );
    addTearDown(container2.dispose);
    await container2.read(authControllerProvider.notifier).restoreSession();
    expect(container2.read(authControllerProvider).status, AuthStatus.authenticatedCorporate);

    // Global logout clears tokens and calls BFF
    await container2.read(authControllerProvider.notifier).signOut();
    expect(bffAuth.logoutCalls, 1);
    expect(container2.read(authControllerProvider).status, AuthStatus.unauthenticated);
    expect(await SecureSessionStorage(kv).loadTokens(), isNull);
  });

  testWidgets('13. Aislamiento de navegación GoRouter entre DRIVER y CLIENT_USER',
      (tester) async {
    final gw = _FakeAuthGateway()..mode = 'corporate';
    final container = _createContainer(
      gateway: gw,
      corpBff: _FakeCorporateBffService(),
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: _InMemoryKeyValueStore(),
    );
    addTearDown(container.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: Consumer(
          builder: (context, ref, _) {
            final router = ref.watch(appRouterProvider);
            return MaterialApp.router(routerConfig: router);
          },
        ),
      ),
    );

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'admin@empresa.test', password: 'p');
    await tester.pumpAndSettle();

    final router = container.read(appRouterProvider);
    expect(router.routeInformationProvider.value.uri.path, '/company/request');

    // CLIENT_USER cannot navigate to DRIVER route /home
    router.go('/home');
    await tester.pumpAndSettle();
    expect(router.routeInformationProvider.value.uri.path, '/company/request');
  });

  test('14. Google OAuth PKCE + App Link de invitación corporativa', () async {
    final kv = _InMemoryKeyValueStore();
    final gw = _FakeAuthGateway()..mode = 'inactiveClient';
    final corpBff = _FakeCorporateBffService()
      ..roleToReturn = CorporateRole.requester;
    final container = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService()..eligible = true,
      kv: kv,
    );
    addTearDown(container.dispose);

    // App Link arrives before Google OAuth PKCE completes
    await container.read(authControllerProvider.notifier).handleIncomingInvitationLink(
          'https://staging.motojat.santacruzdevs.com/auth/accept-invitation#token=tok_valid_1234567890abcdef',
        );
    expect(
      await PendingInvitationStore(kv).loadValidToken(),
      'tok_valid_1234567890abcdef',
    );

    final launched = await container.read(authControllerProvider.notifier).signInWithGoogle();
    expect(launched, true);

    gw.emitEvent(
      const AuthSessionEvent(
        type: AuthSessionEventType.signedIn,
        accessToken: 'jwt-google-1',
        refreshToken: 'refresh-google-1',
        userId: 'user-google-1',
      ),
    );
    await Future<void>.delayed(const Duration(milliseconds: 40));

    expect(corpBff.acceptInvitationCalls, 1);
    expect(corpBff.fetchContextCalls, 1);
    expect(await PendingInvitationStore(kv).loadValidToken(), isNull);
    expect(container.read(authControllerProvider).status, AuthStatus.authenticatedCorporate);
    expect(
      container.read(authControllerProvider).corporateSession?.profile.corporateRole,
      CorporateRole.requester,
    );
  });

  test('15. F08-B3-03: restoreSession ignora eventos signedIn concurrentes', () async {
    final kv = _InMemoryKeyValueStore();
    await SecureSessionStorage(kv).saveTokens(
      const PersistedAuthTokens(
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        userId: 'user-1',
      ),
    );
    final gw = _FakeAuthGateway()
      ..mode = 'corporate'
      ..slowRestore = true;
    final corpBff = _FakeCorporateBffService()
      ..roleToReturn = CorporateRole.primaryAdmin;
    final container = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: kv,
    );
    addTearDown(container.dispose);

    final restoreFuture =
        container.read(authControllerProvider.notifier).restoreSession();
    gw.emitEvent(
      const AuthSessionEvent(
        type: AuthSessionEventType.signedIn,
        accessToken: 'concurrent-jwt',
        refreshToken: 'concurrent-refresh',
        userId: 'user-1',
      ),
    );
    await restoreFuture;
    expect(corpBff.fetchContextCalls, 1);
    expect(container.read(authControllerProvider).status, AuthStatus.authenticatedCorporate);
  });

  test('16. F08-B3-04: tokenRefreshed durante mustChangePasswordCorporate no llama fetchContext ni cierra sesión', () async {
    final kv = _InMemoryKeyValueStore();
    final gw = _FakeAuthGateway()..mode = 'corporateMustChange';
    final corpBff = _FakeCorporateBffService();
    final container = _createContainer(
      gateway: gw,
      corpBff: corpBff,
      bffAuth: _FakeBffAuthService(),
      onboardingBff: _FakeOnboardingBffService(),
      kv: kv,
    );
    addTearDown(container.dispose);

    await container
        .read(authControllerProvider.notifier)
        .signIn(email: 'admin@empresa.test', password: 'p');
    expect(container.read(authControllerProvider).status, AuthStatus.mustChangePassword);
    expect(corpBff.fetchContextCalls, 0);

    gw.emitEvent(
      const AuthSessionEvent(
        type: AuthSessionEventType.tokenRefreshed,
        accessToken: 'refreshed-during-pwd-change',
        refreshToken: 'refresh-2',
        userId: 'user-1',
      ),
    );
    await Future<void>.delayed(const Duration(milliseconds: 30));

    expect(corpBff.fetchContextCalls, 0);
    expect(container.read(authControllerProvider).status, AuthStatus.mustChangePassword);
    expect(
      container.read(authControllerProvider).corporateSession?.tokens.accessToken,
      'refreshed-during-pwd-change',
    );
  });
}
