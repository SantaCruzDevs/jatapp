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
import 'package:jat_driver/features/home/data/driver_availability_repository.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/data/ride_realtime_service.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:jat_driver/features/tickets/application/driver_tickets_controller.dart';
import 'package:jat_driver/features/tickets/data/supabase_driver_tickets_repository.dart';
import 'package:jat_driver/features/tickets/domain/driver_ticket_models.dart';
import 'package:jat_driver/features/tickets/presentation/driver_tickets_screen.dart';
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
  final Map<String, DriverRideSummary> byId = {};

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async =>
      const [];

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
  @override
  Future<RideHistoryPage> fetchCompletedRides({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit = 20,
  }) async =>
      const RideHistoryPage(items: [], hasMore: false);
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

class _FakeTicketsRepository implements DriverTicketsRepository {
  int summaryCalls = 0;
  int ridesCalls = 0;
  final List<DriverTicketsCursor?> cursorsUsed = [];

  Future<DriverTicketSummary> Function()? summaryHandler;
  Future<DriverTicketsPage> Function({
    required String driverId,
    DriverTicketsCursor? cursor,
    int limit,
  })? ridesHandler;

  @override
  Future<DriverTicketSummary> fetchPendingTicketsSummary() async {
    summaryCalls++;
    if (summaryHandler != null) return summaryHandler!();
    return const DriverTicketSummary(ticketPendingAmount: 0);
  }

