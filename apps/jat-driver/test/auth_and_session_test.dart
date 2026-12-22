import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';

class InMemorySecureStore implements SecureKeyValueStore {
  final Map<String, String> data = {};

  @override
  Future<void> delete(String key) async => data.remove(key);

  @override
  Future<String?> read(String key) async => data[key];

  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

class FakeAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();

  DriverSession? nextSignInResult;
  Object? nextSignInError;
  DriverSession? nextRestoreResult;
  Object? nextRestoreError;
  DriverProfileInfo? nextValidatedProfile;
  Object? nextValidateError;
  int signOutCalls = 0;

  void emitEvent(AuthSessionEvent event) => _events.add(event);

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    if (nextSignInError != null) throw nextSignInError!;
    return nextSignInResult!;
  }

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async {
    if (nextRestoreError != null) throw nextRestoreError!;
    return nextRestoreResult;
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async {
    if (nextValidateError != null) throw nextValidateError!;
    return nextValidatedProfile!;
  }

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async {
    if (nextSignInError != null) {
      throw nextSignInError!;
    }
    return nextRestoreResult ?? nextSignInResult!;
  }

  @override
  Future<bool> signInWithGoogle() async => false;

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> signOut() async {
    signOutCalls += 1;
  }

  Future<void> dispose() => _events.close();
}

class FakeBffAuthService implements BffAuthService {
  Object? nextError;
  String? lastAccessToken;
  String? lastCurrentPassword;
  String? lastNewPassword;

  @override
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  }) async {
    lastAccessToken = accessToken;
    lastCurrentPassword = currentPassword;
    lastNewPassword = newPassword;
    if (nextError != null) throw nextError!;
  }

  @override
  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  }) async =>
      true;
}

String _makeJwtWithIat(int iat) {
  final header = base64Url.encode(utf8.encode('{"alg":"HS256"}'));
  final payload = base64Url.encode(utf8.encode('{"sub":"u1","iat":$iat}'));
  return '$header.$payload.sig';
}

DriverSession _sampleSession({bool mustChangePassword = false}) {
  const tokens = PersistedAuthTokens(
    accessToken: 'access-123',
    refreshToken: 'refresh-456',
    userId: 'user-1',
    expiresAtEpochSeconds: 2000000000,
  );
  final profile = DriverProfileInfo(
    profileId: 'user-1',
    fullName: 'Juan Motoquero',
    role: 'DRIVER',
    isActive: true,
    mustChangePassword: mustChangePassword,
    driverId: 'drv-1',
    movilNumber: 14,
    driverStatus: 'available',
  );
  return DriverSession(tokens: tokens, profile: profile);
}

