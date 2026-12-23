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
import 'package:jat_driver/features/balance/application/driver_balance_controller.dart';
import 'package:jat_driver/features/balance/data/supabase_driver_balance_repository.dart';
import 'package:jat_driver/features/balance/domain/driver_balance_models.dart';
import 'package:jat_driver/features/balance/presentation/driver_balance_screen.dart';
import 'package:jat_driver/features/history/data/supabase_ride_history_repository.dart';
import 'package:jat_driver/features/history/domain/history_date_range.dart';
import 'package:jat_driver/features/history/domain/ride_history_models.dart';
import 'package:jat_driver/features/home/data/driver_availability_repository.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:jat_driver/features/tickets/data/supabase_driver_tickets_repository.dart';
import 'package:jat_driver/features/tickets/domain/driver_ticket_models.dart';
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
  Future<void> connect({required String driverId, String? accessToken}) async {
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

class _FakeHistoryRepository implements RideHistoryRepository {
  @override
  Future<RideHistoryPage> fetchCompletedRides({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit = 20,
  }) async =>
      const RideHistoryPage(items: [], hasMore: false);
}

class _FakeTicketsRepository implements DriverTicketsRepository {
  @override
  Future<DriverTicketSummary> fetchPendingTicketsSummary() async =>
      const DriverTicketSummary(ticketPendingAmount: 0);

  @override
  Future<DriverTicketsPage> fetchTicketRides({
    required String driverId,
    DriverTicketsCursor? cursor,
    int limit = 20,
  }) async =>
      const DriverTicketsPage(items: [], hasMore: false);
}

class _FakeBalanceRepository implements DriverBalanceRepository {
  int summaryCalls = 0;
  int settlementsCalls = 0;
  int itemsCalls = 0;
  final List<DriverSettlementsCursor?> cursorsUsed = [];
  final List<String> itemIdsRequested = [];

  Future<DriverCashSummary> Function()? summaryHandler;
  Future<DriverSettlementsPage> Function({
    required String driverId,
    DriverSettlementsCursor? cursor,
    int limit,
  })? settlementsHandler;
  Future<List<DriverSettlementItemDetail>> Function({
    required String settlementId,
  })? itemsHandler;

  @override
  Future<DriverCashSummary> fetchPendingSummary() async {
    summaryCalls++;
    if (summaryHandler != null) return summaryHandler!();
    return const DriverCashSummary(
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
  }

  @override
  Future<DriverSettlementsPage> fetchSettlements({
    required String driverId,
    DriverSettlementsCursor? cursor,
    int limit = 20,
  }) async {
    settlementsCalls++;
    cursorsUsed.add(cursor);
    if (settlementsHandler != null) {
      return settlementsHandler!(
        driverId: driverId,
        cursor: cursor,
        limit: limit,
      );
    }
    return const DriverSettlementsPage(items: [], hasMore: false);
  }

  @override
  Future<List<DriverSettlementItemDetail>> fetchSettlementItems({
    required String settlementId,
  }) async {
    itemsCalls++;
    itemIdsRequested.add(settlementId);
    if (itemsHandler != null) {
      return itemsHandler!(settlementId: settlementId);
    }
    return const [];
  }
}

DriverSession _driverSession({String driverId = 'drv-1'}) {
  return DriverSession(
    tokens: const PersistedAuthTokens(
      accessToken:
          'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3NjAwMDAwMDB9.sig',
      refreshToken: 'ref_1',
      userId: 'u-1',
    ),
    profile: DriverProfileInfo(
      profileId: 'u-1',
      fullName: 'Moto 1',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: false,
      driverId: driverId,
      movilNumber: 1,
      driverStatus: 'available',
    ),
  );
}

void main() {
  group('DriverBalanceScreen & DriverBalanceController', () {
    late _MemStore store;
    late _FakeAuthGateway authGateway;
    late _FakePushGateway pushGateway;
    late _FakeRealtimeService realtimeService;
    late _FakeBalanceRepository balanceRepo;

    setUp(() {
      store = _MemStore();
      authGateway = _FakeAuthGateway();
      pushGateway = _FakePushGateway();
      realtimeService = _FakeRealtimeService();
      balanceRepo = _FakeBalanceRepository();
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
          rideDetailRepositoryProvider.overrideWithValue(_FakeRideRepository()),
          rideHistoryRepositoryProvider
              .overrideWithValue(_FakeHistoryRepository()),
          driverTicketsRepositoryProvider
              .overrideWithValue(_FakeTicketsRepository()),
          driverBalanceRepositoryProvider.overrideWithValue(balanceRepo),
          fcmLoggerProvider.overrideWithValue((_) {}),
          fcmRetryDelayProvider.overrideWithValue(Duration.zero),
        ],
      );
    }

    testWidgets(
      'Balance vacío muestra Caja al día y Sin liquidaciones registradas con exactamente 2 consultas iniciales',
      (tester) async {
        tester.view.physicalSize = const Size(1080, 2400);
        tester.view.devicePixelRatio = 2.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final session = _driverSession();
        authGateway.sessionToRestore = session;
        await SecureSessionStorage(store).saveTokens(session.tokens);

        final container = buildContainer();
        addTearDown(container.dispose);
        await container.read(authControllerProvider.notifier).restoreSession();

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MaterialApp(
              theme: AppTheme.dark(),
              home: const DriverBalanceScreen(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(balanceRepo.summaryCalls, 1);
        expect(balanceRepo.settlementsCalls, 1);
        expect(balanceRepo.itemsCalls, 0);
        expect(find.text('Caja al día'), findsOneWidget);
        expect(find.text('Sin liquidaciones registradas'), findsOneWidget);
      },
    );

    testWidgets(
      'Balance completo: 80/20 Efectivo/QR/Ticket, filtros locales (0 consultas), paginación (1 consulta), detalle cacheado (1 -> 0 consultas) y refresh invalida caché',
      (tester) async {
        tester.view.physicalSize = const Size(1080, 2400);
        tester.view.devicePixelRatio = 2.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final session = _driverSession();
        authGateway.sessionToRestore = session;
        await SecureSessionStorage(store).saveTokens(session.tokens);

        balanceRepo.summaryHandler = () async => const DriverCashSummary(
              period: 'all',
              onlyPending: true,
              totalRides: 3,
              grossAmount: 100,
              driverShare80: 80,
              centralShare20: 20,
              cashAmount: 25,
              qrAmount: 15,
              ticketAmount: 60,
              ticketPendingAmount: 60,
              ticketSettledAmount: 0,
              netBalance: 40,
              resultType: BalanceResultType.motojatPaga,
              resultAmount: 40,
            );

        const s1 = DriverSettlementSummary(
          id: 'st-1',
          driverId: 'drv-1',
          totalRides: 2,
          grossAmount: 80,
          driverBaseShare: 64,
          cashCollected: 30,
          qrCollected: 0,
          ticketCollected: 50,
          bonusAmount: 0,
          discountAmount: 0,
          finalNetBalance: 34,
          resultType: BalanceResultType.motojatPaga,
          settlementStatus: 'closed',
          paymentStatus: 'paid',
          renditionReference: 'LIQ-001',
          createdAt: '2026-12-21T16:00:00Z',
        );
        const s2Voided = DriverSettlementSummary(
          id: 'st-2',
          driverId: 'drv-1',
          totalRides: 1,
          grossAmount: 30,
          driverBaseShare: 24,
          cashCollected: 30,
          qrCollected: 0,
          ticketCollected: 0,
          bonusAmount: 0,
          discountAmount: 0,
          finalNetBalance: -6,
          resultType: BalanceResultType.motoqueroRinde,
          settlementStatus: 'voided',
          paymentStatus: 'pending_rendition',
          voidReason: 'Error de corte QA',
          createdAt: '2026-12-20T16:00:00Z',
        );

        balanceRepo.settlementsHandler = ({
          required driverId,
          cursor,
          limit = 20,
        }) async {
          if (cursor == null) {
            return const DriverSettlementsPage(
              items: [s1],
              hasMore: true,
              nextCursor: DriverSettlementsCursor(
                createdAt: '2026-12-21T16:00:00Z',
                id: 'st-1',
              ),
            );
          }
          return const DriverSettlementsPage(
            items: [s2Voided],
            hasMore: false,
          );
        };

        balanceRepo.itemsHandler = ({required settlementId}) async {
          if (settlementId == 'st-1') {
            return const [
              DriverSettlementItemDetail(
                id: 'item-1',
                settlementId: 'st-1',
                rideId: 'r-1',
                fareAmountSnapshot: 50,
                driverPctSnapshot: 80,
                driverShareSnapshot: 40,
                paymentMethodSnapshot: 'Ticket',
                isVoided: false,
                rideCode: 'TK-2612-001',
              ),
            ];
          }
          return const [];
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

        // Cambiar a pestaña Balance -> carga inicial 1 + 1
        await tester.tap(find.text('Balance'));
        await tester.pumpAndSettle();

        expect(balanceRepo.summaryCalls, 1);
        expect(balanceRepo.settlementsCalls, 1);
        expect(find.text('MotoJAT te paga'), findsOneWidget);
        expect(find.text('Bs. 40.00'), findsOneWidget);
        expect(find.text('Bs. 100.00'), findsOneWidget);
        expect(find.text('Bs. 80.00'), findsOneWidget);
        expect(find.text('Bs. 20.00'), findsOneWidget);
        expect(find.text('Bs. 25.00'), findsOneWidget);
        expect(find.text('Bs. 15.00'), findsOneWidget);
        expect(find.text('Bs. 60.00'), findsOneWidget);
        expect(find.text('PAGADO'), findsOneWidget);
        expect(find.text('Ref.: LIQ-001'), findsOneWidget);

        // Cambiar a pestaña Inicio y volver a Balance -> 0 consultas
        await tester.tap(find.text('Inicio'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Balance'));
        await tester.pumpAndSettle();
        expect(balanceRepo.summaryCalls, 1);
        expect(balanceRepo.settlementsCalls, 1);

        // Load more -> 1 consulta de liquidaciones, 0 RPCs
        await tester.scrollUntilVisible(
          find.text('Cargar más liquidaciones'),
          300,
        );
        await tester.tap(find.text('Cargar más liquidaciones'));
        await tester.pumpAndSettle();
        expect(balanceRepo.summaryCalls, 1);
        expect(balanceRepo.settlementsCalls, 2);
        expect(find.text('ANULADO'), findsOneWidget);
        expect(find.text('Motivo anulación: Error de corte QA'), findsOneWidget);

        // Filtro local Anuladas -> 0 consultas
        await tester.scrollUntilVisible(find.text('Anuladas'), -300);
        await tester.tap(find.text('Anuladas'));
        await tester.pumpAndSettle();
        expect(find.text('ANULADO'), findsOneWidget);
        expect(find.text('PAGADO'), findsNothing);
        expect(balanceRepo.summaryCalls, 1);
        expect(balanceRepo.settlementsCalls, 2);

        // Volver a Todas y abrir detalle st-1 -> 1 consulta de items
        await tester.tap(find.text('Todas'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Ver detalle').first);
        await tester.pumpAndSettle();
        expect(balanceRepo.itemsCalls, 1);
        expect(find.text('Detalle de Liquidación'), findsOneWidget);
        expect(find.text('TK-2612-001'), findsOneWidget);

        // Cerrar y reabrir mismo detalle -> 0 consultas (caché)
        await tester.tap(find.byIcon(Icons.close));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Ver detalle').first);
        await tester.pumpAndSettle();
        expect(balanceRepo.itemsCalls, 1);
        await tester.tap(find.byIcon(Icons.close));
        await tester.pumpAndSettle();

        // Refresh -> 1 RPC + 1 settlements, e invalida caché de detalle
        await tester.tap(find.byIcon(Icons.refresh));
        await tester.pumpAndSettle();
        expect(balanceRepo.summaryCalls, 2);
        expect(balanceRepo.settlementsCalls, 3);
        expect(container.read(driverBalanceControllerProvider).itemsCache, isEmpty);
      },
    );

    test('Single-flight en refresh concurrente y descartado de respuesta obsoleta (epoch)', () async {
      final session = _driverSession();
      authGateway.sessionToRestore = session;
      await SecureSessionStorage(store).saveTokens(session.tokens);

      final completer = Completer<DriverCashSummary>();
      balanceRepo.summaryHandler = () => completer.future;

      final container = buildContainer();
      addTearDown(container.dispose);
      await container.read(authControllerProvider.notifier).restoreSession();

      final ctrl = container.read(driverBalanceControllerProvider.notifier);
      final f1 = ctrl.refresh();
      final f2 = ctrl.refresh();
      expect(balanceRepo.summaryCalls, 1);
      expect(balanceRepo.settlementsCalls, 1);

      // Logout invalida epoch antes de completar
      await container.read(authControllerProvider.notifier).signOut();
      completer.complete(const DriverCashSummary(
        period: 'all',
        onlyPending: true,
        totalRides: 5,
        grossAmount: 99,
        driverShare80: 79.2,
        centralShare20: 19.8,
        cashAmount: 0,
        qrAmount: 0,
        ticketAmount: 0,
        ticketPendingAmount: 0,
        ticketSettledAmount: 0,
        netBalance: 79.2,
        resultType: BalanceResultType.motojatPaga,
        resultAmount: 79.2,
      ));
      await Future.wait([f1, f2]);

      expect(container.read(driverBalanceControllerProvider).summary, isNull);
    });

    testWidgets('Error de red muestra Reintentar y sesión revocada / inactiva dispara signOut', (tester) async {
      final session = _driverSession();
      authGateway.sessionToRestore = session;
      await SecureSessionStorage(store).saveTokens(session.tokens);

      var mode = 0; // 0=network error, 1=session revoked
      balanceRepo.summaryHandler = () async {
        if (mode == 0) {
          throw const NetworkOrServerException('Sin conexión');
        }
        throw const AccountInactiveException();
      };

      final container = buildContainer();
      addTearDown(container.dispose);
      await container.read(authControllerProvider.notifier).restoreSession();

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const DriverBalanceScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('No se pudo cargar el balance'), findsOneWidget);
      expect(find.text('Sin conexión'), findsOneWidget);

      mode = 1;
      await tester.tap(find.text('Reintentar'));
      await tester.pumpAndSettle();

      expect(authGateway.signOutCalled, isTrue);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
      expect(container.read(driverBalanceControllerProvider).summary, isNull);
    });
  });
}