  @override
  Future<DriverTicketsPage> fetchTicketRides({
    required String driverId,
    DriverTicketsCursor? cursor,
    int limit = 20,
  }) async {
    ridesCalls++;
    cursorsUsed.add(cursor);
    if (ridesHandler != null) {
      return ridesHandler!(driverId: driverId, cursor: cursor, limit: limit);
    }
    return const DriverTicketsPage(items: [], hasMore: false);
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
  group('DriverTicketItem stage classification', () {
    const baseRide = DriverRideSummary(
      id: 'r-1',
      status: 'completed',
      pickupAddress: 'Origen',
      destinationAddress: 'Destino',
      rideCode: 'TK-2612-0001',
      paymentMethod: 'Ticket',
      totalFare: 35,
      createdAt: '2026-12-21T15:00:00Z',
    );

    test('clasifica pendiente, pendiente pago, pagado, rendido y desconocido sin falsos pagados', () {
      const pending = DriverTicketItem(ride: baseRide, isSettled: false);
      expect(pending.stage, TicketSettlementStage.pendingSettlement);

      const pendingPay = DriverTicketItem(
        ride: baseRide,
        isSettled: true,
        settlementId: 's-1',
        settlement: DriverSettlementRef(
          id: 's-1',
          settlementStatus: 'closed',
          paymentStatus: 'pending_payment',
        ),
      );
      expect(pendingPay.stage, TicketSettlementStage.inSettlementPendingPayment);

      const paid = DriverTicketItem(
        ride: baseRide,
        isSettled: true,
        settlementId: 's-2',
        settlement: DriverSettlementRef(
          id: 's-2',
          settlementStatus: 'closed',
          paymentStatus: 'paid',
          paidAt: '2026-12-21T18:00:00Z',
          renditionReference: 'COMP-101',
        ),
      );
      expect(paid.stage, TicketSettlementStage.settledPaid);
      expect(paid.effectiveReference, 'COMP-101');

      const renditionReceived = DriverTicketItem(
        ride: baseRide,
        isSettled: true,
        settlementId: 's-3',
        settlement: DriverSettlementRef(
          id: 's-3',
          settlementStatus: 'closed',
          paymentStatus: 'rendition_received',
          renditionReceivedAt: '2026-12-21T19:00:00Z',
        ),
      );
      expect(renditionReceived.stage, TicketSettlementStage.settledPaid);

      // Estado desconocido o sin settlement -> neutral, nunca pagado
      const missingRef = DriverTicketItem(
        ride: baseRide,
        isSettled: true,
        settlementId: 's-missing',
      );
      expect(missingRef.stage, TicketSettlementStage.unknown);

      const weirdStatus = DriverTicketItem(
        ride: baseRide,
        isSettled: true,
        settlementId: 's-4',
        settlement: DriverSettlementRef(
          id: 's-4',
          settlementStatus: 'draft',
          paymentStatus: 'weird',
        ),
      );
      expect(weirdStatus.stage, TicketSettlementStage.unknown);
    });
  });

  group('DriverTicketsController anti-loop, paginación y auth', () {
    late _MemStore store;
    late _FakeAuthGateway authGateway;
    late _FakePushGateway pushGateway;
    late _FakeRealtimeService realtimeService;
    late _FakeRideRepository rideRepo;
    late _FakeHistoryRepository historyRepo;
    late _FakeTicketsRepository ticketsRepo;

    setUp(() {
      store = _MemStore();
      authGateway = _FakeAuthGateway();
      pushGateway = _FakePushGateway();
      realtimeService = _FakeRealtimeService();
      rideRepo = _FakeRideRepository();
      historyRepo = _FakeHistoryRepository();
      ticketsRepo = _FakeTicketsRepository();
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
          driverTicketsRepositoryProvider.overrideWithValue(ticketsRepo),
          fcmLoggerProvider.overrideWithValue((_) {}),
          fcmRetryDelayProvider.overrideWithValue(Duration.zero),
        ],
      );
    }

    testWidgets(
      'Integración Balance -> Mis Tickets, sin ciclos en rebuild/filtro, paginación y detalle',
      (tester) async {
        final session = _driverSession();
        authGateway.sessionToRestore = session;
        await SecureSessionStorage(store).saveTokens(session.tokens);

        const pendingRide = DriverRideSummary(
          id: 't-p1',
          status: 'completed',
          pickupAddress: 'Origen Pendiente',
          destinationAddress: 'Destino Pendiente',
          rideCode: 'TK-2612-0001',
          driverId: 'drv-1',
          paymentMethod: 'Ticket',
          totalFare: 45,
          createdAt: '2026-12-21T15:00:00Z',
        );
        const settledRide = DriverRideSummary(
          id: 't-s1',
          status: 'completed',
          pickupAddress: 'Origen Liquidado',
          destinationAddress: 'Destino Liquidado',
          rideCode: 'TK-2612-0002',
          driverId: 'drv-1',
          paymentMethod: 'Ticket',
          totalFare: 50,
          createdAt: '2026-12-20T15:00:00Z',
        );
        rideRepo.byId['t-p1'] = pendingRide;

        ticketsRepo.summaryHandler = () async => const DriverTicketSummary(
              ticketPendingAmount: 45,
              ticketSettledAmount: 50,
              ticketTotalAmount: 95,
            );
        ticketsRepo.ridesHandler = ({
          required driverId,
          cursor,
          limit = 20,
        }) async {
          if (cursor == null) {
            return const DriverTicketsPage(
              items: [
                DriverTicketItem(ride: pendingRide, isSettled: false),
              ],
              hasMore: true,
              nextCursor: DriverTicketsCursor(
                createdAt: '2026-12-21T15:00:00Z',
                id: 't-p1',
              ),
            );
          }
          // Segunda página (incluye duplicado t-p1 para verificar deduplicación + t-s1)
          return const DriverTicketsPage(
            items: [
              DriverTicketItem(ride: pendingRide, isSettled: false),
              DriverTicketItem(
                ride: settledRide,
                isSettled: true,
                settlementId: 'set-1',
                settlement: DriverSettlementRef(
                  id: 'set-1',
                  settlementStatus: 'closed',
                  paymentStatus: 'paid',
                  paidAt: '2026-12-21T10:00:00Z',
                  renditionReference: 'LIQ-88',
                ),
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

        // Navegar a Balance y abrir Mis Tickets
        await tester.tap(find.text('Balance'));
        await tester.pumpAndSettle();
        expect(find.text('Mis Tickets'), findsOneWidget);

        await tester.tap(find.text('Mis Tickets'));
        await tester.pumpAndSettle();

        // Carga inicial exacta: 1 summary + 1 rides
        expect(ticketsRepo.summaryCalls, 1);
        expect(ticketsRepo.ridesCalls, 1);
        expect(find.text('Bs. 45.00'), findsWidgets);
        expect(find.text('TK-2612-0001'), findsOneWidget);
        expect(find.text('PENDIENTE DE LIQUIDACIÓN'), findsOneWidget);

        // Cargar siguiente página -> NO vuelve a llamar summary
        await tester.tap(find.text('Cargar más tickets'));
        await tester.pumpAndSettle();
        expect(ticketsRepo.summaryCalls, 1);
        expect(ticketsRepo.ridesCalls, 2);
        expect(
          ticketsRepo.cursorsUsed.last,
          const DriverTicketsCursor(
            createdAt: '2026-12-21T15:00:00Z',
            id: 't-p1',
          ),
        );
        // Deduplicado t-p1
        expect(
          container.read(driverTicketsControllerProvider).items.length,
          2,
        );

        // Cambiar filtro Pendientes -> Liquidados -> Pendientes: 0 llamadas nuevas
        await tester.tap(find.text('Liquidados (1)'));
        await tester.pumpAndSettle();
        expect(find.text('TK-2612-0002'), findsOneWidget);
        expect(find.text('LIQUIDADO / PAGADO'), findsOneWidget);
        expect(find.text('Ref.: LIQ-88'), findsOneWidget);
        expect(ticketsRepo.summaryCalls, 1);
        expect(ticketsRepo.ridesCalls, 2);

        await tester.tap(find.text('Pendientes (1)'));
        await tester.pumpAndSettle();
        expect(ticketsRepo.summaryCalls, 1);
        expect(ticketsRepo.ridesCalls, 2);

        // Tap en ticket abre RideDetailScreen y back regresa a Mis Tickets
        await tester.tap(find.text('TK-2612-0001'));
        await tester.pumpAndSettle();
        expect(find.text('Detalle de Carrera'), findsOneWidget);

        await tester.tap(find.byIcon(Icons.arrow_back));
        await tester.pumpAndSettle();
        expect(find.text('Mis Tickets'), findsOneWidget);
        // No repitió carga al volver
        expect(ticketsRepo.summaryCalls, 1);
        expect(ticketsRepo.ridesCalls, 2);
      },
    );

    test('Single-flight bloquea doble toque simultáneo en refresh y error de paginación conserva datos', () async {
      final session = _driverSession();
      authGateway.sessionToRestore = session;
      await SecureSessionStorage(store).saveTokens(session.tokens);

      final completer = Completer<DriverTicketsPage>();
      ticketsRepo.ridesHandler = ({
        required driverId,
        cursor,
        limit = 20,
      }) async {
        if (cursor == null) {
          return completer.future;
        }
        throw const NetworkOrServerException('Fallo de red paginando');
      };

      final container = buildContainer();
      addTearDown(container.dispose);
      await container.read(authControllerProvider.notifier).restoreSession();

      final ctrl = container.read(driverTicketsControllerProvider.notifier);

      // Dos refresh simultáneos -> single-flight ejecuta solo 1 vez
      final f1 = ctrl.refresh();
      final f2 = ctrl.refresh();
      expect(ticketsRepo.ridesCalls, 1);
      expect(ticketsRepo.summaryCalls, 1);

      const ride1 = DriverRideSummary(
        id: 'r-keep',
        status: 'completed',
        pickupAddress: 'A',
        destinationAddress: 'B',
        rideCode: 'TK-KEEP',
        paymentMethod: 'Ticket',
        totalFare: 20,
        createdAt: '2026-12-21T15:00:00Z',
      );
      completer.complete(const DriverTicketsPage(
        items: [DriverTicketItem(ride: ride1, isSettled: false)],
        hasMore: true,
        nextCursor: DriverTicketsCursor(
          createdAt: '2026-12-21T15:00:00Z',
          id: 'r-keep',
        ),
      ));
      await Future.wait([f1, f2]);

      // Error en loadMore conserva los items previos
      await ctrl.loadMore();
      final state = container.read(driverTicketsControllerProvider);
      expect(state.items.length, 1);
      expect(state.items.first.ride.id, 'r-keep');
      expect(state.paginationErrorMessage, 'Fallo de red paginando');
    });

    test('Respuesta antigua (epoch) no sobrescribe refresh más reciente', () async {
      final session = _driverSession();
      authGateway.sessionToRestore = session;
      await SecureSessionStorage(store).saveTokens(session.tokens);

      final slowPage = Completer<DriverTicketsPage>();
      var callIdx = 0;
      ticketsRepo.ridesHandler = ({
        required driverId,
        cursor,
        limit = 20,
      }) async {
        callIdx++;
        if (callIdx == 1) return slowPage.future;
        return const DriverTicketsPage(items: [], hasMore: false);
      };

      final container = buildContainer();
      addTearDown(container.dispose);
      await container.read(authControllerProvider.notifier).restoreSession();
      final ctrl = container.read(driverTicketsControllerProvider.notifier);

      final first = ctrl.loadInitial();
      // Logout antes de que responda slowPage invalida epoch
      await container.read(authControllerProvider.notifier).signOut();
      slowPage.complete(const DriverTicketsPage(
        items: [
          DriverTicketItem(
            ride: DriverRideSummary(
              id: 'stale',
              status: 'completed',
              pickupAddress: 'X',
              destinationAddress: 'Y',
            ),
            isSettled: false,
          ),
        ],
        hasMore: false,
      ));
      await first;

      expect(container.read(driverTicketsControllerProvider).items, isEmpty);
    });

    testWidgets('Error de red muestra Reintentar y sesión expirada (42501/AccountInactive) ejecuta signOut', (tester) async {
      final session = _driverSession();
      authGateway.sessionToRestore = session;
      await SecureSessionStorage(store).saveTokens(session.tokens);

      var mode = 0; // 0=network error, 1=session revoked
      ticketsRepo.ridesHandler = ({
        required driverId,
        cursor,
        limit = 20,
      }) async {
        if (mode == 0) {
          throw const NetworkOrServerException('Sin internet');
        }
        throw const SessionRevokedException();
      };

      final container = buildContainer();
      addTearDown(container.dispose);
      await container.read(authControllerProvider.notifier).restoreSession();

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const DriverTicketsScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('No se pudieron cargar los tickets'), findsOneWidget);
      expect(find.text('Sin internet'), findsOneWidget);

      mode = 1;
      await tester.tap(find.text('Reintentar'));
      await tester.pumpAndSettle();

      expect(authGateway.signOutCalled, isTrue);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
      expect(container.read(driverTicketsControllerProvider).items, isEmpty);
    });
  });
}
