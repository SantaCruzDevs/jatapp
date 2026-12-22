import 'dart:async';

class RemotePushMessage {
  const RemotePushMessage({
    required this.data,
    this.title,
    this.body,
  });

  final Map<String, dynamic> data;
  final String? title;
  final String? body;
}

abstract interface class PushMessagingGateway {
  Future<void> initialize();

  Future<bool> requestPermission();

  Future<String?> getToken();

  Stream<String> get onTokenRefresh;

  Stream<RemotePushMessage> get onForegroundMessage;

  Stream<RemotePushMessage> get onMessageOpenedApp;

  Future<RemotePushMessage?> getInitialMessage();

  Future<void> showLocalNotification({
    required int id,
    required String title,
    required String body,
    required Map<String, dynamic> data,
  });
}
