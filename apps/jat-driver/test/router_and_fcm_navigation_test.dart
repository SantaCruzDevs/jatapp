import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/app/router.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';
import 'package:jat_driver/features/rides/data/supabase_ride_repository.dart';
import 'package:jat_driver/features/rides/presentation/ride_detail_screen.dart';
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
  DriverSession? sessionOnSignIn;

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
      sessionOnSignIn!;

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async =>
      sessionOnSignIn!;

  @override
  Future<bool> signInWithGoogle() async => false;

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) =>
      throw UnimplementedError();

  @override
  Future<void> signOut() async {}

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async =>
      sessionToRestore!.profile;

  Future<void> dispose() => _events.close();
}

class _FakePushGateway implements PushMessagingGateway {
  RemotePushMessage? initialMessage;
  final StreamController<RemotePushMessage> fgCtrl =
      StreamController<RemotePushMessage>.broadcast();
  final StreamController<RemotePushMessage> openedCtrl =
      StreamController<RemotePushMessage>.broadcast();
  final List<Map<String, dynamic>> shownLocals = [];

  @override
  Future<void> initialize() async {}
  @override
  Future<bool> requestPermission() async => true;
  @override
  Future<String?> getToken() async => 'fcm_fake_router_test_12345';
  @override
  Stream<String> get onTokenRefresh => const Stream.empty();
  @override
  Stream<RemotePushMessage> get onForegroundMessage => fgCtrl.stream;
  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => openedCtrl.stream;
  @override
  Future<RemotePushMessage?> getInitialMessage() async => initialMessage;
  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {
    shownLocals.add(data);
  }

  Future<void> dispose() async {
    await fgCtrl.close();
    await openedCtrl.close();
  }
}

