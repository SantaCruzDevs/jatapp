import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/app/router.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/core/theme/app_theme.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/balance/data/supabase_driver_balance_repository.dart';
import 'package:jat_driver/features/balance/domain/driver_balance_models.dart';
import 'package:jat_driver/features/history/data/supabase_ride_history_repository.dart';
import 'package:jat_driver/features/history/domain/history_date_range.dart';
import 'package:jat_driver/features/history/domain/ride_history_models.dart';
import 'package:jat_driver/features/history/presentation/driver_history_screen.dart';
import 'package:jat_driver/features/home/data/driver_availability_repository.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:material_ui/material_ui.dart';

class _MemStore implements SecureKeyValueStore {
  final Map<String, String> data = {};
  @override
  Future<void> delete(String key) async => data.remove(key);
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

class _FakeAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();
  DriverSession? sessionToRestore;
  bool signOutCalled = false;

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async =>
      sessionToRestore;

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async =>
      sessionToRestore!;

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async =>
      sessionToRestore!;

  @override
  Future<bool> signInWithGoogle() async => false;

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> signOut() async {
    signOutCalled = true;
  }

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async =>
      sessionToRestore!.profile;

  Future<void> dispose() => _events.close();
}

class _FakePushGateway implements PushMessagingGateway {
  final StreamController<RemotePushMessage> _fg =
      StreamController<RemotePushMessage>.broadcast();
  final StreamController<RemotePushMessage> _open =
      StreamController<RemotePushMessage>.broadcast();

  @override
  Future<void> initialize() async {}
  @override
  Future<bool> requestPermission() async => false;
  @override
  Future<String?> getToken() async => null;
  @override
  Stream<String> get onTokenRefresh => const Stream.empty();
  @override
  Stream<RemotePushMessage> get onForegroundMessage => _fg.stream;
  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => _open.stream;
  @override
  Future<RemotePushMessage?> getInitialMessage() async => null;
  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {}
  Future<void> dispose() async {
    await _fg.close();
    await _open.close();
  }
}

class _FakeTokenRegistrar implements DeviceTokenRegistrar {
  @override
  Future<void> registerAndroidToken({
    required String accessToken,
    required String fcmToken,
    String? deviceId,
    String? installationId,
    bool takeover = false,
  }) async {}

  @override
  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
    String? installationId,
  }) async {}
}

class _FakeRealtimeService implements RideRealtimeService {
  final StreamController<RideRealtimeConnectionStatus> _statusCtrl =
      StreamController<RideRealtimeConnectionStatus>.broadcast();
  final StreamController<RideRealtimeChangeEvent> _changesCtrl =
      StreamController<RideRealtimeChangeEvent>.broadcast();

  @override
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream =>
      _statusCtrl.stream;

  @override
  Stream<RideRealtimeChangeEvent> get changeEvents => _changesCtrl.stream;

  @override
  Future<void> connect({
    required String driverId,
    String? accessToken,
  }) async {
    _statusCtrl.add(RideRealtimeConnectionStatus.subscribed);
  }

  @override
  Future<void> updateAuth(String accessToken) async {}

  @override
  Future<void> disconnect() async {}

  Future<void> dispose() async {
    await _statusCtrl.close();
    await _changesCtrl.close();
  }
}

class _FakeAvailabilityRepository implements DriverAvailabilityRepository {
  @override
  Future<String?> fetchCurrentStatus({required String profileId}) async =>
      'available';

  @override
  Future<String> setAvailability({required String status}) async => status;
}

class _FakeRideRepository implements RideDetailRepository {
  List<DriverRideSummary> activeRides = const [];
  final Map<String, DriverRideSummary> byId = {};

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async =>
      activeRides;

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async =>
      byId[rideId];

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

class _FakeHistoryRepository implements RideHistoryRepository {
  final List<
      ({String driverId, HistoryDateRange range, RideHistoryCursor? cursor})>
      calls = [];
  Future<RideHistoryPage> Function({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit,
  })? handler;

