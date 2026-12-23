import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/core/theme/app_theme.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/home/application/driver_availability_controller.dart';
import 'package:jat_driver/features/home/data/driver_availability_repository.dart';
import 'package:jat_driver/features/home/presentation/driver_home_screen.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/application/driver_rides_controller.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:material_ui/material_ui.dart';

class _InMemoryKeyValueStore implements SecureKeyValueStore {
  final Map<String, String> _data = {};

  @override
  Future<void> delete(String key) async => _data.remove(key);

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async => _data[key] = value;
}

class _FakeAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();

  DriverSession? nextSignInSession;
  DriverSession? nextRestoreSession;

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async =>
      nextSignInSession!;

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async =>
      nextRestoreSession;

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async =>
      nextSignInSession!.profile;

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async =>
      nextSignInSession!;

  @override
  Future<bool> signInWithGoogle() async => false;

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> signOut() async {}

  Future<void> dispose() => _events.close();
}

class _FakeBffAuthService implements BffAuthService {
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
  }) async =>
      true;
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

class _FakeTokenRegistrar implements DeviceTokenRegistrar {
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

class _FakeRideRepo implements RideDetailRepository {
  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async =>
      const [];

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
  final _status = StreamController<RideRealtimeConnectionStatus>.broadcast();
  final _changes = StreamController<RideRealtimeChangeEvent>.broadcast();

  @override
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream =>
      _status.stream;

  @override
  Stream<RideRealtimeChangeEvent> get changeEvents => _changes.stream;

  @override
  Future<void> connect({
    required String driverId,
    String? accessToken,
  }) async {
    _status.add(RideRealtimeConnectionStatus.subscribed);
  }

  @override
  Future<void> updateAuth(String accessToken) async {}

  @override
  Future<void> disconnect() async {
    _status.add(RideRealtimeConnectionStatus.disconnected);
  }

  Future<void> dispose() async {
    await _status.close();
    await _changes.close();
  }
}

class _FakeAvailabilityRepo implements DriverAvailabilityRepository {
  final List<String> calls = [];
  Completer<String>? pendingCompleter;
  Object? nextError;
  String? forcedResponse;
  String? currentBackendStatus;

  @override
  Future<String?> fetchCurrentStatus({required String profileId}) async =>
      currentBackendStatus;

