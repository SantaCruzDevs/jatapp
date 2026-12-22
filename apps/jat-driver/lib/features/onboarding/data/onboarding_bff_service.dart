import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../../../core/config/env_config.dart';
import '../domain/onboarding_models.dart';

class OnboardingBffException implements Exception {
  const OnboardingBffException({
    required this.statusCode,
    required this.message,
    this.code,
  });

  final int statusCode;
  final String message;
  final String? code;

  bool get isAuthRevoked => statusCode == 401;

  @override
  String toString() => message;
}

abstract interface class OnboardingBffService {
  Future<DriverOnboardingStatus> fetchStatus({required String accessToken});

  Future<DriverRegistrationRequest> saveDraft({
    required String accessToken,
    required Map<String, dynamic> payload,
  });

  Future<OnboardingUploadTicket> createUploadUrl({
    required String accessToken,
    required String kind,
    required String contentType,
    required int sizeBytes,
  });

  Future<void> uploadImageToSignedUrl({
    required String signedUrl,
    required Uint8List bytes,
    required String contentType,
  });

  Future<void> submitRequest({
    required String accessToken,
    required String requestId,
  });
}

class HttpOnboardingBffService implements OnboardingBffService {
  HttpOnboardingBffService({
    required this.env,
    http.Client? client,
  }) : _client = client ?? http.Client();

  final EnvConfig env;
  final http.Client _client;

  Uri _uri(String path) =>
      Uri.parse('${env.bffBaseUrl.replaceAll(RegExp(r'/+$'), '')}$path');

  Map<String, String> _headers(String accessToken) => {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $accessToken',
      };

  Map<String, dynamic> _decodeJson(http.Response res) {
    if (res.body.trim().isEmpty) return const {};
    try {
      final decoded = jsonDecode(res.body);
      return decoded is Map<String, dynamic> ? decoded : const {};
    } catch (_) {
      return const {};
    }
  }

  OnboardingBffException _mapError(http.Response res, String fallback) {
    final json = _decodeJson(res);
    return OnboardingBffException(
      statusCode: res.statusCode,
      message: (json['error'] as String?) ?? fallback,
      code: json['code'] as String?,
    );
  }

  @override
  Future<DriverOnboardingStatus> fetchStatus({
    required String accessToken,
  }) async {
    final res = await _client
        .get(_uri('/api/onboarding/driver/status'), headers: _headers(accessToken))
        .timeout(const Duration(seconds: 12));

    if (res.statusCode != 200) {
      throw _mapError(res, 'No se pudo consultar el estado de registro.');
    }
    return DriverOnboardingStatus.fromJson(_decodeJson(res));
  }

  @override
  Future<DriverRegistrationRequest> saveDraft({
    required String accessToken,
    required Map<String, dynamic> payload,
  }) async {
    final res = await _client
        .put(
          _uri('/api/onboarding/driver/draft'),
          headers: _headers(accessToken),
          body: jsonEncode(payload),
        )
        .timeout(const Duration(seconds: 12));

    if (res.statusCode != 200 && res.statusCode != 201) {
      throw _mapError(res, 'No se pudo guardar el borrador.');
    }
    final json = _decodeJson(res);
    final reqJson = json['request'];
    if (reqJson is! Map<String, dynamic>) {
      throw const OnboardingBffException(
        statusCode: 500,
        message: 'Respuesta inválida al guardar el borrador.',
      );
    }
    return DriverRegistrationRequest.fromJson(reqJson);
  }

  @override
  Future<OnboardingUploadTicket> createUploadUrl({
    required String accessToken,
    required String kind,
    required String contentType,
    required int sizeBytes,
  }) async {
    final res = await _client
        .post(
          _uri('/api/onboarding/driver/upload-url'),
          headers: _headers(accessToken),
          body: jsonEncode({
            'kind': kind,
            'contentType': contentType,
            'sizeBytes': sizeBytes,
          }),
        )
        .timeout(const Duration(seconds: 12));

    if (res.statusCode != 200) {
      throw _mapError(res, 'No se pudo preparar la carga de la fotografía.');
    }
    return OnboardingUploadTicket.fromJson(_decodeJson(res));
  }

  @override
  Future<void> uploadImageToSignedUrl({
    required String signedUrl,
    required Uint8List bytes,
    required String contentType,
  }) async {
    final res = await _client
        .put(
          Uri.parse(signedUrl),
          headers: {'Content-Type': contentType},
          body: bytes,
        )
        .timeout(const Duration(seconds: 30));

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw OnboardingBffException(
        statusCode: res.statusCode,
        message: 'No se pudo subir la fotografía. Intente nuevamente.',
      );
    }
  }

  @override
  Future<void> submitRequest({
    required String accessToken,
    required String requestId,
  }) async {
    final res = await _client
        .post(
          _uri('/api/onboarding/driver/submit'),
          headers: _headers(accessToken),
          body: jsonEncode({'requestId': requestId}),
        )
        .timeout(const Duration(seconds: 15));

    if (res.statusCode != 200) {
      throw _mapError(res, 'No se pudo enviar la solicitud de registro.');
    }
  }
}