  @override
  Future<RideHistoryPage> fetchCompletedRides({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit = 20,
  }) async {
    calls.add((driverId: driverId, range: dateRange, cursor: cursor));
    if (handler != null) {
      return handler!(
        driverId: driverId,
        dateRange: dateRange,
        cursor: cursor,
        limit: limit,
      );
    }
    return const RideHistoryPage(items: [], hasMore: false);
  }
}

class _FakeBalanceRepository implements DriverBalanceRepository {
  @override
  Future<DriverCashSummary> fetchPendingSummary() async =>
      const DriverCashSummary(
        period: 'all',
        onlyPending: true,
        totalRides: 0,
        grossAmount: 0,
        driverShare80: 0,
        centralShare20: 0,
        cashAmount: 0,
        qrAmount: 0,
        ticketAmount: 0,
        ticketPendingAmount: 0,
        ticketSettledAmount: 0,
        netBalance: 0,
        resultType: BalanceResultType.conciliado,
        resultAmount: 0,
      );

  @override
  Future<DriverSettlementsPage> fetchSettlements({
    required String driverId,
    DriverSettlementsCursor? cursor,
    int limit = 20,
  }) async =>
      const DriverSettlementsPage(items: [], hasMore: false);

  @override
  Future<List<DriverSettlementItemDetail>> fetchSettlementItems({
    required String settlementId,
  }) async =>
      const [];
}

DriverSession _driverSession({
  required String userId,
  required String driverId,
  required int movilNumber,
}) {
  return DriverSession(
    tokens: PersistedAuthTokens(
      accessToken:
          'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3NjAwMDAwMDB9.sig',
      refreshToken: 'refresh_$driverId',
      userId: userId,
    ),
    profile: DriverProfileInfo(
      profileId: userId,
      fullName: 'Moto $movilNumber',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: driverId,
      movilNumber: movilNumber,
      driverStatus: 'available',
    ),
  );
}

void main() {
  group('HistoryDateRange (America/La_Paz UTC-4)', () {
    test('today calcula [00:00-04:00, día siguiente 00:00-04:00)', () {
      final range = HistoryDateRange.resolve(
        HistoryPeriodFilter.today,
        nowUtc: DateTime.utc(2026, 12, 22, 3, 30),
      );
      expect(range.startUtc, DateTime.utc(2026, 12, 21, 4, 0));
      expect(range.endUtc, DateTime.utc(2026, 12, 22, 4, 0));
    });

    test('week usa semana operativa Lunes a Domingo exclusivo', () {
      final range = HistoryDateRange.resolve(
        HistoryPeriodFilter.week,
        nowUtc: DateTime.utc(2026, 12, 27, 16, 0),
      );
      expect(range.startUtc, DateTime.utc(2026, 12, 21, 4, 0));
      expect(range.endUtc, DateTime.utc(2026, 12, 27, 4, 0));
    });

    test('month maneja cruce de año Dic -> Ene correctamente', () {
      final range = HistoryDateRange.resolve(
        HistoryPeriodFilter.month,
        nowUtc: DateTime.utc(2026, 12, 15, 14, 0),
      );
      expect(range.startUtc, DateTime.utc(2026, 12, 1, 4, 0));
      expect(range.endUtc, DateTime.utc(2027, 1, 1, 4, 0));
    });

    test('custom incluye todo el día final incluso si fechas llegan invertidas', () {
      final range = HistoryDateRange.resolve(
        HistoryPeriodFilter.custom,
        nowUtc: DateTime.utc(2026, 12, 21, 14, 0),
        customStart: DateTime(2026, 12, 18),
        customEnd: DateTime(2026, 12, 10),
      );
      expect(range.startUtc, DateTime.utc(2026, 12, 10, 4, 0));
      expect(range.endUtc, DateTime.utc(2026, 12, 19, 4, 0));
    });
  });

  group('Shell de navegación + Historial + Regresión', () {
    late _MemStore store;
    late _FakeAuthGateway authGateway;
    late _FakePushGateway pushGateway;
    late _FakeRealtimeService realtimeService;
    late _FakeRideRepository rideRepo;
    late _FakeHistoryRepository historyRepo;

    setUp(() {
      store = _MemStore();
      authGateway = _FakeAuthGateway();
      pushGateway = _FakePushGateway();
      realtimeService = _FakeRealtimeService();
      rideRepo = _FakeRideRepository();
      historyRepo = _FakeHistoryRepository();
    });

    tearDown(() async {
      await authGateway.dispose();
      await pushGateway.dispose();
      await realtimeService.dispose();
    });

    ProviderContainer buildContainer() {
      const env = EnvConfig(
        environment: AppEnvironment.staging,
        supabaseUrl: 'https://example.supabase.co',
        supabaseAnonKey: 'anon-test',
        bffBaseUrl: 'https://bff.example.com',
      );
      final secureStorage = SecureSessionStorage(store);
      return ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(store),
          secureStorageProvider.overrideWithValue(secureStorage),
          authGatewayProvider.overrideWithValue(authGateway),
          pushGatewayProvider.overrideWithValue(pushGateway),
          deviceTokenRegistrarProvider.overrideWithValue(_FakeTokenRegistrar()),
          rideRealtimeServiceProvider.overrideWithValue(realtimeService),
          driverAvailabilityRepositoryProvider.overrideWithValue(
            _FakeAvailabilityRepository(),
          ),
          rideDetailRepositoryProvider.overrideWithValue(rideRepo),
          rideHistoryRepositoryProvider.overrideWithValue(historyRepo),
          driverBalanceRepositoryProvider.overrideWithValue(
            _FakeBalanceRepository(),
          ),
          fcmLoggerProvider.overrideWithValue((_) {}),
          fcmRetryDelayProvider.overrideWithValue(Duration.zero),
        ],
      );
    }

    testWidgets(
      'Navegación Inicio -> Historial -> Balance -> Inicio conserva estado operativo y placeholder Balance sin datos falsos',
      (tester) async {
        final session = _driverSession(
          userId: 'u-1',
          driverId: 'drv-1',
          movilNumber: 1,
        );
        authGateway.sessionToRestore = session;
        await SecureSessionStorage(store).saveTokens(session.tokens);
        rideRepo.activeRides = const [
          DriverRideSummary(
            id: 'ride-act-1',
            status: 'assigned',
            pickupAddress: 'Plaza 24',
            destinationAddress: 'Ventura',
            rideCode: 'SJ-2612-009901',
            driverId: 'drv-1',
            totalFare: 25,
          ),
        ];
        historyRepo.handler = ({
          required driverId,
          required dateRange,
          cursor,
          limit = 20,
        }) async {
          return const RideHistoryPage(
            items: [
              DriverRideSummary(
                id: 'ride-hist-1',
                status: 'completed',
                pickupAddress: 'Origen Hist',
                destinationAddress: 'Destino Hist',
                rideCode: 'SJ-2612-000101',
                driverId: 'drv-1',
                paymentMethod: 'Efectivo',
                totalFare: 30,
                createdAt: '2026-12-21T15:00:00Z',
              ),
            ],
            hasMore: false,
          );
        };

        final container = buildContainer();
        addTearDown(container.dispose);

        await container.read(authControllerProvider.notifier).restoreSession();
        final router = container.read(appRouterProvider);

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp.router(
              theme: AppTheme.dark(),
              routerConfig: router,
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('SJ-2612-009901'), findsOneWidget);
        expect(find.byType(NavigationBar), findsOneWidget);
        expect(find.text('Inicio'), findsOneWidget);
        expect(find.text('Historial'), findsOneWidget);
        expect(find.text('Balance'), findsOneWidget);

        await tester.tap(find.text('Historial'));
        await tester.pumpAndSettle();
        expect(find.text('SJ-2612-000101'), findsOneWidget);
        expect(find.text('Bs. 30.00'), findsOneWidget);

        await tester.tap(find.text('Balance'));
        await tester.pumpAndSettle();
        expect(find.text('BALANCE PENDIENTE DE LIQUIDAR'), findsOneWidget);
        expect(find.text('Mis Tickets'), findsOneWidget);

        await tester.tap(find.text('Inicio'));
        await tester.pumpAndSettle();
        expect(find.text('SJ-2612-009901'), findsOneWidget);
      },
    );

    testWidgets(
      'Historial soporta lista vacía, paginación por cursor, datos nulos, error con reintento y tap a detalle',
      (tester) async {
        final session = _driverSession(
          userId: 'u-1',
          driverId: 'drv-1',
          movilNumber: 1,
        );
        authGateway.sessionToRestore = session;
        await SecureSessionStorage(store).saveTokens(session.tokens);

        var phase = 0;
        const ride1 = DriverRideSummary(
          id: 'r-1',
          status: 'completed',
          pickupAddress: 'Origen 1',
          destinationAddress: 'Destino 1',
          rideCode: 'SJ-2612-000201',
          driverId: 'drv-1',
          paymentMethod: 'QR',
          totalFare: 40,
          createdAt: '2026-12-21T16:00:00Z',
        );
        const rideNulls = DriverRideSummary(
          id: 'r-2',
          status: 'completed',
          pickupAddress: 'Origen Null',
          destinationAddress: 'Destino Null',
          rideCode: null,
          driverId: 'drv-1',
          paymentMethod: null,
          totalFare: null,
          createdAt: null,
        );
        rideRepo.byId['r-1'] = ride1;

        historyRepo.handler = ({
          required driverId,
          required dateRange,
          cursor,
          limit = 20,
        }) async {
          if (phase == 0) {
            return const RideHistoryPage(items: [], hasMore: false);
          }
          if (phase == 1) {
            throw const NetworkOrServerException('Sin conexión de prueba');
          }
          if (cursor == null) {
            return const RideHistoryPage(
              items: [ride1],
              hasMore: true,
              nextCursor: RideHistoryCursor(
                createdAt: '2026-12-21T16:00:00Z',
                id: 'r-1',
              ),
            );
          }
          return const RideHistoryPage(
            items: [rideNulls],
            hasMore: false,
          );
        };

        final container = buildContainer();
        addTearDown(container.dispose);
        await container.read(authControllerProvider.notifier).restoreSession();
        final router = container.read(appRouterProvider);

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp.router(
              theme: AppTheme.dark(),
              routerConfig: router,
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.text('Historial'));
        await tester.pumpAndSettle();

        expect(find.text('Sin carreras finalizadas'), findsOneWidget);

        phase = 1;
        await tester.tap(find.text('Esta semana'));
        await tester.pumpAndSettle();
        expect(find.text('No se pudo cargar el historial'), findsOneWidget);
        expect(find.text('Sin conexión de prueba'), findsOneWidget);

        phase = 2;
        await tester.tap(find.text('Reintentar'));
        await tester.pumpAndSettle();
        expect(find.text('SJ-2612-000201'), findsOneWidget);
        expect(find.text('Cargar más carreras'), findsOneWidget);

        await tester.tap(find.text('Cargar más carreras'));
        await tester.pumpAndSettle();
        expect(find.text('r-2'), findsOneWidget);
        expect(find.text('Bs. -'), findsOneWidget);
        expect(find.text('SIN MÉTODO'), findsOneWidget);

        await tester.tap(find.text('SJ-2612-000201'));
        await tester.pumpAndSettle();
        expect(find.text('Detalle de Carrera'), findsOneWidget);
        expect(find.text('SJ-2612-000201'), findsOneWidget);

        await tester.tap(find.byIcon(Icons.arrow_back));
        await tester.pumpAndSettle();
        expect(find.text('Cargar más carreras'), findsNothing);
        expect(find.text('SJ-2612-000201'), findsOneWidget);
      },
    );

    testWidgets(
      'Sesión expirada dispara signOut y aisla por driverId',
      (tester) async {
        final session1 = _driverSession(
          userId: 'u-1',
          driverId: 'drv-1',
          movilNumber: 1,
        );
        authGateway.sessionToRestore = session1;
        await SecureSessionStorage(store).saveTokens(session1.tokens);

        var throwRevoked = false;
        historyRepo.handler = ({
          required driverId,
          required dateRange,
          cursor,
          limit = 20,
        }) async {
          if (throwRevoked) {
            throw const SessionRevokedException();
          }
          return RideHistoryPage(
            items: [
              DriverRideSummary(
                id: 'ride-$driverId',
                status: 'completed',
                pickupAddress: 'A',
                destinationAddress: 'B',
                rideCode: 'CODE-$driverId',
                driverId: driverId,
                totalFare: 20,
                createdAt: '2026-12-21T16:00:00Z',
              ),
            ],
            hasMore: false,
          );
        };

        final container = buildContainer();
        addTearDown(container.dispose);
        await container.read(authControllerProvider.notifier).restoreSession();

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp(
              theme: AppTheme.dark(),
              home: const DriverHistoryScreen(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('CODE-drv-1'), findsOneWidget);
        expect(historyRepo.calls.last.driverId, 'drv-1');

        throwRevoked = true;
        await tester.tap(find.byIcon(Icons.refresh));
        await tester.pumpAndSettle();

        expect(authGateway.signOutCalled, isTrue);
        expect(
          container.read(authControllerProvider).status,
          AuthStatus.unauthenticated,
        );
      },
    );
  });
}
