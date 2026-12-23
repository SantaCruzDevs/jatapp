import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../../core/config/env_config.dart';
import '../../../core/errors/app_exception.dart';
import '../domain/fcm_contract.dart';
import 'firebase_push_gateway.dart';

/// Cliente BFF para `POST` y `DELETE /api/mobile/device-tokens`
/// usando `Authorization: Bearer <access_token>` (`D-055`, piloto Android-only).
class BffDeviceTokenRegistrar implements DeviceTokenRegistrar {
  BffDeviceTokenRegistrar({
    required this.env,
    http.Client? httpClient,
    this.timeout = const Duration(seconds: 6),
    FcmLogFn? logFn,
  })  : _http = httpClient ?? http.Client(),
        _log = logFn ?? defaultFcmLog;

  final EnvConfig env;
  final http.Client _http;
  final Duration timeout;
  final FcmLogFn _log;

  Uri _endpointUri() {
    if (env.bffBaseUrl.isEmpty) {
      throw const NetworkOrServerException(
        'BFF_BASE_URL no configurado para registro de dispositivos.',
      );
    }
    return Uri.parse('${env.bffBaseUrl}/api/mobile/device-tokens');
  }

  @override
  Future<void> registerAndroidToken({
    required String accessToken,
    required String fcmToken,
    String? deviceId,
    String? installationId,
    bool takeover = false,
  }) async {
    _log(
      'Iniciando registro en BFF POST /api/mobile/device-tokens (token_len=${fcmToken.length}, has_install=${installationId != null}, takeover=$takeover).',
    );
    try {
      final res = await _http
          .post(
            _endpointUri(),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $accessToken',
            },
            body: jsonEncode({
              'fcm_token': fcmToken,
              'platform': 'android',
              'device_id': deviceId,
              'installation_id': ?installationId,
              if (takeover) 'takeover': true,
            }),
          )
          .timeout(timeout);

      _log('Resultado HTTP registro BFF: status=${res.statusCode}.');

      if (res.statusCode == 401) {
        throw const SessionRevokedException();
      }
      if (res.statusCode == 403) {
        _log('Registro FCM rechazado (403): conflicto o permisos insuficientes.');
        throw const DeviceTokenConflictException();
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        _log('Error HTTP al registrar dispositivo en BFF: status=${res.statusCode}.');
        throw NetworkOrServerException(
          'Error al registrar token de dispositivo (HTTP ${res.statusCode}).',
        );
      }
    } on TimeoutException {
      _log('Timeout en registro BFF POST /api/mobile/device-tokens (${timeout.inSeconds}s).');
      rethrow;
    } on AppException {
      rethrow;
    } catch (e) {
      _log('Error de conectividad al registrar en BFF: ${e.runtimeType}.');
      throw NetworkOrServerException(
        'No se pudo conectar al BFF para registrar dispositivo (${e.runtimeType}).',
      );
    }
  }

  @override
  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
    String? installationId,
  }) async {
    _log(
      'Iniciando desactivación en BFF DELETE /api/mobile/device-tokens (token_len=${fcmToken.length}).',
    );
    try {
      final res = await _http
          .delete(
            _endpointUri(),
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $accessToken',
            },
            body: jsonEncode({
              'fcm_token': fcmToken,
              'installation_id': ?installationId,
            }),
          )
          .timeout(timeout);

      _log('Resultado HTTP desactivación BFF: status=${res.statusCode}.');

      if (res.statusCode == 401) {
        throw const SessionRevokedException();
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        _log('Error HTTP al desactivar dispositivo en BFF: status=${res.statusCode}.');
        throw NetworkOrServerException(
          'Error al desactivar token de dispositivo (HTTP ${res.statusCode}).',
        );
      }
    } on TimeoutException {
      _log('Timeout en desactivación BFF DELETE /api/mobile/device-tokens (${timeout.inSeconds}s).');
      rethrow;
    } on AppException {
      rethrow;
    } catch (e) {
      _log('Error de conectividad al desactivar en BFF: ${e.runtimeType}.');
      throw NetworkOrServerException(
        'No se pudo conectar al BFF para desactivar dispositivo (${e.runtimeType}).',
      );
    }
  }
}
