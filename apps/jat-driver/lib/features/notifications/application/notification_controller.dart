import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/storage/secure_session_storage.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../data/bff_device_token_registrar.dart';
import '../data/firebase_push_gateway.dart';
import '../domain/fcm_contract.dart';
import '../domain/push_gateway.dart';

final fcmLoggerProvider = Provider<FcmLogFn>((ref) {
  return defaultFcmLog;
});

final fcmRetryDelayProvider = Provider<Duration>((ref) {
  return const Duration(milliseconds: 800);
});

final pushGatewayProvider = Provider<PushMessagingGateway>((ref) {
  return _NoopPushMessagingGateway();
});

class _NoopPushMessagingGateway implements PushMessagingGateway {
  @override
  Future<void> initialize() async {}

  @override
  Future<bool> requestPermission() async => false;

  @override
  Future<String?> getToken() async => null;

  @override
  Stream<String> get onTokenRefresh => const Stream.empty();

  @override
  Stream<RemotePushMessage> get onForegroundMessage => const Stream.empty();

  @override
  Stream<RemotePushMessage> get onMessageOpenedApp => const Stream.empty();

  @override
  Future<RemotePushMessage?> getInitialMessage() async => null;

  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {}
}

final deviceTokenRegistrarProvider = Provider<DeviceTokenRegistrar>((ref) {
  return BffDeviceTokenRegistrar(
    env: ref.watch(envConfigProvider),
    logFn: ref.watch(fcmLoggerProvider),
  );
});

final notificationControllerProvider =
    NotifierProvider<NotificationController, NotificationState>(
  NotificationController.new,
);

class NotificationState {
  const NotificationState({
    this.permissionGranted,
    this.registeredToken,
    this.lastSignal,
    this.pendingRideId,
    this.pendingDeviceTakeoverToken,
    this.lastError,
  });

  final bool? permissionGranted;
  final String? registeredToken;
  final DriverPushSignal? lastSignal;
  final String? pendingRideId;
  final String? pendingDeviceTakeoverToken;
  final String? lastError;

  NotificationState copyWith({
    bool? permissionGranted,
    String? registeredToken,
    bool clearRegisteredToken = false,
    DriverPushSignal? lastSignal,
    String? pendingRideId,
    bool clearPendingRideId = false,
    String? pendingDeviceTakeoverToken,
    bool clearPendingDeviceTakeoverToken = false,
    String? lastError,
    bool clearLastError = false,
  }) {
    return NotificationState(
      permissionGranted: permissionGranted ?? this.permissionGranted,
      registeredToken: clearRegisteredToken
          ? null
          : (registeredToken ?? this.registeredToken),
      lastSignal: lastSignal ?? this.lastSignal,
      pendingRideId:
          clearPendingRideId ? null : (pendingRideId ?? this.pendingRideId),
      pendingDeviceTakeoverToken: clearPendingDeviceTakeoverToken
          ? null
          : (pendingDeviceTakeoverToken ?? this.pendingDeviceTakeoverToken),
      lastError: clearLastError ? null : (lastError ?? this.lastError),
    );
  }
}

class NotificationController extends Notifier<NotificationState> {
  static const String _lastTokenStorageKey = 'jat_driver.fcm.last_token.v1';

  StreamSubscription<String>? _tokenRefreshSub;
  StreamSubscription<RemotePushMessage>? _foregroundSub;
  StreamSubscription<RemotePushMessage>? _openedSub;

  String? _activeAccessToken;
  String? _lastSyncedSessionTokenPair;
  bool _canRegister = false;
  bool _listenersAttached = false;

  PushMessagingGateway get _gateway => ref.read(pushGatewayProvider);
  DeviceTokenRegistrar get _registrar => ref.read(deviceTokenRegistrarProvider);
  SecureKeyValueStore get _keyStore => ref.read(secureKeyStoreProvider);
  FcmLogFn get _log => ref.read(fcmLoggerProvider);
  Duration get _retryDelay => ref.read(fcmRetryDelayProvider);

  @override
  NotificationState build() {
    ref.onDispose(() {
      _tokenRefreshSub?.cancel();
      _foregroundSub?.cancel();
      _openedSub?.cancel();
    });
    return const NotificationState();
  }

