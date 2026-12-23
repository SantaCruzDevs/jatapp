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
      null;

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

class _FakeRideRepository implements RideDetailRepository {
  final Map<String, DriverRideSummary> rides = {};
  final List<String> startRideCalls = [];
  Completer<void>? pendingStartCompleter;
  Object? nextStartError;

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async {
    return rides.values
        .where(
          (r) =>
              r.driverId == driverId &&
              (r.status == 'assigned' || r.status == 'ontheway'),
        )
        .toList(growable: false);
  }

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async {
    return rides[rideId];
  }

  @override
  Future<void> startRide({required String rideId}) async {
    startRideCalls.add(rideId);
    if (pendingStartCompleter != null) {
      await pendingStartCompleter!.future;
    }
    if (nextStartError != null) {
      final err = nextStartError!;
      nextStartError = null;
      throw err;
    }
    final existing = rides[rideId];
    if (existing != null) {
      rides[rideId] = DriverRideSummary(
        id: existing.id,
        status: 'ontheway',
        pickupAddress: existing.pickupAddress,
        destinationAddress: existing.destinationAddress,
        paymentMethod: existing.paymentMethod,
        totalFare: existing.totalFare,
        rideCode: existing.rideCode,
        driverId: existing.driverId,
      );
    }
  }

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

DriverSession _session() {
  return const DriverSession(
    tokens: PersistedAuthTokens(
      accessToken: 'jwt-drv-2',
      refreshToken: 'ref-drv-2',
      userId: 'p2',
      expiresAtEpochSeconds: 2000000000,
    ),
    profile: DriverProfileInfo(
      profileId: 'p2',
      fullName: 'Moto 2',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: 'd2',
      movilNumber: 2,
      driverStatus: 'available',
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
    required _FakeRideRepository repo,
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
        rideDetailRepositoryProvider.overrideWithValue(repo),
        rideRealtimeServiceProvider.overrideWithValue(realtime),
      ],
    );
  }

  testWidgets(
    'RideDetailScreen muestra INICIAR CARRERA en assigned, bloquea duplicados, '
    'conserva estado ante error y transiciona a ontheway tras confirmación',
    (tester) async {
      final auth = _FakeAuthGateway()..nextSignInSession = _session();
      final repo = _FakeRideRepository();
      final rt = _FakeRealtimeService();
      repo.rides['r1'] = const DriverRideSummary(
        id: 'r1',
        rideCode: 'SJ-201',
        driverId: 'd2',
        status: 'assigned',
        pickupAddress: 'Plaza 24 de Septiembre',
        destinationAddress: 'Equipetrol Norte',
        paymentMethod: 'Efectivo',
        totalFare: 25.0,
      );

      final container = createContainer(auth: auth, repo: repo, realtime: rt);
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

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
            home: const RideDetailScreen(rideId: 'r1'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('ASIGNADA'), findsOneWidget);
      final startBtnFinder = find.byKey(const Key('start_ride_button'));
      expect(startBtnFinder, findsOneWidget);
      expect(find.text('INICIAR CARRERA'), findsOneWidget);
      expect(find.text('FINALIZAR CARRERA'), findsNothing);

      // Caso 1: Error del backend conserva 'assigned' y muestra banner
      repo.nextStartError = NetworkOrServerException(
        'Capacidad operativa excedida: El motoquero ya tiene una carrera en curso (En Camino).',
      );
      await tester.tap(startBtnFinder);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('ASIGNADA'), findsOneWidget);
      expect(find.text('No se pudo completar la acción'), findsOneWidget);
      expect(find.textContaining('Capacidad operativa excedida'), findsOneWidget);

      // Caso 2: En curso bloquea pulsaciones duplicadas y luego transiciona a ontheway
      final completer = Completer<void>();
      repo.pendingStartCompleter = completer;

      await tester.tap(startBtnFinder);
      await tester.pump();
      // Segundo tap mientras está enviando no genera otra llamada
      await tester.tap(startBtnFinder);
      expect(repo.startRideCalls.length, 2);

      completer.complete();
      repo.pendingStartCompleter = null;
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('EN CAMINO'), findsOneWidget);
      expect(find.text('FINALIZAR CARRERA'), findsOneWidget);
      expect(find.text('SOLICITAR AJUSTE DE TARIFA'), findsOneWidget);
      expect(find.text('INICIAR CARRERA'), findsNothing);
    },
  );

  testWidgets(
    'RideDetailScreen en estado completed no muestra acciones operativas',
    (tester) async {
      final auth = _FakeAuthGateway()..nextSignInSession = _session();
      final repo = _FakeRideRepository();
      final rt = _FakeRealtimeService();
      repo.rides['r2'] = const DriverRideSummary(
        id: 'r2',
        rideCode: 'SJ-202',
        driverId: 'd2',
        status: 'completed',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        paymentMethod: 'QR',
        totalFare: 30.0,
      );

      final container = createContainer(auth: auth, repo: repo, realtime: rt);
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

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
            home: const RideDetailScreen(rideId: 'r2'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('COMPLETADA'), findsOneWidget);
      expect(find.text('Carrera completada'), findsOneWidget);
      expect(find.text('INICIAR CARRERA'), findsNothing);
      expect(find.text('FINALIZAR CARRERA'), findsNothing);
    },
  );
}
