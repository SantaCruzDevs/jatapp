import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/notifications/application/notification_controller.dart';
import 'package:jat_driver/features/notifications/data/bff_device_token_registrar.dart';
import 'package:jat_driver/features/notifications/domain/fcm_contract.dart';
import 'package:jat_driver/features/notifications/domain/push_gateway.dart';

class _MemoryKeyValueStore implements SecureKeyValueStore {
  final Map<String, String> _data = {};

  @override
  Future<void> delete(String key) async => _data.remove(key);

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async => _data[key] = value;
}

class _FakePushGateway implements PushMessagingGateway {
  bool permissionResult = true;
  String? currentToken = 'fcm_fake_token_secret_1234567890';
  int getTokenCalls = 0;
  Object? getTokenError;
  RemotePushMessage? initialMessage;

  final StreamController<String> tokenRefreshController =
      StreamController<String>.broadcast();
  final StreamController<RemotePushMessage> foregroundController =
      StreamController<RemotePushMessage>.broadcast();
  final StreamController<RemotePushMessage> openedController =
      StreamController<RemotePushMessage>.broadcast();

  final List<Map<String, dynamic>> shownLocalNotifications = [];

  @override
  Future<void> initialize() async {}

  @override
  Future<bool> requestPermission() async => permissionResult;

  @override
  Future<String?> getToken() async {
    getTokenCalls++;
    if (getTokenError != null) {
      throw getTokenError!;
    }
    return currentToken;
  }

  @override
  Stream<String> get onTokenRefresh => tokenRefreshController.stream;

  @override
  Stream<RemotePushMessage> get onForegroundMessage =>
      foregroundController.stream;

  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => openedController.stream;

  @override
  Future<RemotePushMessage?> getInitialMessage() async => initialMessage;

  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {
    shownLocalNotifications.add({
      'id': id,
      'title': title,
      'body': body,
      'data': data,
    });
  }

  Future<void> dispose() async {
    await tokenRefreshController.close();
    await foregroundController.close();
    await openedController.close();
  }
}

class _FakeDeviceTokenRegistrar implements DeviceTokenRegistrar {
  final List<String> registeredTokens = [];
  final List<String> deactivatedTokens = [];
  final List<String?> registeredInstallationIds = [];
  final List<bool> takeoverFlags = [];
  Object? registerError;
  bool throwOnDeactivate = false;

  @override
  Future<void> registerAndroidToken({
    required String accessToken,
    required String fcmToken,
    String? deviceId,
    String? installationId,
    bool takeover = false,
  }) async {
    if (registerError != null) {
      throw registerError!;
    }
    registeredTokens.add('$accessToken:$fcmToken');
    registeredInstallationIds.add(installationId);
    takeoverFlags.add(takeover);
  }

  @override
  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
    String? installationId,
  }) async {
    if (throwOnDeactivate) {
      throw const NetworkOrServerException('Sin conexión');
    }
    deactivatedTokens.add('$accessToken:$fcmToken');
  }
}

DriverSession _sampleSession({bool mustChangePassword = false}) {
  return DriverSession(
    tokens: const PersistedAuthTokens(
      accessToken: 'jwt_access_secret_123',
      refreshToken: 'jwt_refresh_secret_123',
      userId: 'user-driver-1',
    ),
    profile: DriverProfileInfo(
      profileId: 'user-driver-1',
      fullName: 'Moto QA',
      role: 'DRIVER',
      isActive: true,
      mustChangePassword: mustChangePassword,
      driverId: 'driver-1',
      movilNumber: 1,
      driverStatus: 'available',
    ),
  );
}

