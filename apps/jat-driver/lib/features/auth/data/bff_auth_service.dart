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
    final res = await _http.post(
      uri,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $accessToken',
      },
      body: jsonEncode({
        'currentPassword': currentPassword,
        'newPassword': newPassword,
      }),
    );

    if (res.statusCode >= 200 && res.statusCode < 300) {
      return;
    }

    String serverError = 'No se pudo actualizar la contraseña.';
    List<String> details = const [];
    try {
      final decoded = jsonDecode(res.body) as Map<String, dynamic>;
      if (decoded['error'] is String && (decoded['error'] as String).isNotEmpty) {
        serverError = decoded['error'] as String;
      }
      if (decoded['details'] is List) {
        details = (decoded['details'] as List).whereType<String>().toList();
      }
    } catch (_) {}

    if (res.statusCode == 401) {
      if (serverError.toLowerCase().contains('contraseña actual')) {
        throw AuthCredentialsException(serverError);
      }
      throw SessionRevokedException(serverError);
    }

    if (res.statusCode == 403) {
      throw AccountInactiveException(serverError);
    }

    final fullMessage =
        details.isNotEmpty ? '$serverError\n• ${details.join('\n• ')}' : serverError;
    throw NetworkOrServerException(fullMessage);
  }
}