class _FakeRegistrar implements DeviceTokenRegistrar {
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
  _FakeRideRepo(this.rideToReturn);
  final DriverRideSummary? rideToReturn;

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async =>
      rideToReturn == null ? const [] : [rideToReturn!];

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async =>
      rideToReturn;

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

DriverSession _session({bool mustChangePassword = false}) {
  return DriverSession(
    tokens: const PersistedAuthTokens(
      accessToken: 'jwt_1',
      refreshToken: 'ref_1',
      userId: 'uid-1',
    ),
    profile: DriverProfileInfo(
      profileId: 'uid-1',
      fullName: 'Lionel Messi',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: mustChangePassword,
      driverId: 'drv-1',
      movilNumber: 1,
      driverStatus: 'available',
    ),
  );
}

void main() {
  testWidgets('GoRouter mantiene identidad estable, preserva pendingRideId en splash y mustChangePassword, y no destruye /rides/:rideId al consumir', (tester) async {
    final memStore = _MemStore();
    final secureStorage = SecureSessionStorage(memStore);
    await secureStorage.saveTokens(_session().tokens);

    final authGw = _FakeAuthGateway();
    final pushGw = _FakePushGateway()
      ..initialMessage = const RemotePushMessage(
        data: {
          'event_key': 'qa_fcm_03_init',
          'event_type': 'RIDE_ASSIGNED',
          'ride_id': '00000000-0000-4000-8000-000000000103',
        },
      );
    final logs = <String>[];

    final container = ProviderContainer(
      overrides: [
        envConfigProvider.overrideWithValue(const EnvConfig(
          environment: AppEnvironment.staging,
          supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          supabaseAnonKey: 'anon',
          bffBaseUrl: 'http://10.0.2.2:3100',
        )),
        secureKeyStoreProvider.overrideWithValue(memStore),
        secureStorageProvider.overrideWithValue(secureStorage),
        authGatewayProvider.overrideWithValue(authGw),
        pushGatewayProvider.overrideWithValue(pushGw),
        deviceTokenRegistrarProvider.overrideWithValue(_FakeRegistrar()),
        rideDetailRepositoryProvider.overrideWithValue(_FakeRideRepo(null)),
        fcmLoggerProvider.overrideWithValue((m) => logs.add('[JAT-FCM] $m')),
        fcmRetryDelayProvider.overrideWithValue(Duration.zero),
      ],
    );

    addTearDown(() async {
      container.dispose();
      await authGw.dispose();
      await pushGw.dispose();
    });

    final routerBefore = container.read(appRouterProvider);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(
          routerConfig: routerBefore,
        ),
      ),
    );
    await tester.pump();

    // Inicialmente en /splash mientras AuthStatus es initial
    expect(routerBefore.routerDelegate.currentConfiguration.uri.path, '/splash');

    // getInitialMessage() procesa el mensaje y preserva pendingRideId durante splash
    await container
        .read(notificationControllerProvider.notifier)
        .initializePushListeners();
    await tester.pump();
    expect(
      container.read(notificationControllerProvider).pendingRideId,
      '00000000-0000-4000-8000-000000000103',
    );
    expect(routerBefore.routerDelegate.currentConfiguration.uri.path, '/splash');

    // mustChangePassword mantiene su prioridad sin perder pendingRideId
    authGw.sessionToRestore = _session(mustChangePassword: true);
    await container.read(authControllerProvider.notifier).restoreSession();
    await tester.pumpAndSettle();
    expect(
      routerBefore.routerDelegate.currentConfiguration.uri.path,
      '/must-change-password',
    );
    expect(
      container.read(notificationControllerProvider).pendingRideId,
      '00000000-0000-4000-8000-000000000103',
    );

    // Al autenticarse sin mustChangePassword, navega a /rides/:rideId y consume pendingRideId
    authGw.sessionToRestore = _session(mustChangePassword: false);
    await container.read(authControllerProvider.notifier).restoreSession();
    await tester.pumpAndSettle();

    final routerAfter = container.read(appRouterProvider);
    expect(identical(routerBefore, routerAfter), isTrue);
    expect(
      routerAfter.routerDelegate.currentConfiguration.uri.path,
      '/rides/00000000-0000-4000-8000-000000000103',
    );
    // pendingRideId ya fue consumido por RideDetailScreen, pero la ruta NO fue destruida
    expect(container.read(notificationControllerProvider).pendingRideId, isNull);
    expect(find.byType(RideDetailScreen), findsOneWidget);
    expect(
      find.text('Carrera no encontrada o no asignada a tu cuenta.'),
      findsOneWidget,
    );

    // onMessageOpenedApp desde background navega a otro ride_id sin recrear GoRouter
    pushGw.openedCtrl.add(const RemotePushMessage(
      data: {
        'event_key': 'qa_fcm_02_bg',
        'event_type': 'RIDE_ASSIGNED',
        'ride_id': '00000000-0000-4000-8000-000000000102',
      },
    ));
    await tester.pumpAndSettle();
    expect(identical(routerBefore, container.read(appRouterProvider)), isTrue);
    expect(
      routerAfter.routerDelegate.currentConfiguration.uri.path,
      '/rides/00000000-0000-4000-8000-000000000102',
    );

    // Eventos duplicados en foreground no muestran alerta repetida ni provocan navegación no deseada
    const dupPayload = {
      'event_key': 'qa_dup_fg_1',
      'event_type': 'RIDE_ASSIGNED',
      'ride_id': '00000000-0000-4000-8000-000000000199',
    };
    pushGw.fgCtrl.add(const RemotePushMessage(data: dupPayload));
    pushGw.fgCtrl.add(const RemotePushMessage(data: dupPayload));
    await tester.pumpAndSettle();
    expect(pushGw.shownLocals.length, 1);
    expect(
      routerAfter.routerDelegate.currentConfiguration.uri.path,
      '/rides/00000000-0000-4000-8000-000000000102',
    );

    final joinedLogs = logs.join('\n');
    expect(joinedLogs, contains('Invocando getInitialMessage()'));
    expect(joinedLogs, contains('Resultado getInitialMessage(): mensaje presente'));
    expect(joinedLogs, contains('Entrada a _handleOpenedMessage()'));
    expect(joinedLogs, contains('pendingRideId asignado:'));
    expect(joinedLogs, contains('pendingRideId consumido:'));
    expect(joinedLogs, contains('Solicitud de navegación GoRouter:'));
    expect(joinedLogs, contains('Resultado de navegación: RideDetailScreen montado'));
  });
}