  /// Inicializa listeners de FCM (foreground, background tap, terminated tap).
  Future<void> initializePushListeners() async {
    if (_listenersAttached) return;
    _listenersAttached = true;
    _log('Inicializando listeners FCM...');

    try {
      await _gateway.initialize();
      if (!ref.mounted) return;

      _foregroundSub = _gateway.onForegroundMessage.listen(_handleForeground);
      _openedSub = _gateway.onMessageOpenedApp.listen((message) {
        _log('Evento recibido en onMessageOpenedApp.');
        _handleOpenedMessage(message);
      });
      _tokenRefreshSub = _gateway.onTokenRefresh.listen(_handleTokenRefresh);

      _log('Invocando getInitialMessage()...');
      final initial = await _gateway.getInitialMessage();
      if (!ref.mounted) return;
      _log(
        'Resultado getInitialMessage(): ${initial == null ? 'null' : 'mensaje presente'}.',
      );
      if (initial != null) {
        _handleOpenedMessage(initial);
      }
      _log('Listeners FCM inicializados correctamente.');
    } catch (e) {
      _log('Error inicializando listeners FCM: ${e.runtimeType}.');
      if (ref.mounted) {
        state = state.copyWith(lastError: e.toString());
      }
    }
  }

  /// Registra el dispositivo tras autenticación efectiva (`mustChangePassword == false`).
  Future<void> syncForAuthenticatedSession(DriverSession session) async {
    if (session.profile.mustChangePassword) {
      _log('Registro FCM omitido: usuario en mustChangePassword.');
      _activeAccessToken = null;
      _canRegister = false;
      return;
    }

    _activeAccessToken = session.tokens.accessToken;
    _canRegister = true;

    try {
      await initializePushListeners();
      if (!ref.mounted) return;

      _log('Solicitando permiso de notificaciones...');
      final granted = await _gateway.requestPermission();
      if (!ref.mounted) return;
      _log('Permiso de notificaciones resuelto: granted=$granted.');
      state = state.copyWith(permissionGranted: granted, clearLastError: true);

      final token = await _getTokenWithBoundedRetry();
      if (!ref.mounted) return;
      if (token != null) {
        await _registerTokenWithBoundedRetry(token);
      }
    } catch (e) {
      _log('Error inesperado sincronizando sesión FCM: ${e.runtimeType}.');
      if (ref.mounted) {
        state = state.copyWith(lastError: e.toString());
      }
    }
  }

  /// Desactiva el token en el BFF antes de limpiar la sesión local.
  /// Un fallo de red o timeout nunca bloquea el cierre de sesión.
  Future<void> deactivateOnSignOut({String? accessToken}) async {
    String? tokenToDeactivate = state.registeredToken;
    if (tokenToDeactivate == null) {
      try {
        tokenToDeactivate = await _keyStore.read(_lastTokenStorageKey);
      } catch (_) {}
    }
    final bearer = accessToken ?? _activeAccessToken;

    _activeAccessToken = null;
    _lastSyncedSessionTokenPair = null;
    _canRegister = false;

    if (bearer != null &&
        bearer.isNotEmpty &&
        tokenToDeactivate != null &&
        tokenToDeactivate.isNotEmpty) {
      _log(
        'Desactivando token FCM en logout (token_len=${tokenToDeactivate.length})...',
      );
      try {
        final installationId =
            await InstallationIdentityStore(_keyStore).getOrCreate();
        await _registrar.deactivateToken(
          accessToken: bearer,
          fcmToken: tokenToDeactivate,
          installationId: installationId,
        );
        _log('Token FCM desactivado correctamente durante logout.');
      } on TimeoutException {
        _log('Timeout desactivando token FCM en logout; continuando cierre de sesión.');
      } catch (e) {
        _log('Error desactivando token FCM en logout (${e.runtimeType}); continuando cierre de sesión.');
      }
    } else {
      _log('Desactivación en logout omitida: sin token registrado o sin sesión.');
    }

    try {
      await _keyStore.delete(_lastTokenStorageKey);
    } catch (_) {}
    if (ref.mounted) {
      state = state.copyWith(
        clearRegisteredToken: true,
        clearPendingDeviceTakeoverToken: true,
      );
    }
  }

  /// Ejecuta el cambio explícito de propietario del dispositivo cuando la
  /// instalación tenía una asociación previa con otra cuenta activa (`403`).
  Future<void> confirmDeviceTakeover() async {
    final token = state.pendingDeviceTakeoverToken;
    if (token == null || token.isEmpty) return;
    await _registerTokenWithBoundedRetry(token, takeover: true);
  }

  String? consumePendingRideId() {
    final id = state.pendingRideId;
    if (id != null) {
      state = state.copyWith(clearPendingRideId: true);
      _log('pendingRideId consumido: $id.');
    }
    return id;
  }

  Future<String?> _getTokenWithBoundedRetry() async {
    for (var attempt = 1; attempt <= 2; attempt++) {
      if (!ref.mounted || !_canRegister) return null;
      _log('Solicitando FCM Registration Token (intento $attempt/2)...');
      try {
        final raw = await _gateway.getToken();
        if (!ref.mounted) return null;
        final trimmed = raw?.trim();
        if (trimmed != null && trimmed.isNotEmpty) {
          _log('Token FCM obtenido (present=true, len=${trimmed.length}).');
          return trimmed;
        }
        _log('Token FCM nulo o vacío en intento $attempt/2.');
      } catch (e) {
        _log('Error Firebase al obtener token FCM (intento $attempt/2): ${e.runtimeType}.');
        if (ref.mounted) {
          state = state.copyWith(lastError: e.toString());
        }
      }
      if (attempt < 2 && _retryDelay > Duration.zero) {
        await Future<void>.delayed(_retryDelay);
      }
    }
    return null;
  }

