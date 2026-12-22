import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../../core/config/env_config.dart';
import '../../../core/errors/app_exception.dart';

abstract interface class BffAuthService {
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  });

  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  });
}

class HttpBffAuthService implements BffAuthService {
  HttpBffAuthService({
    required this.env,
    http.Client? httpClient,
  }) : _http = httpClient ?? http.Client();

  final EnvConfig env;
  final http.Client _http;

  @override
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  }) async {
    if (env.bffBaseUrl.isEmpty) {
      throw const NetworkOrServerException(
        'BFF_BASE_URL no configurado para cambio obligatorio de contraseña.',
      );
    }

    final uri = Uri.parse('${env.bffBaseUrl}/api/auth/force-password-change');
    final res = await _http
        .post(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $accessToken',
          },
          body: jsonEncode({
            'currentPassword': currentPassword,
            'newPassword': newPassword,
          }),
        )
        .timeout(const Duration(seconds: 15));

    if (res.statusCode >= 200 && res.statusCode < 300) {
      return;
    }

    String? bffError;
    String? gatewayMessage;
    List<String> details = const [];
    try {
      final decoded = jsonDecode(res.body);
      if (decoded is Map<String, dynamic>) {
        if (decoded['error'] is String &&
            (decoded['error'] as String).trim().isNotEmpty) {
          bffError = (decoded['error'] as String).trim();
        }
        if (decoded['message'] is String &&
            (decoded['message'] as String).trim().isNotEmpty) {
          gatewayMessage = (decoded['message'] as String).trim();
        }
        if (decoded['details'] is List) {
          details = (decoded['details'] as List).whereType<String>().toList();
        }
      }
    } catch (_) {
      // Respuesta no JSON (ej. HTML de proxy/gateway o error de infraestructura)
    }

    final isVercelProtection = (gatewayMessage ?? '')
            .toLowerCase()
            .contains('vercel authentication') ||
        (res.headers['server']?.toLowerCase() == 'vercel' && bffError == null);

    if (isVercelProtection) {
      throw NetworkOrServerException(
        'Error de infraestructura BFF (${res.statusCode}): '
        '${gatewayMessage ?? 'Protegido por Vercel Authentication.'}',
      );
    }

    // Si es 401/403 sin campo `error` del BFF, tratar como error de infraestructura
    // para no cerrar sesión falsamente ante fallos de proxy/red.
    if (res.statusCode == 401) {
      if (bffError == null) {
        throw NetworkOrServerException(
          gatewayMessage ??
              'Error de infraestructura al contactar el servidor (HTTP 401).',
        );
      }
      if (bffError.toLowerCase().contains('contraseña actual')) {
        throw AuthCredentialsException(bffError);
      }
      throw SessionRevokedException(bffError);
    }

    if (res.statusCode == 403) {
      if (bffError == null) {
        throw NetworkOrServerException(
          gatewayMessage ??
              'Acceso bloqueado por infraestructura (HTTP 403).',
        );
      }
      throw AccountInactiveException(bffError);
    }

    final baseMsg =
        bffError ?? gatewayMessage ?? 'No se pudo actualizar la contraseña.';
    final fullMessage =
        details.isNotEmpty ? '$baseMsg\n• ${details.join('\n• ')}' : baseMsg;
    throw NetworkOrServerException(fullMessage);
  }

  @override
  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  }) async {
    if (env.bffBaseUrl.isEmpty) {
      return false;
    }

    try {
      final uri = Uri.parse('${env.bffBaseUrl}/api/auth/logout');
      final res = await _http
          .post(
            uri,
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $accessToken',
            },
            body: jsonEncode({'logoutId': logoutId}),
          )
          .timeout(const Duration(seconds: 6));

      return res.statusCode >= 200 && res.statusCode < 300;
    } catch (_) {
      return false;
    }
  }
}