void main() {
  group('JWT cutoff & SecureSessionStorage', () {
    test('decodeJwtIatSeconds and isJwtIssuedBeforeCutoff enforce fail-closed',
        () {
      final cutoff = DateTime.fromMillisecondsSinceEpoch(1700000100 * 1000,
          isUtc: true);
      expect(
        isJwtIssuedBeforeCutoff(_makeJwtWithIat(1700000050), cutoff),
        isTrue,
      );
      expect(
        isJwtIssuedBeforeCutoff(_makeJwtWithIat(1700000100), cutoff),
        isFalse,
      );
      expect(isJwtIssuedBeforeCutoff('invalid-jwt', cutoff), isTrue);
      expect(isJwtIssuedBeforeCutoff(null, cutoff), isTrue);
    });

    test('SecureSessionStorage persists, loads, and clears tokens', () async {
      final store = InMemorySecureStore();
      final storage = SecureSessionStorage(store);
      const tokens = PersistedAuthTokens(
        accessToken: 'acc-1',
        refreshToken: 'ref-1',
        userId: 'u-1',
      );
      await storage.saveTokens(tokens);
      final loaded = await storage.loadTokens();
      expect(loaded?.accessToken, 'acc-1');
      expect(loaded?.refreshToken, 'ref-1');
      expect(loaded?.userId, 'u-1');

      await storage.clearAll();
      expect(await storage.loadTokens(), isNull);
    });
  });

  group('AuthController', () {
    late InMemorySecureStore store;
    late SecureSessionStorage storage;
    late FakeAuthGateway gateway;
    late FakeBffAuthService bffAuth;
    late ProviderContainer container;

    setUp(() {
      store = InMemorySecureStore();
      storage = SecureSessionStorage(store);
      gateway = FakeAuthGateway();
      bffAuth = FakeBffAuthService();
      container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(
            const EnvConfig(
              environment: AppEnvironment.staging,
              supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
              supabaseAnonKey: 'anon-key',
              bffBaseUrl: 'https://staging.example.com',
            ),
          ),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bffAuth),
        ],
      );
    });

    tearDown(() async {
      container.dispose();
      await gateway.dispose();
    });

    test('signIn persists tokens and authenticates active DRIVER', () async {
      gateway.nextSignInResult = _sampleSession();
      final controller = container.read(authControllerProvider.notifier);

      await controller.signIn(email: 'drv@motojat.bo', password: 'secret');

      final state = container.read(authControllerProvider);
      expect(state.status, AuthStatus.authenticated);
      expect(state.session?.profile.movilNumber, 14);
      final saved = await storage.loadTokens();
      expect(saved?.accessToken, 'access-123');
      expect(saved?.refreshToken, 'refresh-456');
    });

    test('signIn with mustChangePassword blocks normal home route', () async {
      gateway.nextSignInResult = _sampleSession(mustChangePassword: true);
      final controller = container.read(authControllerProvider.notifier);

      await controller.signIn(email: 'drv@motojat.bo', password: 'secret');

      final state = container.read(authControllerProvider);
      expect(state.status, AuthStatus.mustChangePassword);
    });

    test('signIn rejects inactive or non-DRIVER account and clears storage',
        () async {
      gateway.nextSignInError = const UnauthorizedRoleException();
      final controller = container.read(authControllerProvider.notifier);

      await controller.signIn(email: 'op@motojat.bo', password: 'secret');

      final state = container.read(authControllerProvider);
      expect(state.status, AuthStatus.unauthenticated);
      expect(state.errorMessage, contains('DRIVER'));
      expect(await storage.loadTokens(), isNull);
    });

    test('restoreSession recovers persisted session and updates tokens',
        () async {
      await storage.saveTokens(
        const PersistedAuthTokens(
          accessToken: 'old-access',
          refreshToken: 'old-refresh',
          userId: 'user-1',
        ),
      );
      gateway.nextRestoreResult = _sampleSession();
      final controller = container.read(authControllerProvider.notifier);

      await controller.restoreSession();

      final state = container.read(authControllerProvider);
      expect(state.status, AuthStatus.authenticated);
      final saved = await storage.loadTokens();
      expect(saved?.accessToken, 'access-123');
    });

    test('restoreSession clears storage on revoked session', () async {
      await storage.saveTokens(
        const PersistedAuthTokens(
          accessToken: 'revoked',
          refreshToken: 'revoked-ref',
          userId: 'user-1',
        ),
      );
      gateway.nextRestoreError = const SessionRevokedException();
      final controller = container.read(authControllerProvider.notifier);

      await controller.restoreSession();

      final state = container.read(authControllerProvider);
      expect(state.status, AuthStatus.unauthenticated);
      expect(await storage.loadTokens(), isNull);
      expect(gateway.signOutCalls, 1);
    });

    test('signOut clears secure storage and resets state', () async {
      gateway.nextSignInResult = _sampleSession();
      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'drv@motojat.bo', password: 'secret');

      await controller.signOut();

      expect(container.read(authControllerProvider).status,
          AuthStatus.unauthenticated);
      expect(await storage.loadTokens(), isNull);
      expect(gateway.signOutCalls, 1);
    });

    test('completeForcedPasswordChange sends Bearer and unlocks home session',
        () async {
      gateway.nextSignInResult = _sampleSession(mustChangePassword: true);
      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'drv@motojat.bo', password: 'temp');
      expect(container.read(authControllerProvider).status,
          AuthStatus.mustChangePassword);

      gateway.nextRestoreResult = _sampleSession(mustChangePassword: false);
      final err = await controller.completeForcedPasswordChange(
        currentPassword: 'temp',
        newPassword: 'NewStrong!Password99',
      );

      expect(err, isNull);
      expect(bffAuth.lastAccessToken, 'access-123');
      expect(container.read(authControllerProvider).status,
          AuthStatus.authenticated);
    });

    test('completeForcedPasswordChange keeps session on infrastructure error',
        () async {
      gateway.nextSignInResult = _sampleSession(mustChangePassword: true);
      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'drv@motojat.bo', password: 'temp');

      bffAuth.nextError = const NetworkOrServerException(
          'Error de infraestructura BFF (401): Protected by Vercel Authentication');
      final err = await controller.completeForcedPasswordChange(
        currentPassword: 'temp',
        newPassword: 'NewStrong!Password99',
      );

      expect(err, contains('Vercel Authentication'));
      expect(container.read(authControllerProvider).status,
          AuthStatus.mustChangePassword);
      expect(await storage.loadTokens(), isNotNull);
    });

    test('completeForcedPasswordChange signs out on real SessionRevoked',
        () async {
      gateway.nextSignInResult = _sampleSession(mustChangePassword: true);
      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'drv@motojat.bo', password: 'temp');

      bffAuth.nextError = const SessionRevokedException(
          'Sesión invalidada por cambio de credenciales o estado.');
      final err = await controller.completeForcedPasswordChange(
        currentPassword: 'temp',
        newPassword: 'NewStrong!Password99',
      );

      expect(err, contains('Sesión invalidada'));
      expect(container.read(authControllerProvider).status,
          AuthStatus.unauthenticated);
      expect(await storage.loadTokens(), isNull);
    });

    test('tokenRefreshed updates tokens and revokes on inactive/revoked user',
        () async {
      gateway.nextSignInResult = _sampleSession();
      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'drv@motojat.bo', password: 'secret');

      // 1. Valid refresh updates stored tokens
      gateway.nextValidatedProfile = _sampleSession().profile;
      gateway.emitEvent(const AuthSessionEvent(
        type: AuthSessionEventType.tokenRefreshed,
        accessToken: 'new-access-999',
        refreshToken: 'new-refresh-999',
        userId: 'user-1',
      ));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect((await storage.loadTokens())?.accessToken, 'new-access-999');

      // 2. Administrative deactivation during refresh clears storage and logs out
      gateway.nextValidateError = const AccountInactiveException();
      gateway.emitEvent(const AuthSessionEvent(
        type: AuthSessionEventType.tokenRefreshed,
        accessToken: 'revoked-access',
        refreshToken: 'revoked-refresh',
        userId: 'user-1',
      ));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(container.read(authControllerProvider).status,
          AuthStatus.unauthenticated);
      expect(await storage.loadTokens(), isNull);
    });
  });

  group('HttpBffAuthService', () {
    test('sends Bearer token and maps 200, 400, 401 and 403 responses',
        () async {
      final mockClient = MockClient((req) async {
        expect(req.headers['Authorization'], 'Bearer tok-abc');
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        if (body['currentPassword'] == 'ok') {
          return http.Response('{"success":true}', 200);
        }
        if (body['currentPassword'] == 'wrong') {
          return http.Response(
              '{"error":"La contraseña actual ingresada es incorrecta."}', 401);
        }
        if (body['currentPassword'] == 'inactive') {
          return http.Response('{"error":"Cuenta desactivada"}', 403);
        }
        return http.Response('{"error":"Debil","details":["Min 8"]}', 400);
      });

      final service = HttpBffAuthService(
        env: const EnvConfig(
          environment: AppEnvironment.staging,
          supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          supabaseAnonKey: 'anon-key',
          bffBaseUrl: 'https://staging.example.com',
        ),
        httpClient: mockClient,
      );

      await service.changeForcedPassword(
        accessToken: 'tok-abc',
        currentPassword: 'ok',
        newPassword: 'NewStrong!Password99',
      );
      await expectLater(
        () => service.changeForcedPassword(
          accessToken: 'tok-abc',
          currentPassword: 'wrong',
          newPassword: 'NewStrong!Password99',
        ),
        throwsA(isA<AuthCredentialsException>()),
      );
      await expectLater(
        () => service.changeForcedPassword(
          accessToken: 'tok-abc',
          currentPassword: 'inactive',
          newPassword: 'NewStrong!Password99',
        ),
        throwsA(isA<AccountInactiveException>()),
      );
      await expectLater(
        () => service.changeForcedPassword(
          accessToken: 'tok-abc',
          currentPassword: 'weak',
          newPassword: '123',
        ),
        throwsA(isA<NetworkOrServerException>()),
      );
    });

    test('maps Vercel Authentication 401 to NetworkOrServerException (not SessionRevoked)',
        () async {
      final mockClient = MockClient((req) async {
        return http.Response(
          '{"message":"Protected by Vercel Authentication"}',
          401,
          headers: {'server': 'Vercel', 'content-type': 'application/json'},
        );
      });

      final service = HttpBffAuthService(
        env: const EnvConfig(
          environment: AppEnvironment.staging,
          supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          supabaseAnonKey: 'anon-key',
          bffBaseUrl: 'https://staging.example.com',
        ),
        httpClient: mockClient,
      );

      await expectLater(
        () => service.changeForcedPassword(
          accessToken: 'tok-abc',
          currentPassword: 'ok',
          newPassword: 'NewStrong!Password99',
        ),
        throwsA(
          isA<NetworkOrServerException>().having(
            (e) => e.message,
            'message',
            contains('Protected by Vercel Authentication'),
          ),
        ),
      );
    });
  });

  group('FCM PersistentEventDeduplicator', () {
    test('deduplicates repeated event_key across at-least-once deliveries',
        () async {
      final store = InMemorySecureStore();
      final dedup = PersistentEventDeduplicator(store, maxEntries: 3);

      expect(await dedup.markIfNew('ev-1'), isTrue);
      expect(await dedup.markIfNew('ev-1'), isFalse);
      expect(await dedup.markIfNew('ev-2'), isTrue);
      expect(await dedup.markIfNew('ev-3'), isTrue);
      expect(await dedup.markIfNew('ev-4'), isTrue);
      // ev-1 evicted after maxEntries=3
      expect(await dedup.markIfNew('ev-1'), isTrue);
    });
  });
}
