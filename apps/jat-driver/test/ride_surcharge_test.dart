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

  void emitChange(RideRealtimeChangeEvent event) => _changes.add(event);

  Future<void> dispose() async {
    await _status.close();
    await _changes.close();
  }
}

class _SurchargeCall {
  const _SurchargeCall(this.rideId, this.amount, this.reason);
  final String rideId;
  final double amount;
  final String reason;
}

class _FakeRideRepository implements RideDetailRepository {
  final Map<String, DriverRideSummary> rides = {};
  final List<_SurchargeCall> surchargeCalls = [];
  Completer<void>? pendingSurchargeCompleter;
  Object? nextSurchargeError;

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
  Future<void> startRide({required String rideId}) async {}

  @override
  Future<void> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  }) async {
    surchargeCalls.add(_SurchargeCall(rideId, amount, reason));
    if (pendingSurchargeCompleter != null) {
      await pendingSurchargeCompleter!.future;
    }
    if (nextSurchargeError != null) {
      final err = nextSurchargeError!;
      nextSurchargeError = null;
      throw err;
    }
    final existing = rides[rideId];
    if (existing != null) {
      rides[rideId] = DriverRideSummary(
        id: existing.id,
        rideCode: existing.rideCode,
        driverId: existing.driverId,
        status: existing.status,
        pickupAddress: existing.pickupAddress,
        destinationAddress: existing.destinationAddress,
        paymentMethod: existing.paymentMethod,
        totalFare: existing.totalFare,
        surchargeStatus: 'pending',
        surchargeAmount: amount,
        surchargeReason: reason,
      );
    }
  }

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
        ridesDebounceDurationProvider.overrideWithValue(
          const Duration(milliseconds: 10),
        ),
        rideDetailRepositoryProvider.overrideWithValue(repo),
        rideRealtimeServiceProvider.overrideWithValue(realtime),
      ],
    );
  }

  testWidgets(
    'Solo carreras ontheway muestran formulario de recargo con Espera/Ruta/Peso, '
    'validaciones de monto/motivo, error RPC y bloqueo anti-duplicados',
    (tester) async {
      final auth = _FakeAuthGateway()..nextSignInSession = _session();
      final repo = _FakeRideRepository();
      final rt = _FakeRealtimeService();

      // 1: Carrera assigned NO muestra formulario de recargo
      repo.rides['r-assigned'] = const DriverRideSummary(
        id: 'r-assigned',
        rideCode: 'SJ-300',
        driverId: 'd2',
        status: 'assigned',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        totalFare: 20.0,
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
            home: const RideDetailScreen(rideId: 'r-assigned'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.byKey(const Key('request_surcharge_button')), findsNothing);

      // 2: Carrera ontheway muestra categorías Espera, Ruta y Peso
      repo.rides['r-ontheway'] = const DriverRideSummary(
        id: 'r-ontheway',
        rideCode: 'SJ-301',
        driverId: 'd2',
        status: 'ontheway',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        totalFare: 25.0,
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const RideDetailScreen(rideId: 'r-ontheway'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('Espera'), findsOneWidget);
      expect(find.text('Ruta'), findsOneWidget);
      expect(find.text('Peso'), findsOneWidget);
      expect(find.text('FINALIZAR CARRERA'), findsOneWidget);

      final submitBtn = find.byKey(const Key('request_surcharge_button'));
      await tester.ensureVisible(submitBtn);

      // 3 & 4: Validación de monto y motivo
      await tester.enterText(
        find.byKey(const Key('surcharge_amount_field')),
        '0',
      );
      await tester.tap(submitBtn);
      await tester.pump();
      expect(find.text('El monto debe ser mayor a 0.'), findsOneWidget);
      expect(find.text('Debe especificar un motivo válido.'), findsOneWidget);
      expect(repo.surchargeCalls, isEmpty);

      await tester.enterText(
        find.byKey(const Key('surcharge_amount_field')),
        '6000',
      );
      await tester.tap(submitBtn);
      await tester.pump();
      expect(
        find.text('El monto máximo permitido es Bs. 5,000.00.'),
        findsOneWidget,
      );

      // 6: Error RPC conserva estado sin recargo pendiente
      await tester.tap(find.byKey(const Key('surcharge_category_Ruta')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('surcharge_amount_field')),
        '15',
      );
      await tester.enterText(
        find.byKey(const Key('surcharge_reason_field')),
        'Desvío por bloqueo',
      );
      repo.nextSurchargeError = NetworkOrServerException('Error simulado RPC');
      await tester.tap(submitBtn);
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('No se pudo completar la acción'), findsOneWidget);
      expect(find.text('Error simulado RPC'), findsOneWidget);

      // 5, 7 & 8: Solicitud exitosa con bloqueo anti-duplicados -> pending
      final completer = Completer<void>();
      repo.pendingSurchargeCompleter = completer;

      await tester.ensureVisible(submitBtn);
      await tester.pump();
      await tester.tap(submitBtn);
      await tester.pump();
      // Segundo tap mientras envía no duplica llamada
      await tester.tap(submitBtn);
      expect(repo.surchargeCalls.length, 2);
      expect(repo.surchargeCalls.last.amount, 15.0);
      expect(repo.surchargeCalls.last.reason, '[Ruta] Desvío por bloqueo');

      completer.complete();
      repo.pendingSurchargeCompleter = null;
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('AJUSTE PENDIENTE'), findsOneWidget);
      expect(
        find.textContaining('No podrás finalizar la carrera hasta su resolución'),
        findsOneWidget,
      );
      expect(find.byKey(const Key('request_surcharge_button')), findsNothing);

      // 9: Realtime cuando el operador aprueba (actualiza tarifa + badge aprobado)
      repo.rides['r-ontheway'] = const DriverRideSummary(
        id: 'r-ontheway',
        rideCode: 'SJ-301',
        driverId: 'd2',
        status: 'ontheway',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        totalFare: 40.0,
        surchargeStatus: 'approved',
        surchargeAmount: 15.0,
        surchargeReason: '[Ruta] Desvío por bloqueo',
      );
      rt.emitChange(
        const RideRealtimeChangeEvent(eventType: 'UPDATE', rideId: 'r-ontheway'),
      );
      await tester.pump(const Duration(milliseconds: 20));
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('AJUSTE APROBADO'), findsOneWidget);
      expect(find.text('Bs. 40.00'), findsOneWidget);

      // 10: Realtime cuando el operador rechaza
      repo.rides['r-ontheway'] = const DriverRideSummary(
        id: 'r-ontheway',
        rideCode: 'SJ-301',
        driverId: 'd2',
        status: 'ontheway',
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        totalFare: 25.0,
        surchargeStatus: 'rejected',
        surchargeAmount: 15.0,
        surchargeReason: '[Ruta] Desvío por bloqueo',
      );
      rt.emitChange(
        const RideRealtimeChangeEvent(eventType: 'UPDATE', rideId: 'r-ontheway'),
      );
      await tester.pump(const Duration(milliseconds: 20));
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();
      await tester.runAsync(_pumpMicrotasks);
      await tester.pump();

      expect(find.text('AJUSTE RECHAZADO'), findsOneWidget);
      expect(find.text('Bs. 25.00'), findsOneWidget);
    },
  );
}
