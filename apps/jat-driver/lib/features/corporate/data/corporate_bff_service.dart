import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../../core/config/env_config.dart';
import '../domain/corporate_context.dart';
import '../../auth/domain/driver_session.dart';

class CorporateBffException implements Exception {
  const CorporateBffException({
    required this.message,
    required this.statusCode,
    this.code,
  });

  final String message;
  final int statusCode;
  final String? code;

  bool get isAuthInvalid => statusCode == 401;
  bool get isForbidden => statusCode == 403;
  bool get isTerminalInvitationError =>
      statusCode == 404 || statusCode == 409 || statusCode == 410;

  @override
  String toString() => message;
}

abstract interface class CorporateBffService {
  Future<CorporateContextPayload> fetchContext({
    required String accessToken,
    bool mustChangePassword = false,
    DateTime? tokenValidAfter,
  });

  Future<InvitationAcceptanceResult> acceptInvitation({
    required String accessToken,
    required String invitationToken,
  });
}

class HttpCorporateBffService implements CorporateBffService {
  HttpCorporateBffService({
    required this.env,
    http.Client? httpClient,
  }) : _http = httpClient ?? http.Client();

  final EnvConfig env;
  final http.Client _http;

  String _validatedBaseUrl() {
    final base = env.bffBaseUrl.trim().replaceFirst(RegExp(r'/+$'), '');
    final uri = Uri.tryParse(base);
    if (base.isEmpty || uri == null || !uri.hasScheme || uri.host.isEmpty) {
      throw const CorporateBffException(
        message: 'BFF_BASE_URL no está configurado correctamente.',
        statusCode: 0,
      );
    }
    return base;
  }

  @override
  Future<CorporateContextPayload> fetchContext({
    required String accessToken,
    bool mustChangePassword = false,
    DateTime? tokenValidAfter,
  }) async {
    final base = _validatedBaseUrl();
    final res = await _http
        .get(
          Uri.parse('$base/api/company/context'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Accept': 'application/json',
          },
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      return CorporateContextPayload.fromJson(
        decoded,
        mustChangePassword: mustChangePassword,
        tokenValidAfter: tokenValidAfter,
      );
    }

    throw _buildError(res.statusCode, decoded, 'No se pudo obtener el contexto corporativo.');
  }

  @override
  Future<InvitationAcceptanceResult> acceptInvitation({
    required String accessToken,
    required String invitationToken,
  }) async {
    final base = _validatedBaseUrl();
    final res = await _http
        .post(
          Uri.parse('$base/api/auth/accept-invitation'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: jsonEncode({'token': invitationToken}),
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      final acceptance = decoded['acceptance'] as Map<String, dynamic>?;
      return InvitationAcceptanceResult(
        success: decoded['success'] == true,
        corporateRole: CorporateRole.tryParse(
          acceptance?['corporate_role'] as String?,
        ),
      );
    }

    throw _buildError(res.statusCode, decoded, 'No se pudo aceptar la invitación corporativa.');
  }

  static Map<String, dynamic>? _tryDecodeJson(String body) {
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {}
    return null;
  }

  static CorporateBffException _buildError(
    int statusCode,
    Map<String, dynamic>? decoded,
    String fallback,
  ) {
    final rawErr = (decoded?['error'] as String?)?.trim();
    final code = (decoded?['code'] as String?)?.trim();
    final msg = (rawErr != null && rawErr.isNotEmpty) ? rawErr : fallback;
    return CorporateBffException(
      message: msg,
      statusCode: statusCode,
      code: code,
    );
  }
}
