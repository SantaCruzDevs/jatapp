import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/home/presentation/driver_home_screen.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/application/driver_rides_controller.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:jat_driver/features/rides/presentation/ride_detail_screen.dart';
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
  DriverProfileInfo? nextValidatedProfile;

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  void emitEvent(AuthSessionEvent event) => _events.add(event);

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    return nextSignInSession!;
  }

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async {
    return nextRestoreSession;
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async {
    return nextValidatedProfile!;
  }

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async {
    return nextSignInSession!;
  }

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
  final StreamController<RemotePushMessage> fgController =
      StreamController<RemotePushMessage>.broadcast();

  @override
  Stream<RemotePushMessage> get onForegroundMessage => fgController.stream;

  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => const Stream.empty();

  @override
  Stream<String> get onTokenRefresh => const Stream.empty();

  @override
  Future<RemotePushMessage?> getInitialMessage() async => null;

  @override
  Future<String?> getToken() async => null;

  @override
  Future<void> initialize() async {}

  @override
  Future<bool> requestPermission() async => true;

  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {}

  Future<void> dispose() => fgController.close();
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
  final Map<String, List<DriverRideSummary>> ridesByDriver = {};
  final Map<String, DriverRideSummary?> rideById = {};
  final List<String> fetchCalls = [];
  Completer<List<DriverRideSummary>>? pendingFetchCompleter;
  Object? errorToThrow;

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async {
    fetchCalls.add(driverId);
    if (pendingFetchCompleter != null) {
      return pendingFetchCompleter!.future;
    }
    if (errorToThrow != null) {
      throw errorToThrow!;
    }
    return List<DriverRideSummary>.from(ridesByDriver[driverId] ?? const []);
  }

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async {
    return rideById[rideId];
  }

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

class _FakeRideRealtimeService implements RideRealtimeService {
  final StreamController<RideRealtimeConnectionStatus> statusController =
      StreamController<RideRealtimeConnectionStatus>.broadcast();
  final StreamController<RideRealtimeChangeEvent> changesController =
      StreamController<RideRealtimeChangeEvent>.broadcast();

  final List<String> connectedDriverIds = [];
  final List<String> updatedAuthTokens = [];
  int connectCount = 0;
  int disconnectCount = 0;

  @override
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream =>
      statusController.stream;

  @override
  Stream<RideRealtimeChangeEvent> get changeEvents => changesController.stream;

  @override
  Future<void> connect({
    required String driverId,
    String? accessToken,
  }) async {
    connectCount++;
    connectedDriverIds.add(driverId);
  }

  @override
  Future<void> updateAuth(String accessToken) async {
    updatedAuthTokens.add(accessToken);
  }

  @override
  Future<void> disconnect() async {
    disconnectCount++;
  }

  void emitStatus(RideRealtimeConnectionStatus status) =>
      statusController.add(status);

  void emitChange(RideRealtimeChangeEvent event) =>
      changesController.add(event);

  Future<void> dispose() async {
    await statusController.close();
    await changesController.close();
  }
}

DriverSession _makeSession({
  required String userId,
  required String driverId,
  required String accessToken,
  int movil = 1,
}) {
  return DriverSession(
    tokens: PersistedAuthTokens(
      accessToken: accessToken,
      refreshToken: 'ref_$userId',
      userId: userId,
    ),
    profile: DriverProfileInfo(
      profileId: userId,
      fullName: 'Driver $movil',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: driverId,
      movilNumber: movil,
      driverStatus: 'available',
    ),
  );
}

DriverRideSummary _makeRide(
  String id, {
  String status = 'assigned',
  String driverId = 'drv_a',
  String? rideCode,
  String? surchargeStatus,
}) {
  return DriverRideSummary(
    id: id,
    status: status,
    pickupAddress: 'Origen $id',
    destinationAddress: 'Destino $id',
    paymentMethod: 'Efectivo',
    totalFare: 25.0,
    rideCode: rideCode ?? 'JAT-$id',
    driverId: driverId,
    surchargeStatus: surchargeStatus,
  );
}

ProviderContainer _createContainer({
  required _FakeAuthGateway authGateway,
  required _FakeRideRepository rideRepo,
  required _FakeRideRealtimeService realtimeService,
  required _FakePushGateway pushGateway,
  DateTime Function()? clock,
  Duration debounce = const Duration(milliseconds: 20),
  Duration resumeThrottle = const Duration(seconds: 2),
  Duration pollingInterval = const Duration(milliseconds: 50),
}) {
  final store = _InMemoryKeyValueStore();
  return ProviderContainer(
    overrides: [
      envConfigProvider.overrideWithValue(
        const EnvConfig(
          environment: AppEnvironment.staging,
          supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          supabaseAnonKey: 'anon_test',
          bffBaseUrl: 'http://localhost:3100',
        ),
      ),
      secureKeyStoreProvider.overrideWithValue(store),
      secureStorageProvider.overrideWithValue(SecureSessionStorage(store)),
      authGatewayProvider.overrideWithValue(authGateway),
      bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
      pushGatewayProvider.overrideWithValue(pushGateway),
      deviceTokenRegistrarProvider.overrideWithValue(
        _FakeDeviceTokenRegistrar(),
      ),
      rideDetailRepositoryProvider.overrideWithValue(rideRepo),
      rideRealtimeServiceProvider.overrideWithValue(realtimeService),
      realtimeLoggerProvider.overrideWithValue((_) {}),
      fcmLoggerProvider.overrideWithValue((_) {}),
      ridesDebounceDurationProvider.overrideWithValue(debounce),
      ridesResumedThrottleProvider.overrideWithValue(resumeThrottle),
      ridesFallbackPollingIntervalProvider.overrideWithValue(pollingInterval),
      if (clock != null) ridesClockProvider.overrideWithValue(clock),
    ],
  );
}

Future<void> _pumpMicrotasks() async {
  await Future<void>.delayed(Duration.zero);
  await Future<void>.delayed(Duration.zero);
}

void main() {
  test(
    '1-3 & 5-7: Carga inicial, Realtime INSERT/UPDATE (asignación, cancelación, finalización, estado) y coalescing',
    () async {
      final authGw = _FakeAuthGateway();
      final repo = _FakeRideRepository();
      final rt = _FakeRideRealtimeService();
      final push = _FakePushGateway();

      repo.ridesByDriver['drv_a'] = [_makeRide('r1')];
      authGw.nextSignInSession = _makeSession(
        userId: 'u_a',
        driverId: 'drv_a',
        accessToken: 'jwt_a1',
      );

      final container = _createContainer(
        authGateway: authGw,
        rideRepo: repo,
        realtimeService: rt,
        pushGateway: push,
      );
      addTearDown(() async {
        container.dispose();
        await authGw.dispose();
        await rt.dispose();
        await push.dispose();
      });

      container.read(driverRidesControllerProvider);
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'a@jat.com', password: 'pw');
      await _pumpMicrotasks();

      expect(container.read(driverRidesControllerProvider).rides.length, 1);
      expect(rt.connectedDriverIds, ['drv_a']);

      // Caso 2 & 3: Nueva asignación / reasignación hacia el driver (ráfaga coalescida por debounce)
      repo.ridesByDriver['drv_a'] = [
        _makeRide('r1'),
        _makeRide('r2', status: 'assigned'),
      ];
      rt.emitChange(
        const RideRealtimeChangeEvent(eventType: 'INSERT', rideId: 'r2'),
      );
      rt.emitChange(
        const RideRealtimeChangeEvent(
          eventType: 'UPDATE',
          rideId: 'r2',
          status: 'ontheway',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final afterInsert = container.read(driverRidesControllerProvider);
      expect(afterInsert.rides.map((r) => r.id).toList(), ['r1', 'r2']);
      // Solo 1 consulta tras el debounce para la ráfaga de 2 eventos
      expect(repo.fetchCalls.length, 2);

      // Caso 5, 6 & 7: r1 cancelada/completada sale de la cola y r2 pasa a ontheway con recargo aprobado
      repo.ridesByDriver['drv_a'] = [
        _makeRide('r2', status: 'ontheway', surchargeStatus: 'approved'),
      ];
      rt.emitChange(
        const RideRealtimeChangeEvent(
          eventType: 'UPDATE',
          rideId: 'r1',
          status: 'cancelled',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final afterUpdate = container.read(driverRidesControllerProvider);
      expect(afterUpdate.rides.length, 1);
      expect(afterUpdate.rides.first.id, 'r2');
      expect(afterUpdate.rides.first.status, 'ontheway');
      expect(afterUpdate.rides.first.surchargeStatus, 'approved');
    },
  );

  test(
    '4 & 11: RT-F02-02 FCM RIDE_REASSIGNED_AWAY y reapertura (restoreSession) resincronizan desde Supabase',
    () async {
      final authGw = _FakeAuthGateway();
      final repo = _FakeRideRepository();
      final rt = _FakeRideRealtimeService();
      final push = _FakePushGateway();

      final store = _InMemoryKeyValueStore();
      await SecureSessionStorage(store).saveTokens(
        const PersistedAuthTokens(
          accessToken: 'jwt_old',
          refreshToken: 'ref_u_a',
          userId: 'u_a',
        ),
      );

      repo.ridesByDriver['drv_a'] = [_makeRide('r1')];
      authGw.nextRestoreSession = _makeSession(
        userId: 'u_a',
        driverId: 'drv_a',
        accessToken: 'jwt_restored',
      );

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(
            const EnvConfig(
              environment: AppEnvironment.staging,
              supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
              supabaseAnonKey: 'anon_test',
              bffBaseUrl: 'http://localhost:3100',
            ),
          ),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(SecureSessionStorage(store)),
          authGatewayProvider.overrideWithValue(authGw),
          bffAuthServiceProvider.overrideWithValue(_FakeBffAuthService()),
          pushGatewayProvider.overrideWithValue(push),
          deviceTokenRegistrarProvider.overrideWithValue(
            _FakeDeviceTokenRegistrar(),
          ),
          rideDetailRepositoryProvider.overrideWithValue(repo),
          rideRealtimeServiceProvider.overrideWithValue(rt),
          realtimeLoggerProvider.overrideWithValue((_) {}),
          fcmLoggerProvider.overrideWithValue((_) {}),
          ridesDebounceDurationProvider.overrideWithValue(
            const Duration(milliseconds: 20),
          ),
        ],
      );
      addTearDown(() async {
        container.dispose();
        await authGw.dispose();
        await rt.dispose();
        await push.dispose();
      });

      container.read(driverRidesControllerProvider);
      await container
          .read(notificationControllerProvider.notifier)
          .initializePushListeners();
      await container.read(authControllerProvider.notifier).restoreSession();
      await _pumpMicrotasks();

      expect(container.read(driverRidesControllerProvider).rides.length, 1);

      // Central reasigna r1 a Driver B; Driver A no recibe Realtime (RT-F02-02) pero recibe FCM
      repo.ridesByDriver['drv_a'] = const [];
      push.fgController.add(
        const RemotePushMessage(
          data: {
            'event_type': 'RIDE_REASSIGNED_AWAY',
            'event_key': 'ev_reassign_1',
            'ride_id': 'r1',
          },
        ),
      );
      await _pumpMicrotasks();

      expect(container.read(driverRidesControllerProvider).rides, isEmpty);
    },
  );

  test(
    '8-10: Pérdida/recuperación de conexión, fallback polling 45s en foreground, error temporal y AppLifecycleState.resumed',
    () async {
      final authGw = _FakeAuthGateway();
      final repo = _FakeRideRepository();
      final rt = _FakeRideRealtimeService();
      final push = _FakePushGateway();

      var fakeNow = DateTime(2026, 12, 18, 11, 0, 0);
      repo.ridesByDriver['drv_a'] = [_makeRide('r1')];
      authGw.nextSignInSession = _makeSession(
        userId: 'u_a',
        driverId: 'drv_a',
        accessToken: 'jwt_a1',
      );

      final container = _createContainer(
        authGateway: authGw,
        rideRepo: repo,
        realtimeService: rt,
        pushGateway: push,
        clock: () => fakeNow,
        pollingInterval: const Duration(milliseconds: 40),
      );
      addTearDown(() async {
        container.dispose();
        await authGw.dispose();
        await rt.dispose();
        await push.dispose();
      });

      final ctrl = container.read(driverRidesControllerProvider.notifier);
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'a@jat.com', password: 'pw');
      await _pumpMicrotasks();

      // Caso 8: Caída de conexión activa fallback polling y conserva última lista ante error temporal
      repo.errorToThrow = Exception('Timeout temporal');
      rt.emitStatus(RideRealtimeConnectionStatus.error);
      await Future<void>.delayed(const Duration(milliseconds: 65));

      final errState = container.read(driverRidesControllerProvider);
      expect(errState.connectionStatus, RideRealtimeConnectionStatus.error);
      expect(errState.rides.length, 1); // conserva última lista válida
      expect(errState.errorMessage, isNotNull);

      // Caso 9: Recuperación de conexión (subscribed) ejecuta resync y detiene polling
      repo.errorToThrow = null;
      repo.ridesByDriver['drv_a'] = [_makeRide('r1'), _makeRide('r3')];
      rt.emitStatus(RideRealtimeConnectionStatus.subscribed);
      await _pumpMicrotasks();

      final recState = container.read(driverRidesControllerProvider);
      expect(recState.connectionStatus, RideRealtimeConnectionStatus.subscribed);
      expect(recState.rides.map((r) => r.id).toList(), ['r1', 'r3']);
      expect(recState.errorMessage, isNull);

      final countBeforeIdle = repo.fetchCalls.length;
      await Future<void>.delayed(const Duration(milliseconds: 70));
      // Polling detenido cuando está subscribed
      expect(repo.fetchCalls.length, countBeforeIdle);

      // Caso 10: Regreso desde segundo plano con throttle de 2s
      repo.ridesByDriver['drv_a'] = [_makeRide('r3')];
      ctrl.onAppResumed();
      await _pumpMicrotasks();
      expect(
        container.read(driverRidesControllerProvider).rides.map((r) => r.id),
        ['r3'],
      );

      final countAfterResume = repo.fetchCalls.length;
      fakeNow = fakeNow.add(const Duration(seconds: 1));
      ctrl.onAppResumed(); // bloqueado por throttle < 2s
      await _pumpMicrotasks();
      expect(repo.fetchCalls.length, countAfterResume);

      fakeNow = fakeNow.add(const Duration(seconds: 2));
      ctrl.onAppResumed(); // permitido >= 2s
      await _pumpMicrotasks();
      expect(repo.fetchCalls.length, countAfterResume + 1);
    },
  );

  test(
    '12-16: tokenRefreshed (sin duplicar canal), logout, cambio de identidad y coalescing/anti-stale',
    () async {
      final authGw = _FakeAuthGateway();
      final repo = _FakeRideRepository();
      final rt = _FakeRideRealtimeService();
      final push = _FakePushGateway();

      repo.ridesByDriver['drv_a'] = [_makeRide('ra')];
      repo.ridesByDriver['drv_b'] = [_makeRide('rb', driverId: 'drv_b')];

      final sessionA = _makeSession(
        userId: 'u_a',
        driverId: 'drv_a',
        accessToken: 'jwt_a1',
        movil: 1,
      );
      authGw.nextSignInSession = sessionA;
      authGw.nextValidatedProfile = sessionA.profile;

      final container = _createContainer(
        authGateway: authGw,
        rideRepo: repo,
        realtimeService: rt,
        pushGateway: push,
      );
      addTearDown(() async {
        container.dispose();
        await authGw.dispose();
        await rt.dispose();
        await push.dispose();
      });

      final ctrl = container.read(driverRidesControllerProvider.notifier);
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'a@jat.com', password: 'pw');
      await _pumpMicrotasks();

      expect(rt.connectCount, 1);
      expect(container.read(driverRidesControllerProvider).rides.first.id, 'ra');

      // Caso 12 & 15: tokenRefreshed llama updateAuth sin recrear canal
      authGw.emitEvent(
        const AuthSessionEvent(
          type: AuthSessionEventType.tokenRefreshed,
          accessToken: 'jwt_a2',
          refreshToken: 'ref_u_a',
          userId: 'u_a',
        ),
      );
      await _pumpMicrotasks();
      expect(rt.connectCount, 1);
      expect(rt.updatedAuthTokens, ['jwt_a2']);

      // Caso 16: Solicitud lenta en vuelo descartada si ocurre logout antes de responder (anti-stale)
      final staleCompleter = Completer<List<DriverRideSummary>>();
      repo.pendingFetchCompleter = staleCompleter;
      final inFlight = ctrl.syncNow(reason: 'slow_a');
      final coalesced = ctrl.syncNow(reason: 'concurrent_a');
      expect(identical(inFlight, coalesced), isTrue);

      // Caso 13: Logout limpia canal y estado inmediatamente
      await container.read(authControllerProvider.notifier).signOut();
      await _pumpMicrotasks();

      staleCompleter.complete([_makeRide('stale_a')]);
      await _pumpMicrotasks();
      repo.pendingFetchCompleter = null;

      final afterLogout = container.read(driverRidesControllerProvider);
      expect(afterLogout.activeDriverId, isNull);
      expect(afterLogout.rides, isEmpty);
      expect(rt.disconnectCount, greaterThanOrEqualTo(1));

      // Caso 14: Login con otra identidad (drv_b) no filtra datos de drv_a
      authGw.nextSignInSession = _makeSession(
        userId: 'u_b',
        driverId: 'drv_b',
        accessToken: 'jwt_b1',
        movil: 2,
      );
      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'b@jat.com', password: 'pw');
      await _pumpMicrotasks();

      final stateB = container.read(driverRidesControllerProvider);
      expect(stateB.activeDriverId, 'drv_b');
      expect(stateB.rides.map((r) => r.id).toList(), ['rb']);
      expect(rt.connectedDriverIds, ['drv_a', 'drv_b']);
    },
  );

  testWidgets(
    'UI solo lectura: DriverHomeScreen muestra cola activa y RideDetailScreen reacciona a resync',
    (tester) async {
      final authGw = _FakeAuthGateway();
      final repo = _FakeRideRepository();
      final rt = _FakeRideRealtimeService();
      final push = _FakePushGateway();

      repo.ridesByDriver['drv_a'] = [
        _makeRide('r1', rideCode: 'SJ-101', status: 'assigned'),
      ];
      repo.rideById['r1'] =
          _makeRide('r1', rideCode: 'SJ-101', status: 'assigned');

      authGw.nextSignInSession = _makeSession(
        userId: 'u_a',
        driverId: 'drv_a',
        accessToken: 'jwt_a1',
      );

      final container = _createContainer(
        authGateway: authGw,
        rideRepo: repo,
        realtimeService: rt,
        pushGateway: push,
        pollingInterval: const Duration(seconds: 45),
      );
      addTearDown(() async {
        container.dispose();
        await authGw.dispose();
        await rt.dispose();
        await push.dispose();
      });

      container.read(driverRidesControllerProvider);
      await tester.runAsync(() async {
        await container
            .read(authControllerProvider.notifier)
            .signIn(email: 'a@jat.com', password: 'pw');
        await _pumpMicrotasks();
      });

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(home: DriverHomeScreen()),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('SJ-101'), findsOneWidget);
      expect(find.text('ASIGNADA'), findsOneWidget);
      expect(find.text('Origen: Origen r1'), findsOneWidget);
      expect(find.text('Conectando en vivo...'), findsOneWidget);

      rt.emitStatus(RideRealtimeConnectionStatus.subscribed);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('En vivo'), findsOneWidget);

      // RideDetailScreen refresca cuando ocurre un resync
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(home: RideDetailScreen(rideId: 'r1')),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('ASIGNADA'), findsOneWidget);

      repo.rideById['r1'] =
          _makeRide('r1', rideCode: 'SJ-101', status: 'cancelled');
      await tester.runAsync(() async {
        await container
            .read(driverRidesControllerProvider.notifier)
            .syncNow(reason: 'test_detail');
        await _pumpMicrotasks();
      });
      await tester.pump();
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('CANCELADA'), findsOneWidget);
    },
  );
}