  @override
  Future<String> setAvailability({required String status}) async {
    calls.add(status);
    if (pendingCompleter != null) {
      return pendingCompleter!.future;
    }
    if (nextError != null) {
      final err = nextError!;
      nextError = null;
      throw err;
    }
    return forcedResponse ?? status;
  }
}

DriverSession _sessionFor({
  required String profileId,
  required String driverId,
  required int movil,
  required String driverStatus,
  required String fullName,
}) {
  return DriverSession(
    tokens: PersistedAuthTokens(
      accessToken: 'jwt-$driverId',
      refreshToken: 'ref-$driverId',
      userId: profileId,
      expiresAtEpochSeconds: 2000000000,
    ),
    profile: DriverProfileInfo(
      profileId: profileId,
      fullName: fullName,
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: driverId,
      movilNumber: movil,
      driverStatus: driverStatus,
    ),
  );
}

Future<void> _pumpMicrotasks() async {
  await Future<void>.delayed(Duration.zero);
  await Future<void>.delayed(Duration.zero);
}

void main() {
  const stagingEnv = EnvConfig(
    environment: AppEnvironment.staging,
    supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
    supabaseAnonKey: 'anon-staging',
    bffBaseUrl: 'http://10.0.2.2:3100',
  );

  ProviderContainer createContainer({
    required _FakeAuthGateway auth,
    required _FakeAvailabilityRepo availabilityRepo,
    required _FakeRealtimeService realtime,
  }) {
    final store = _InMemoryKeyValueStore();
    return ProviderContainer(
      overrides: [
        envConfigProvider.overrideWithValue(stagingEnv),
        secureKeyStoreProvider.overrideWithValue(store),
        secureStorageProvider.overrideWithValue(SecureSessionStorage(store)),
        authGatewayProvider.overrideWithValue(auth),
        bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
        pushGatewayProvider.overrideWithValue(_FakePushGateway()),
        deviceTokenRegistrarProvider.overrideWithValue(_FakeTokenRegistrar()),
        fcmLoggerProvider.overrideWithValue((_) {}),
        realtimeLoggerProvider.overrideWithValue((_) {}),
        rideDetailRepositoryProvider.overrideWithValue(_FakeRideRepo()),
        rideRealtimeServiceProvider.overrideWithValue(realtime),
        driverAvailabilityRepositoryProvider
            .overrideWithValue(availabilityRepo),
      ],
    );
  }

  test(
    'Carga inicial, cambios available <-> offline, error conserva estado, '
    'bloqueo anti-duplicados y aislamiento entre cuentas',
    () async {
      final auth = _FakeAuthGateway();
      final repo = _FakeAvailabilityRepo();
      final rt = _FakeRealtimeService();
      final container = createContainer(
        auth: auth,
        availabilityRepo: repo,
        realtime: rt,
      );
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

      // 1 & 8: Carga inicial obtiene estado real del conductor (available)
      auth.nextSignInSession = _sessionFor(
        profileId: 'p1',
        driverId: 'd1',
        movil: 1,
        driverStatus: 'available',
        fullName: 'Moto 1',
      );
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'moto1@jat.com', password: 'pw');
      await _pumpMicrotasks();

      var state = container.read(driverAvailabilityControllerProvider);
      expect(state.status, 'available');
      expect(state.isAvailable, isTrue);
      expect(state.isUpdating, isFalse);

      // 2: Cambia correctamente a DESCONECTADO (offline)
      await container
          .read(driverAvailabilityControllerProvider.notifier)
          .toggleAvailability();
      state = container.read(driverAvailabilityControllerProvider);
      expect(repo.calls, ['offline']);
      expect(state.status, 'offline');
      expect(
        container.read(authControllerProvider).session?.profile.driverStatus,
        'offline',
      );

      // 3: Cambia correctamente a DISPONIBLE (available)
      await container
          .read(driverAvailabilityControllerProvider.notifier)
          .toggleAvailability();
      state = container.read(driverAvailabilityControllerProvider);
      expect(repo.calls, ['offline', 'available']);
      expect(state.status, 'available');

      // 4: Si RPC falla (ej. carreras activas), conserva estado anterior
      repo.nextError = NetworkOrServerException(
        'No puedes desconectarte mientras tienes carreras asignadas o en curso.',
      );
      await container
          .read(driverAvailabilityControllerProvider.notifier)
          .toggleAvailability();
      state = container.read(driverAvailabilityControllerProvider);
      expect(state.status, 'available');
      expect(state.isUpdating, isFalse);
      expect(
        state.errorMessage,
        contains('No puedes desconectarte'),
      );

      // 5 & 6: Solicitud en curso bloquea y evita duplicados
      final inflight = Completer<String>();
      repo.pendingCompleter = inflight;
      final firstCall = container
          .read(driverAvailabilityControllerProvider.notifier)
          .toggleAvailability();
      expect(
        container.read(driverAvailabilityControllerProvider).isUpdating,
        isTrue,
      );

      // Pulsación duplicada mientras está en curso
      final duplicateCall = container
          .read(driverAvailabilityControllerProvider.notifier)
          .toggleAvailability();
      expect(repo.calls.where((c) => c == 'offline').length, 3);

      inflight.complete('offline');
      await firstCall;
      await duplicateCall;
      repo.pendingCompleter = null;
      expect(
        container.read(driverAvailabilityControllerProvider).status,
        'offline',
      );
      expect(
        container.read(driverAvailabilityControllerProvider).isUpdating,
        isFalse,
      );

      // 9: Logout y posterior login con otra cuenta no mezclan estados
      await container.read(authControllerProvider.notifier).signOut();
      await _pumpMicrotasks();
      expect(
        container.read(driverAvailabilityControllerProvider).status,
        'offline',
      );

      auth.nextSignInSession = _sessionFor(
        profileId: 'p2',
        driverId: 'd2',
        movil: 2,
        driverStatus: 'available',
        fullName: 'Moto 2',
      );
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'moto2@jat.com', password: 'pw');
      await _pumpMicrotasks();

      expect(
        container.read(driverAvailabilityControllerProvider).status,
        'available',
      );
      expect(
        container.read(driverAvailabilityControllerProvider).errorMessage,
        isNull,
      );
    },
  );

  testWidgets(
    'UI DriverHomeScreen refleja disponibilidad confirmada, bloquea switch '
    'durante carga y muestra error al fallar RPC',
    (tester) async {
      final auth = _FakeAuthGateway();
      final repo = _FakeAvailabilityRepo();
      final rt = _FakeRealtimeService();
      final container = createContainer(
        auth: auth,
        availabilityRepo: repo,
        realtime: rt,
      );
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

      auth.nextSignInSession = _sessionFor(
        profileId: 'p1',
        driverId: 'd1',
        movil: 1,
        driverStatus: 'available',
        fullName: 'Moto 1',
      );

      container.read(driverRidesControllerProvider);
      await tester.runAsync(() async {
        await container
            .read(authControllerProvider.notifier)
            .signIn(email: 'moto1@jat.com', password: 'pw');
        await _pumpMicrotasks();
      });

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const DriverHomeScreen(),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('DISPONIBLE'), findsOneWidget);
      expect(find.text('Disponible para recibir carreras'), findsOneWidget);

      final switchFinder = find.byKey(const Key('driver_availability_switch'));
      expect(tester.widget<Switch>(switchFinder).value, isTrue);

      // En curso: switch bloqueado e indicador de carga visible
      final completer = Completer<String>();
      repo.pendingCompleter = completer;

      await tester.tap(switchFinder);
      await tester.pump();

      expect(find.text('Actualizando estado...'), findsOneWidget);
      expect(tester.widget<Switch>(switchFinder).onChanged, isNull);
      // Un segundo tap no genera llamada duplicada
      await tester.tap(switchFinder);
      expect(repo.calls, ['offline']);

      completer.complete('offline');
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();
      repo.pendingCompleter = null;

      expect(find.text('NO DISPONIBLE'), findsOneWidget);
      expect(find.text('No estás recibiendo carreras'), findsOneWidget);
      expect(tester.widget<Switch>(switchFinder).value, isFalse);

      // Error en RPC conserva 'offline' y muestra OperationalBanner
      repo.nextError = NetworkOrServerException('Error de red simulado');
      await tester.tap(switchFinder);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(tester.widget<Switch>(switchFinder).value, isFalse);
      expect(find.text('No se pudo actualizar disponibilidad'), findsOneWidget);
      expect(find.text('Error de red simulado'), findsOneWidget);
    },
  );

  testWidgets(
    'Estado busy muestra OCUPADO sin Cuenta no habilitada, bloquea switch y '
    'resincroniza a available al cambiar la cola de carreras',
    (tester) async {
      final auth = _FakeAuthGateway();
      final repo = _FakeAvailabilityRepo()..currentBackendStatus = 'busy';
      final rt = _FakeRealtimeService();
      final container = createContainer(
        auth: auth,
        availabilityRepo: repo,
        realtime: rt,
      );
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

      auth.nextSignInSession = _sessionFor(
        profileId: 'p2',
        driverId: 'd2',
        movil: 2,
        driverStatus: 'busy',
        fullName: 'Moto 2',
      );

      container.read(driverRidesControllerProvider);
      await tester.runAsync(() async {
        await container
            .read(authControllerProvider.notifier)
            .signIn(email: 'moto2@jat.com', password: 'pw');
        await _pumpMicrotasks();
      });

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const DriverHomeScreen(),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('OCUPADO'), findsOneWidget);
      expect(
        find.text('Tienes una carrera asignada o en curso'),
        findsOneWidget,
      );
      expect(find.text('Cuenta no habilitada'), findsNothing);
      final switchFinder = find.byKey(const Key('driver_availability_switch'));
      expect(tester.widget<Switch>(switchFinder).onChanged, isNull);

      // Al completarse carreras y resincronizar, drivers.status vuelve a available
      repo.currentBackendStatus = 'available';
      await tester.runAsync(() async {
        await container
            .read(driverRidesControllerProvider.notifier)
            .syncNow(reason: 'ride_completed');
        await _pumpMicrotasks();
      });
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('DISPONIBLE'), findsOneWidget);
      expect(tester.widget<Switch>(switchFinder).onChanged, isNotNull);
    },
  );
}
