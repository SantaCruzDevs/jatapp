import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/errors/error_mapper.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/data/supabase_auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/application/driver_rides_controller.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:supabase_flutter/supabase_flutter.dart' as sb;

class _MemStore implements SecureKeyValueStore {
  final Map<String, String> data = {};

  @override
  Future<void> delete(String key) async => data.remove(key);

  @override
  Future<String?> read(String key) async => data[key];

  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

class _ThrowingSaveTokensStorage extends SecureSessionStorage {
  _ThrowingSaveTokensStorage(super.store);

  @override
  Future<void> saveTokens(PersistedAuthTokens tokens) async {
    throw Exception('secure storage write failure');
  }
}

class _FakeAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();

  DriverSession? nextSignInResult;
  DriverSession? nextReauthResult;
  Object? nextReauthError;
  Object? nextSignOutError;
  Completer<void>? signOutGate;
  int signOutCalls = 0;
  int reauthCalls = 0;
  String? lastReauthPassword;

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  void emitEvent(AuthSessionEvent event) => _events.add(event);

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    return nextSignInResult!;
  }

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async {
    return nextSignInResult;
  }

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async {
    reauthCalls += 1;
    lastReauthPassword = newPassword;
    if (nextReauthError != null) {
      throw nextReauthError!;
    }
    return nextReauthResult!;
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async {
    return nextSignInResult!.profile;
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
    if (signOutGate != null) {
      await signOutGate!.future;
    }
    if (nextSignOutError != null) {
      throw nextSignOutError!;
    }
  }

  Future<void> dispose() => _events.close();
}

class _FakeBffAuthService implements BffAuthService {
  Object? nextError;
  int calls = 0;
  int logoutCalls = 0;
  bool nextLogoutResult = true;
  Object? nextLogoutError;
  String? lastLogoutId;
  String? lastLogoutAccessToken;

  @override
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  }) async {
    calls += 1;
    if (nextError != null) {
      throw nextError!;
    }
  }

  @override
  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  }) async {
    logoutCalls += 1;
    lastLogoutAccessToken = accessToken;
    lastLogoutId = logoutId;
    if (nextLogoutError != null) {
      throw nextLogoutError!;
    }
    return nextLogoutResult;
  }
}

class _FakePushGateway implements PushMessagingGateway {
  @override
  Stream<RemotePushMessage> get onForegroundMessage => const Stream.empty();
  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => const Stream.empty();
  @override
  Stream<String> get onTokenRefresh => const Stream.empty();
  @override
  Future<void> initialize() async {}
  @override
  Future<RemotePushMessage?> getInitialMessage() async => null;
  @override
  Future<String?> getToken() async => null;
  @override
  Future<bool> requestPermission() async => false;
  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {}
}

class _FakeDeviceTokenRegistrar implements DeviceTokenRegistrar {
  @override
  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
    String? installationId,
  }) async {}

  @override
  Future<void> registerAndroidToken({
    required String accessToken,
    required String fcmToken,
    String? deviceId,
    String? installationId,
    bool takeover = false,
  }) async {}
}

class _FakeRideRepository implements RideDetailRepository {
  Object? nextFetchActiveRidesError;
  int fetchCalls = 0;

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async {
    fetchCalls += 1;
    if (nextFetchActiveRidesError != null) {
      throw nextFetchActiveRidesError!;
    }
    return const [];
  }

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async => null;

  @override
  Future<void> startRide({required String rideId}) async {}

  @override
  Future<void> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  }) async {}

  @override
  Future<bool> checkTicketEligible({required String rideId}) async => false;

  @override
  Future<void> completeRide({
    required String rideId,
    required String paymentMethod,
  }) async {}
}

class _FakeRealtimeService implements RideRealtimeService {
  final StreamController<RideRealtimeConnectionStatus> _status =
      StreamController<RideRealtimeConnectionStatus>.broadcast();
  final StreamController<RideRealtimeChangeEvent> _changes =
      StreamController<RideRealtimeChangeEvent>.broadcast();
  int disconnectCalls = 0;

