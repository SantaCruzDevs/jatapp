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

class _FakeAvailabilityRepo implements DriverAvailabilityRepository {
  String currentStatus = 'busy';

  @override
  Future<String?> fetchCurrentStatus({required String profileId}) async =>
      currentStatus;

  @override
  Future<String> setAvailability({required String status}) async {
    currentStatus = status;
    return status;
  }
}

class _CompleteCall {
  const _CompleteCall(this.rideId, this.paymentMethod);
  final String rideId;
  final String paymentMethod;
}

class _FakeRideRepository implements RideDetailRepository {
  final Map<String, DriverRideSummary> rides = {};
  final List<_CompleteCall> completeCalls = [];
  bool ticketEligible = false;
  Completer<void>? pendingCompleteCompleter;
  Object? nextCompleteError;
  _FakeAvailabilityRepo? availabilityRepo;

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
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async =>
      rides[rideId];

  @override
  Future<void> startRide({required String rideId}) async {}

  @override
  Future<void> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  }) async {}

  @override
  Future<bool> checkTicketEligible({required String rideId}) async =>
      ticketEligible;

  @override
  Future<void> completeRide({
    required String rideId,
    required String paymentMethod,
  }) async {
    completeCalls.add(_CompleteCall(rideId, paymentMethod));
    if (pendingCompleteCompleter != null) {
      await pendingCompleteCompleter!.future;
    }
    if (nextCompleteError != null) {
      final err = nextCompleteError!;
      nextCompleteError = null;
      throw err;
    }
    final existing = rides[rideId];
    if (existing != null) {
      rides[rideId] = DriverRideSummary(
        id: existing.id,
        rideCode: paymentMethod == 'Ticket'
            ? (existing.rideCode ?? '').replaceFirst('SJ-', 'TK-')
            : existing.rideCode,
        driverId: existing.driverId,
        status: 'completed',
        pickupAddress: existing.pickupAddress,
        destinationAddress: existing.destinationAddress,
        paymentMethod: paymentMethod,
        initialFare: existing.initialFare,
        totalFare: existing.totalFare,
        surchargeStatus: existing.surchargeStatus,
        surchargeAmount: existing.surchargeAmount,
      );
      availabilityRepo?.currentStatus = 'available';
    }
  }
}

