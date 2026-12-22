import 'dart:async';
import 'dart:convert';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../domain/push_gateway.dart';

const String jatDriverNotificationChannelId = 'jat_driver_rides_channel';
const String jatDriverNotificationChannelName = 'Asignaciones de Carreras';
const String jatDriverNotificationChannelDescription =
    'Notificaciones informativas de asignación y estado de carreras.';

typedef FcmLogFn = void Function(String message);

void defaultFcmLog(String message) {
  if (!kReleaseMode) {
    debugPrint('[JAT-FCM] $message');
  }
}

@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  if (Firebase.apps.isEmpty) {
    await Firebase.initializeApp();
  }
}

class FirebasePushGateway implements PushMessagingGateway {
  FirebasePushGateway([
    this._messaging,
    FlutterLocalNotificationsPlugin? localNotifications,
    FcmLogFn? logFn,
  ])  : _localNotifications =
            localNotifications ?? FlutterLocalNotificationsPlugin(),
        _log = logFn ?? defaultFcmLog;

  FirebaseMessaging? _messaging;
  final FlutterLocalNotificationsPlugin _localNotifications;
  final FcmLogFn _log;
  final StreamController<RemotePushMessage> _openedController =
      StreamController<RemotePushMessage>.broadcast();

  bool _initialized = false;

  FirebaseMessaging get _fcm => _messaging ??= FirebaseMessaging.instance;

  @override
  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;
    _log('Inicializando FirebasePushGateway...');

    if (Firebase.apps.isEmpty) {
      await Firebase.initializeApp();
      _log('Firebase.initializeApp() completado.');
    }

    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);

    const androidSettings =
        AndroidInitializationSettings('@mipmap/ic_launcher');
    const initSettings = InitializationSettings(android: androidSettings);

    await _localNotifications.initialize(
      settings: initSettings,
      onDidReceiveNotificationResponse: (NotificationResponse response) {
        final payload = response.payload;
        if (payload == null || payload.isEmpty) return;
        try {
          final decoded = jsonDecode(payload) as Map<String, dynamic>;
          _openedController.add(RemotePushMessage(data: decoded));
        } catch (_) {}
      },
    );

    const channel = AndroidNotificationChannel(
      jatDriverNotificationChannelId,
      jatDriverNotificationChannelName,
      description: jatDriverNotificationChannelDescription,
      importance: Importance.high,
    );

    final androidPlugin =
        _localNotifications.resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>();
    await androidPlugin?.createNotificationChannel(channel);
    _log('FirebasePushGateway inicializado (canal=$jatDriverNotificationChannelId).');
  }

  @override
  Future<bool> requestPermission() async {
    _log('Solicitando permisos de notificación...');
    final settings = await _fcm.requestPermission(
      alert: true,
      badge: true,
      sound: true,
    );
    final granted =
        settings.authorizationStatus == AuthorizationStatus.authorized ||
            settings.authorizationStatus == AuthorizationStatus.provisional;
    _log(
      'Resultado permiso notificación: granted=$granted status=${settings.authorizationStatus.name}.',
    );
    return granted;
  }

  @override
  Future<String?> getToken() async {
    // Justificación técnica: en firebase_messaging 17.2.0, register()/onRegistered
    // utilizan Firebase Installation ID (FID), deshabilitado por defecto en Android y
    // distinto del FCM Registration Token requerido por firebase-admin en el backend.
    // Se utiliza getToken() para obtener el FCM Registration Token clásico.
    // ignore: deprecated_member_use
    return _fcm.getToken();
  }

  @override
  Stream<String> get onTokenRefresh {
    // Justificación técnica: onTokenRefresh emite el FCM Registration Token clásico
    // compatible con firebase-admin cuando rota en Android (ver getToken()).
    // ignore: deprecated_member_use
    return _fcm.onTokenRefresh;
  }

  @override
  Stream<RemotePushMessage> get onForegroundMessage =>
      FirebaseMessaging.onMessage.map(_toDomainMessage);

  @override
  Stream<RemotePushMessage> get onMessageOpenedApp async* {
    yield* StreamGroupMerge.merge([
      FirebaseMessaging.onMessageOpenedApp.map(_toDomainMessage),
      _openedController.stream,
    ]);
  }

  @override
  Future<RemotePushMessage?> getInitialMessage() async {
    final msg = await _fcm.getInitialMessage();
    return msg == null ? null : _toDomainMessage(msg);
  }

  @override
  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  }) async {
    const androidDetails = AndroidNotificationDetails(
      jatDriverNotificationChannelId,
      jatDriverNotificationChannelName,
      channelDescription: jatDriverNotificationChannelDescription,
      importance: Importance.high,
      priority: Priority.high,
    );
    await _localNotifications.show(
      id: id,
      title: title,
      body: body,
      notificationDetails: const NotificationDetails(android: androidDetails),
      payload: jsonEncode(data),
    );
  }

  static RemotePushMessage _toDomainMessage(RemoteMessage message) {
    return RemotePushMessage(
      data: Map<String, dynamic>.from(message.data),
      title: message.notification?.title,
      body: message.notification?.body,
    );
  }
}

class StreamGroupMerge {
  static Stream<T> merge<T>(List<Stream<T>> streams) {
    final controller = StreamController<T>.broadcast();
    final subscriptions = <StreamSubscription<T>>[];
    controller.onListen = () {
      for (final s in streams) {
        subscriptions.add(s.listen(controller.add, onError: controller.addError));
      }
    };
    controller.onCancel = () async {
      for (final sub in subscriptions) {
        await sub.cancel();
      }
    };
    return controller.stream;
  }
}