  @override
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream =>
      _status.stream;

  @override
  Stream<RideRealtimeChangeEvent> get changeEvents => _changes.stream;

  @override
  Future<void> connect({
    required String driverId,
    String? accessToken,
  }) async {}

  @override
  Future<void> updateAuth(String accessToken) async {}

  @override
  Future<void> disconnect() async {
    disconnectCalls += 1;
  }

  Future<void> dispose() async {
    await _status.close();
    await _changes.close();
  }
}

class _FakeGoTrueClient extends Fake implements sb.GoTrueClient {
  final List<sb.SignOutScope> scopesCalled = [];
  Object? globalSignOutError;

  @override
  Stream<sb.AuthState> get onAuthStateChange => const Stream.empty();

  @override
  Future<void> signOut({sb.SignOutScope scope = sb.SignOutScope.local}) async {
    scopesCalled.add(scope);
    if (scope == sb.SignOutScope.global && globalSignOutError != null) {
      throw globalSignOutError!;
    }
  }
}

class _FakeSupabaseClient extends Fake implements sb.SupabaseClient {
  _FakeSupabaseClient(this._auth);
  final sb.GoTrueClient _auth;

  @override
  sb.GoTrueClient get auth => _auth;
}

DriverSession _buildSession({
  String accessToken = 'access-1',
  String refreshToken = 'refresh-1',
  bool mustChangePassword = false,
}) {
  return DriverSession(
    tokens: PersistedAuthTokens(
      accessToken: accessToken,
      refreshToken: refreshToken,
      userId: 'user-1',
      expiresAtEpochSeconds: 2000000000,
    ),
    profile: DriverProfileInfo(
      profileId: 'user-1',
      driverId: 'driver-1',
      fullName: 'Moto QA',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: mustChangePassword,
      movilNumber: 1,
      driverStatus: 'available',
    ),
  );
}