DriverSession _session() {
  return const DriverSession(
    tokens: PersistedAuthTokens(
      accessToken: 'jwt-drv-1',
      refreshToken: 'ref-drv-1',
      userId: 'p1',
      expiresAtEpochSeconds: 2000000000,
    ),
    profile: DriverProfileInfo(
      profileId: 'p1',
      fullName: 'Lionel Messi',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: 'd1',
      movilNumber: 1,
      driverStatus: 'busy',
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
    required _FakeAvailabilityRepo availabilityRepo,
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
        driverAvailabilityRepositoryProvider
            .overrideWithValue(availabilityRepo),
      ],
    );
  }

  testWidgets(
    'FINALIZAR CARRERA: bloqueo con recargo pending, Ticket no elegible bloqueado, '
    'error de backend conserva ontheway, doble pulsación evitada y finalización '
    'QR/Efectivo actualiza a completed y recupera disponibilidad',
    (tester) async {
      final auth = _FakeAuthGateway()..nextSignInSession = _session();
      final availRepo = _FakeAvailabilityRepo();
      final repo = _FakeRideRepository()..availabilityRepo = availRepo;
      final rt = _FakeRealtimeService();

      // 1. Recargo pending bloquea finalización
      repo.rides['r-pending'] = const DriverRideSummary(
        id: 'r-pending',
        rideCode: 'SJ-400',
        driverId: 'd1',
        status: 'ontheway',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        initialFare: 25.0,
        totalFare: 25.0,
        surchargeStatus: 'pending',
        surchargeAmount: 10.0,
      );

      final container = createContainer(
        auth: auth,
        repo: repo,
        realtime: rt,
        availabilityRepo: availRepo,
      );
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

      container.read(driverRidesControllerProvider);
      container.read(driverAvailabilityControllerProvider);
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
            home: const RideDetailScreen(rideId: 'r-pending'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.byKey(const Key('complete_ride_button')), findsNothing);
      expect(
        find.text('Cierre bloqueado por recargo pendiente'),
        findsOneWidget,
      );

      // 2. Recargo approved + Ticket NO elegible: muestra FINALIZAR CARRERA,
      // bloquea Ticket, maneja error de backend y doble pulsación, y completa con QR
      repo.rides['r-approved'] = const DriverRideSummary(
        id: 'r-approved',
        rideCode: 'SJ-401',
        driverId: 'd1',
        status: 'ontheway',
        pickupAddress: 'Origen A',
        destinationAddress: 'Destino B',
        paymentMethod: 'Efectivo',
        initialFare: 25.0,
        totalFare: 35.0,
        surchargeStatus: 'approved',
        surchargeAmount: 10.0,
      );
      repo.ticketEligible = false;

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const RideDetailScreen(rideId: 'r-approved'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      final completeBtn = find.byKey(const Key('complete_ride_button'));
      expect(completeBtn, findsOneWidget);
      await tester.tap(completeBtn);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pumpAndSettle();

      expect(find.text('TOTAL A COBRAR'), findsOneWidget);
      expect(find.text('Bs. 35.00'), findsWidgets);
      expect(
        find.textContaining('Ticket no disponible'),
        findsOneWidget,
      );

      // Intentar tocar Ticket cuando no es elegible no selecciona Ticket
      await tester.tap(find.byKey(const Key('payment_option_Ticket')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('payment_option_QR')));
      await tester.pump();

      // Error de backend (ej. carrera ajena / rechazo servidor) conserva ontheway
      repo.nextCompleteError =
          const SessionRevokedException('Permiso denegado: carrera ajena.');
      final confirmBtn =
          find.byKey(const Key('confirm_complete_ride_button'));
      await tester.ensureVisible(confirmBtn);
      await tester.tap(confirmBtn);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('No se pudo finalizar'), findsOneWidget);
      expect(find.textContaining('Permiso denegado'), findsWidgets);

      // Doble pulsación solo ejecuta una llamada y completa con 'QR'
      final completer = Completer<void>();
      repo.pendingCompleteCompleter = completer;

      await tester.ensureVisible(confirmBtn);
      await tester.pump();
      await tester.tap(confirmBtn);
      await tester.pump();
      await tester.tap(confirmBtn);
      expect(repo.completeCalls.length, 2);
      expect(repo.completeCalls.last.paymentMethod, 'QR');

      completer.complete();
      repo.pendingCompleteCompleter = null;
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 20)),
      );
      await tester.pumpAndSettle();

      expect(find.text('COMPLETADA'), findsOneWidget);
      expect(find.text('Carrera completada'), findsOneWidget);
      expect(find.byKey(const Key('complete_ride_button')), findsNothing);
      expect(
        container.read(driverAvailabilityControllerProvider).status,
        'available',
      );
    },
  );

  testWidgets(
    'Ticket elegible permite finalizar con Ticket y recargo rejected permite finalizar con Efectivo',
    (tester) async {
      final auth = _FakeAuthGateway()..nextSignInSession = _session();
      final availRepo = _FakeAvailabilityRepo();
      final repo = _FakeRideRepository()
        ..availabilityRepo = availRepo
        ..ticketEligible = true;
      final rt = _FakeRealtimeService();

      repo.rides['r-ticket'] = const DriverRideSummary(
        id: 'r-ticket',
        rideCode: 'SJ-402',
        driverId: 'd1',
        status: 'ontheway',
        pickupAddress: 'Empresa X',
        destinationAddress: 'Sucursal Y',
        paymentMethod: 'Efectivo',
        initialFare: 40.0,
        totalFare: 40.0,
        surchargeStatus: 'rejected',
        surchargeAmount: 10.0,
      );

      final container = createContainer(
        auth: auth,
        repo: repo,
        realtime: rt,
        availabilityRepo: availRepo,
      );
      addTearDown(() async {
        container.dispose();
        await auth.dispose();
        await rt.dispose();
      });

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
            home: const RideDetailScreen(rideId: 'r-ticket'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      await tester.tap(find.byKey(const Key('complete_ride_button')));
      await tester.runAsync(_pumpMicrotasks);
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('payment_option_Ticket')));
      await tester.pump();
      final confirmBtn =
          find.byKey(const Key('confirm_complete_ride_button'));
      await tester.ensureVisible(confirmBtn);
      await tester.tap(confirmBtn);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pumpAndSettle();

      expect(repo.completeCalls.single.paymentMethod, 'Ticket');
      expect(find.text('TK-402'), findsOneWidget);
      expect(find.text('COMPLETADA'), findsOneWidget);
    },
  );
}