void main() {
  group('DriverPushSignal.tryFromMap', () {
    test('mapea los 4 eventos del backend', () {
      const mapping = {
        'RIDE_ASSIGNED': DriverPushEventType.rideAssigned,
        'RIDE_REASSIGNED_AWAY': DriverPushEventType.rideReassignedAway,
        'RIDE_CANCELLED': DriverPushEventType.rideCancelled,
        'SURCHARGE_RESOLVED': DriverPushEventType.surchargeResolved,
      };

      for (final entry in mapping.entries) {
        final signal = DriverPushSignal.tryFromMap({
          'event_key': 'evt_${entry.key}_1',
          'event_type': entry.key,
          'ride_id': 'ride-uuid-1',
        });
        expect(signal, isNotNull);
        expect(signal!.eventType, entry.value);
        expect(signal.rideId, 'ride-uuid-1');
        expect(signal.eventKey, 'evt_${entry.key}_1');
      }
    });

    test('retorna null ante payload incompleto o tipo desconocido', () {
      expect(
        DriverPushSignal.tryFromMap({
          'event_key': 'k1',
          'event_type': 'RIDE_ASSIGNED',
        }),
        isNull,
      );
      expect(
        DriverPushSignal.tryFromMap({
          'event_key': '',
          'event_type': 'RIDE_ASSIGNED',
          'ride_id': 'r1',
        }),
        isNull,
      );
      expect(
        DriverPushSignal.tryFromMap({
          'event_key': 'k1',
          'event_type': 'UNKNOWN_EVENT',
          'ride_id': 'r1',
        }),
        isNull,
      );
    });
  });

  group('PersistentEventDeduplicator', () {
    test('suprime event_key duplicado y persiste entre lecturas', () async {
      final store = _MemoryKeyValueStore();
      final dedup = PersistentEventDeduplicator(store, maxEntries: 3);

      expect(await dedup.markIfNew('evt-1'), isTrue);
      expect(await dedup.markIfNew('evt-1'), isFalse);
      expect(await dedup.markIfNew('evt-2'), isTrue);
      expect(await dedup.markIfNew('evt-3'), isTrue);
      expect(await dedup.markIfNew('evt-4'), isTrue);
      expect(await dedup.markIfNew('evt-1'), isTrue);
    });
  });

  group('BffDeviceTokenRegistrar', () {
    test('envía POST y DELETE con Bearer, mapea 401/403 y timeout sin exponer tokens en logs', () async {
      String? lastMethod;
      Map<String, dynamic>? lastBody;
      final bffLogs = <String>[];

      final client = MockClient((req) async {
        lastMethod = req.method;
        lastBody = jsonDecode(req.body) as Map<String, dynamic>;
        expect(req.headers['Authorization'], 'Bearer jwt_access_secret_123');
        if (lastBody!['fcm_token'] == 'revoked_token_123456') {
          return http.Response('{"error":"No autorizado"}', 401);
        }
        if (lastBody!['fcm_token'] == 'forbidden_token_12345') {
          return http.Response('{"error":"Solo DRIVER"}', 403);
        }
        if (lastBody!['fcm_token'] == 'timeout_token_1234567') {
          await Future<void>.delayed(const Duration(milliseconds: 80));
          return http.Response('{"success":true}', 200);
        }
        return http.Response('{"success":true}', 200);
      });

      const env = EnvConfig(
        environment: AppEnvironment.staging,
        supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
        supabaseAnonKey: 'anon-key',
        bffBaseUrl: 'https://preview.example.com',
      );
      final registrar = BffDeviceTokenRegistrar(
        env: env,
        httpClient: client,
        timeout: const Duration(milliseconds: 25),
        logFn: (m) => bffLogs.add('[JAT-FCM] $m'),
      );

      await registrar.registerAndroidToken(
        accessToken: 'jwt_access_secret_123',
        fcmToken: 'fcm_token_valid_secret_123',
      );
      expect(lastMethod, 'POST');
      expect(lastBody!['platform'], 'android');

      await registrar.deactivateToken(
        accessToken: 'jwt_access_secret_123',
        fcmToken: 'fcm_token_valid_secret_123',
      );
      expect(lastMethod, 'DELETE');

      await expectLater(
        () => registrar.registerAndroidToken(
          accessToken: 'jwt_access_secret_123',
          fcmToken: 'revoked_token_123456',
        ),
        throwsA(isA<SessionRevokedException>()),
      );

      await expectLater(
        () => registrar.registerAndroidToken(
          accessToken: 'jwt_access_secret_123',
          fcmToken: 'forbidden_token_12345',
        ),
        throwsA(isA<DeviceTokenConflictException>()),
      );

      await expectLater(
        () => registrar.registerAndroidToken(
          accessToken: 'jwt_access_secret_123',
          fcmToken: 'timeout_token_1234567',
        ),
        throwsA(isA<TimeoutException>()),
      );

      final joined = bffLogs.join('\n');
      expect(joined, contains('[JAT-FCM]'));
      expect(joined, contains('Timeout'));
      expect(joined, isNot(contains('fcm_token_valid_secret_123')));
      expect(joined, isNot(contains('jwt_access_secret_123')));
    });
  });

  group('NotificationController', () {
    late _MemoryKeyValueStore store;
    late _FakePushGateway gateway;
    late _FakeDeviceTokenRegistrar registrar;
    late List<String> logs;
    late ProviderContainer container;

    setUp(() {
      store = _MemoryKeyValueStore();
      gateway = _FakePushGateway();
      registrar = _FakeDeviceTokenRegistrar();
      logs = [];
      container = ProviderContainer(
        overrides: [
          secureKeyStoreProvider.overrideWithValue(store),
          pushGatewayProvider.overrideWithValue(gateway),
          deviceTokenRegistrarProvider.overrideWithValue(registrar),
          fcmLoggerProvider.overrideWithValue((m) => logs.add('[JAT-FCM] $m')),
          fcmRetryDelayProvider.overrideWithValue(Duration.zero),
        ],
      );
    });

    tearDown(() async {
      container.dispose();
      await gateway.dispose();
    });

    test('no registra token cuando mustChangePassword es true', () async {
      await container
          .read(notificationControllerProvider.notifier)
          .syncForAuthenticatedSession(_sampleSession(mustChangePassword: true));

      expect(registrar.registeredTokens, isEmpty);
      expect(logs.join('\n'), contains('mustChangePassword'));
    });

    test('maneja token nulo con reintento acotado y sin registrar en BFF', () async {
      gateway.currentToken = null;
      await container
          .read(notificationControllerProvider.notifier)
          .syncForAuthenticatedSession(_sampleSession());

      expect(gateway.getTokenCalls, 2);
      expect(registrar.registeredTokens, isEmpty);
      final joined = logs.join('\n');
      expect(joined, contains('Token FCM nulo'));
    });

    test('maneja error durante getToken() con reintento acotado sin bloquear login', () async {
      gateway.getTokenError = StateError('Firebase getToken failure');
      await container
          .read(notificationControllerProvider.notifier)
          .syncForAuthenticatedSession(_sampleSession());

      expect(gateway.getTokenCalls, 2);
      expect(registrar.registeredTokens, isEmpty);
      expect(
        container.read(notificationControllerProvider).lastError,
        contains('Firebase getToken failure'),
      );
      expect(logs.join('\n'), contains('Error Firebase al obtener token FCM'));
    });

    test('registra token, re-registra en onTokenRefresh y desactiva en logout sin exponer tokens en logs', () async {
      final ctrl = container.read(notificationControllerProvider.notifier);

      await ctrl.syncForAuthenticatedSession(_sampleSession());
      expect(
        registrar.registeredTokens,
        ['jwt_access_secret_123:fcm_fake_token_secret_1234567890'],
      );

      // Renovación vía onTokenRefresh
      gateway.tokenRefreshController.add('fcm_refreshed_secret_789012345');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(
        registrar.registeredTokens,
        [
          'jwt_access_secret_123:fcm_fake_token_secret_1234567890',
          'jwt_access_secret_123:fcm_refreshed_secret_789012345',
        ],
      );

      // Logout exitoso
      await ctrl.deactivateOnSignOut(accessToken: 'jwt_access_secret_123');
      expect(
        registrar.deactivatedTokens,
        ['jwt_access_secret_123:fcm_refreshed_secret_789012345'],
      );
      expect(
        container.read(notificationControllerProvider).registeredToken,
        isNull,
      );

      // Logout aunque falle la desactivación en red
      await ctrl.syncForAuthenticatedSession(_sampleSession());
      registrar.throwOnDeactivate = true;
      await ctrl.deactivateOnSignOut(accessToken: 'jwt_access_secret_123');
      expect(
        container.read(notificationControllerProvider).registeredToken,
        isNull,
      );

      final joined = logs.join('\n');
      expect(joined, contains('Token FCM obtenido (present=true, len=32)'));
      expect(joined, contains('Renovación de token FCM recibida'));
      expect(joined, contains('Registro FCM en BFF completado (200 OK)'));
      expect(joined, contains('Desactivando token FCM en logout'));
      expect(joined, isNot(contains('fcm_fake_token_secret_1234567890')));
      expect(joined, isNot(contains('fcm_refreshed_secret_789012345')));
      expect(joined, isNot(contains('jwt_access_secret_123')));
    });

    test('reintento acotado ante TimeoutException y error HTTP en BFF', () async {
      final ctrl = container.read(notificationControllerProvider.notifier);
      registrar.registerError = TimeoutException('BFF timeout');
      await ctrl.syncForAuthenticatedSession(_sampleSession());

      expect(
        container.read(notificationControllerProvider).registeredToken,
        isNull,
      );
      expect(logs.join('\n'), contains('Timeout registrando token FCM en BFF'));
    });

    test('foreground deduplica alerta pero no bloquea intención de navegación al abrir', () async {
      final ctrl = container.read(notificationControllerProvider.notifier);
      await ctrl.syncForAuthenticatedSession(_sampleSession());

      const payload = {
        'event_key': 'evt-dup-1',
        'event_type': 'RIDE_ASSIGNED',
        'ride_id': 'ride-999',
      };
      gateway.foregroundController.add(const RemotePushMessage(data: payload));
      gateway.foregroundController.add(const RemotePushMessage(data: payload));
      await Future<void>.delayed(const Duration(milliseconds: 20));

      expect(gateway.shownLocalNotifications.length, 1);

      gateway.openedController.add(const RemotePushMessage(data: payload));
      await Future<void>.delayed(const Duration(milliseconds: 20));

      expect(
        container.read(notificationControllerProvider).pendingRideId,
        'ride-999',
      );
      expect(ctrl.consumePendingRideId(), 'ride-999');
      expect(
        container.read(notificationControllerProvider).pendingRideId,
        isNull,
      );
    });

    test('getInitialMessage preserva pendingRideId desde terminated', () async {
      gateway.initialMessage = const RemotePushMessage(
        data: {
          'event_key': 'evt-term-1',
          'event_type': 'RIDE_ASSIGNED',
          'ride_id': 'ride-terminated-1',
        },
      );
      final ctrl = container.read(notificationControllerProvider.notifier);
      await ctrl.initializePushListeners();

      expect(
        container.read(notificationControllerProvider).pendingRideId,
        'ride-terminated-1',
      );
    });

    test('persiste installation_id estable entre logout y re-login y exige confirmación explícita ante 403', () async {
      final ctrl = container.read(notificationControllerProvider.notifier);

      // 1. Conflicto 403: NO reintenta ni hace takeover silencioso
      registrar.registerError = const DeviceTokenConflictException();
      await ctrl.syncForAuthenticatedSession(_sampleSession());

      final conflictState = container.read(notificationControllerProvider);
      expect(conflictState.registeredToken, isNull);
      expect(
        conflictState.pendingDeviceTakeoverToken,
        'fcm_fake_token_secret_1234567890',
      );
      expect(
        logs.where((l) => l.contains('Iniciando registro FCM en BFF')).length,
        1,
      );

      // 2. Confirmación explícita: envía takeover=true con installationId
      registrar.registerError = null;
      await ctrl.confirmDeviceTakeover();

      final resolvedState = container.read(notificationControllerProvider);
      expect(
        resolvedState.registeredToken,
        'fcm_fake_token_secret_1234567890',
      );
      expect(resolvedState.pendingDeviceTakeoverToken, isNull);
      expect(registrar.takeoverFlags, [true]);
      expect(registrar.registeredInstallationIds.first, isNotNull);
      final firstInstallId = registrar.registeredInstallationIds.first;

      // 3. Tras logout y nuevo login, conserva el mismo installationId
      await ctrl.deactivateOnSignOut(accessToken: 'jwt_access_secret_123');
      await ctrl.syncForAuthenticatedSession(_sampleSession());
      expect(registrar.takeoverFlags.last, isFalse);
      expect(registrar.registeredInstallationIds.last, firstInstallId);
    });
  });
}