void main() {
  const env = EnvConfig(
    environment: AppEnvironment.staging,
    supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
    supabaseAnonKey: 'anon-key',
    bffBaseUrl: 'https://bff.example.com',
  );

  group('Bloque A — Option B local signOut + BFF logoutGlobal & single-flight guard', () {
    test('SupabaseAuthGateway.signOut uses SignOutScope.local exclusively',
        () async {
      final fakeGoTrue = _FakeGoTrueClient();
      final fakeClient = _FakeSupabaseClient(fakeGoTrue);
      final gateway = SupabaseAuthGateway(fakeClient);

      await gateway.signOut();

      expect(fakeGoTrue.scopesCalled, [sb.SignOutScope.local]);
    });

    test(
        'AuthController.signOut invokes BFF logoutGlobal with logoutId and retries once on false',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()..nextSignInResult = _buildSession();
      final bff = _FakeBffAuthService()..nextLogoutResult = false;

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bff),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'moto@jat.com', password: 'secret');
      await controller.signOut();

      expect(bff.logoutCalls, 2);
      expect(bff.lastLogoutAccessToken, 'access-1');
      expect(bff.lastLogoutId, isNotEmpty);
      expect(gateway.signOutCalls, 1);
      expect(await storage.loadTokens(), isNull);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });

    test(
        'AuthController.signOut executes once on concurrent calls and ignores re-entrant signedOut',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession()
        ..signOutGate = Completer<void>();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'moto@jat.com', password: 'secret');
      expect((await storage.loadTokens())?.refreshToken, 'refresh-1');

      final f1 = controller.signOut();
      final f2 = controller.signOut();
      gateway.emitEvent(
        const AuthSessionEvent(type: AuthSessionEventType.signedOut),
      );
      gateway.signOutGate!.complete();
      await Future.wait([f1, f2]);

      expect(gateway.signOutCalls, 1);
      expect(await storage.loadTokens(), isNull);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });

    test(
        'AuthController.signOut clears storage and reaches unauthenticated even if gateway throws',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession()
        ..nextSignOutError = Exception('unexpected failure');

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final controller = container.read(authControllerProvider.notifier);
      await controller.signIn(email: 'moto@jat.com', password: 'secret');
      await controller.signOut();

      expect(await storage.loadTokens(), isNull);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });
  });

  group('Bloque B — ErrorMapper & sync revocation', () {
    test(
        'ErrorMapper classifies 401/PGRST301/inactive/revoked vs business 42501',
        () {
      expect(
        ErrorMapper.map(
            const sb.PostgrestException(message: 'jwt', code: 'PGRST301')),
        isA<SessionRevokedException>(),
      );
      expect(
        ErrorMapper.map(
            const sb.PostgrestException(message: 'unauth', code: '401')),
        isA<SessionRevokedException>(),
      );
      expect(
        ErrorMapper.map(const sb.PostgrestException(
          message: 'Cuenta inactiva o dada de baja',
          code: '42501',
        )),
        isA<AccountInactiveException>(),
      );
      expect(
        ErrorMapper.map(const sb.PostgrestException(
          message: 'Autenticación de usuario requerida',
          code: '42501',
        )),
        isA<SessionRevokedException>(),
      );
      expect(
        ErrorMapper.map(const sb.PostgrestException(
          message: 'Sesión revocada por cambio de contraseña',
          code: '42501',
        )),
        isA<SessionRevokedException>(),
      );
      expect(
        ErrorMapper.map(const sb.PostgrestException(
          message: 'La carrera no pertenece al conductor',
          code: '42501',
        )),
        isA<UnauthorizedActionException>(),
      );
      expect(
        ErrorMapper.map(const SocketException('offline')),
        isA<NetworkOrServerException>(),
      );
      expect(
        ErrorMapper.map(TimeoutException('timeout')),
        isA<NetworkOrServerException>(),
      );
      expect(
        ErrorMapper.map(
            const sb.PostgrestException(message: '500', code: '500')),
        isA<NetworkOrServerException>(),
      );
    });

    test(
        'DriverRidesController triggers single signOut on SessionRevokedException',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()..nextSignInResult = _buildSession();
      final repo = _FakeRideRepository()
        ..nextFetchActiveRidesError = const SessionRevokedException();
      final realtime = _FakeRealtimeService();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
          rideDetailRepositoryProvider.overrideWithValue(repo),
          rideRealtimeServiceProvider.overrideWithValue(realtime),
          realtimeLoggerProvider.overrideWithValue((_) {}),
          fcmLoggerProvider.overrideWithValue((_) {}),
        ],
      );
      addTearDown(() async {
        await realtime.dispose();
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'secret');

      // Ensure DriverRidesController is initialized and triggers sync
      container.read(driverRidesControllerProvider);
      await Future<void>.delayed(const Duration(milliseconds: 50));

      expect(gateway.signOutCalls, 1);
      expect(realtime.disconnectCalls, greaterThanOrEqualTo(1));
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });

    test(
        'DriverRidesController preserves session on UnauthorizedActionException and NetworkOrServerException',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()..nextSignInResult = _buildSession();
      final repo = _FakeRideRepository()
        ..nextFetchActiveRidesError =
            const UnauthorizedActionException('No pertenece al conductor');
      final realtime = _FakeRealtimeService();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
          rideDetailRepositoryProvider.overrideWithValue(repo),
          rideRealtimeServiceProvider.overrideWithValue(realtime),
          realtimeLoggerProvider.overrideWithValue((_) {}),
          fcmLoggerProvider.overrideWithValue((_) {}),
        ],
      );
      addTearDown(() async {
        await realtime.dispose();
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'secret');

      final rides = container.read(driverRidesControllerProvider.notifier);
      container.read(driverRidesControllerProvider);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      await rides.syncNow(reason: 'test');
      expect(gateway.signOutCalls, 0);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.authenticated,
      );
      expect(
        container.read(driverRidesControllerProvider).errorMessage,
        isNotNull,
      );

      repo.nextFetchActiveRidesError =
          const NetworkOrServerException('Sin conexión');
      await rides.syncNow(reason: 'test');
      expect(gateway.signOutCalls, 0);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.authenticated,
      );
    });
  });

  group('Bloque C — completeForcedPasswordChange reauthentication', () {
    test(
        'completeForcedPasswordChange reauthenticates with newPassword and saves tokens',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession(mustChangePassword: true)
        ..nextReauthResult = _buildSession(
          accessToken: 'access-new',
          refreshToken: 'refresh-new',
          mustChangePassword: false,
        );
      final bff = _FakeBffAuthService();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bff),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'oldPassword');
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.mustChangePassword,
      );

      await auth.completeForcedPasswordChange(
        currentPassword: 'oldPassword',
        newPassword: 'NewPassword123!',
      );

      expect(bff.calls, 1);
      expect(gateway.reauthCalls, 1);
      expect(gateway.lastReauthPassword, 'NewPassword123!');
      final saved = await storage.loadTokens();
      expect(saved?.accessToken, 'access-new');
      expect(saved?.refreshToken, 'refresh-new');
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.authenticated,
      );
    });

    test(
        'completeForcedPasswordChange fails closed with signOut when reauth fails after password change',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession(mustChangePassword: true)
        ..nextReauthError = const NetworkOrServerException('reauth failed');
      final bff = _FakeBffAuthService();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bff),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'oldPassword');

      final err = await auth.completeForcedPasswordChange(
        currentPassword: 'oldPassword',
        newPassword: 'NewPassword123!',
      );

      expect(err, contains('Inicie sesión nuevamente'));
      expect(gateway.signOutCalls, 1);
      expect(await storage.loadTokens(), isNull);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });

    test(
        'completeForcedPasswordChange fails closed with signOut when saveTokens fails after reauth',
        () async {
      final store = _MemStore();
      final storage = _ThrowingSaveTokensStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession(mustChangePassword: true)
        ..nextReauthResult = _buildSession(
          accessToken: 'access-new',
          refreshToken: 'refresh-new',
          mustChangePassword: false,
        );
      final bff = _FakeBffAuthService();

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bff),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'oldPassword');

      final err = await auth.completeForcedPasswordChange(
        currentPassword: 'oldPassword',
        newPassword: 'NewPassword123!',
      );

      expect(err, isNotNull);
      expect(gateway.signOutCalls, 1);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });

    test(
        'completeForcedPasswordChange keeps mustChangePassword when BFF fails before changing password',
        () async {
      final store = _MemStore();
      final storage = SecureSessionStorage(store);
      final gateway = _FakeAuthGateway()
        ..nextSignInResult = _buildSession(mustChangePassword: true);
      final bff = _FakeBffAuthService()
        ..nextError = const NetworkOrServerException('timeout');

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(storage),
          authGatewayProvider.overrideWithValue(gateway),
          bffAuthServiceProvider.overrideWithValue(bff),
          pushGatewayProvider.overrideWithValue(_FakePushGateway()),
          deviceTokenRegistrarProvider
              .overrideWithValue(_FakeDeviceTokenRegistrar()),
        ],
      );
      addTearDown(() async {
        await gateway.dispose();
        container.dispose();
      });

      final auth = container.read(authControllerProvider.notifier);
      await auth.signIn(email: 'moto@jat.com', password: 'oldPassword');

      final err = await auth.completeForcedPasswordChange(
        currentPassword: 'oldPassword',
        newPassword: 'NewPassword123!',
      );

      expect(err, 'timeout');
      expect(gateway.reauthCalls, 0);
      expect(gateway.signOutCalls, 0);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.mustChangePassword,
      );
    });
  });
}