  Future<void> _handleTokenRefresh(String newToken) async {
    final trimmed = newToken.trim();
    if (trimmed.isEmpty) return;
    _log('Renovación de token FCM recibida (present=true, len=${trimmed.length}).');
    _lastSyncedSessionTokenPair = null;
    await _registerTokenWithBoundedRetry(trimmed);
  }

  Future<void> _registerTokenWithBoundedRetry(
    String fcmToken, {
    bool takeover = false,
  }) async {
    final bearer = _activeAccessToken;
    if (!_canRegister || bearer == null || bearer.isEmpty) return;

    final installationId =
        await InstallationIdentityStore(_keyStore).getOrCreate();
    if (!ref.mounted || !_canRegister) return;

    final pairKey = '$bearer:$fcmToken:$installationId';
    if (!takeover && _lastSyncedSessionTokenPair == pairKey) {
      return;
    }

    for (var attempt = 1; attempt <= 2; attempt++) {
      if (!ref.mounted || !_canRegister) return;
      _log(
        'Iniciando registro FCM en BFF (intento $attempt/2, token_len=${fcmToken.length}, takeover=$takeover)...',
      );
      try {
        await _registrar.registerAndroidToken(
          accessToken: bearer,
          fcmToken: fcmToken,
          installationId: installationId,
          takeover: takeover,
        );
        if (!ref.mounted) return;
        _lastSyncedSessionTokenPair = pairKey;
        await _keyStore.write(_lastTokenStorageKey, fcmToken);
        if (!ref.mounted) return;
        state = state.copyWith(
          registeredToken: fcmToken,
          clearPendingDeviceTakeoverToken: true,
          clearLastError: true,
        );
        _log('Registro FCM en BFF completado (200 OK).');
        return;
      } on DeviceTokenConflictException catch (e) {
        _log(
          'Registro FCM rechazado (403): conflicto con otro usuario activo; se requiere confirmación explícita.',
        );
        if (ref.mounted) {
          state = state.copyWith(
            pendingDeviceTakeoverToken: fcmToken,
            lastError: e.message,
          );
        }
        return;
      } on SessionRevokedException catch (e) {
        _log('Registro FCM rechazado por BFF (401 sesión inválida).');
        if (ref.mounted) {
          state = state.copyWith(lastError: e.message);
        }
        return;
      } on TimeoutException catch (e) {
        _log('Timeout registrando token FCM en BFF (intento $attempt/2).');
        if (ref.mounted) {
          state = state.copyWith(lastError: e.toString());
        }
      } catch (e) {
        _log('Error HTTP/conectividad registrando FCM en BFF (intento $attempt/2): ${e.runtimeType}.');
        if (ref.mounted) {
          state = state.copyWith(lastError: e.toString());
        }
      }
      if (attempt < 2 && _retryDelay > Duration.zero) {
        await Future<void>.delayed(_retryDelay);
      }
    }
  }

  Future<void> _handleForeground(RemotePushMessage message) async {
    final signal = DriverPushSignal.tryFromMap(message.data);
    if (signal == null) return;

    final deduplicator = PersistentEventDeduplicator(_keyStore);
    final isNewAlert = await deduplicator.markIfNew(signal.eventKey);
    if (!ref.mounted || !isNewAlert) return;

    state = state.copyWith(lastSignal: signal);

    final title = (message.title != null && message.title!.trim().isNotEmpty)
        ? message.title!.trim()
        : signal.defaultTitle;
    final body = (message.body != null && message.body!.trim().isNotEmpty)
        ? message.body!.trim()
        : signal.defaultBody;

    await _gateway.showLocalNotification(
      id: signal.eventKey.hashCode & 0x7fffffff,
      title: title,
      body: body,
      data: message.data,
    );
  }

  void _handleOpenedMessage(RemotePushMessage message) {
    _log('Entrada a _handleOpenedMessage().');
    final signal = DriverPushSignal.tryFromMap(message.data);
    if (signal == null) {
      _log('Payload de apertura inválido o incompleto; ignorado.');
      return;
    }
    _log(
      'Payload extraído: event_type=${signal.eventType.name}, event_key=${signal.eventKey}, ride_id=${signal.rideId}.',
    );
    state = state.copyWith(
      lastSignal: signal,
      pendingRideId: signal.rideId,
    );
    _log('pendingRideId asignado: ${signal.rideId}.');
  }
}
