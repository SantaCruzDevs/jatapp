import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../../core/config/env_config.dart';
import '../domain/corporate_context.dart';
import '../domain/corporate_ride_models.dart';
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
  bool get isNotFound => statusCode == 404;
  bool get isConflict => statusCode == 409;
  bool get isGone => statusCode == 410;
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

  Future<CorporateRidesPageResult> fetchRides({
    required String accessToken,
    int page = 1,
    int pageSize = 20,
    String status = 'all',
    String period = 'all',
  });

  Future<CorporateActiveSyncResult> fetchActiveSync({
    required String accessToken,
    String? ifNoneMatch,
  });

  Future<CreateCorporateRideResult> createRide({
    required String accessToken,
    required CreateCorporateRideInput input,
  });

  Future<CorporateRide> fetchRideDetail({
    required String accessToken,
    required String rideId,
  });

  Future<QuoteResponseResult> respondToQuote({
    required String accessToken,
    required String rideId,
    required String quoteId,
    required String decision,
    String? reason,
  });

  Future<CorporateDigitalTicket> fetchDigitalTicket({
    required String accessToken,
    required String rideId,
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

  @override
  Future<CorporateRidesPageResult> fetchRides({
    required String accessToken,
    int page = 1,
    int pageSize = 20,
    String status = 'all',
    String period = 'all',
  }) async {
    final base = _validatedBaseUrl();
    final uri = Uri.parse('$base/api/company/rides').replace(
      queryParameters: {
        'page': '$page',
        'pageSize': '$pageSize',
        'status': status,
        'period': period,
      },
    );
    final res = await _http
        .get(
          uri,
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Accept': 'application/json',
          },
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      final rawRides = decoded['rides'] as List<dynamic>? ?? const [];
      final rides = rawRides
          .whereType<Map<String, dynamic>>()
          .map(CorporateRide.fromJson)
          .toList(growable: false);
      final paginationMap =
          decoded['pagination'] as Map<String, dynamic>? ?? const {};
      return CorporateRidesPageResult(
        rides: rides,
        pagination: CorporateRidesPagination.fromJson(paginationMap),
      );
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo obtener la lista de carreras corporativas.',
    );
  }

  @override
  Future<CorporateActiveSyncResult> fetchActiveSync({
    required String accessToken,
    String? ifNoneMatch,
  }) async {
    final base = _validatedBaseUrl();
    final headers = <String, String>{
      'Authorization': 'Bearer $accessToken',
      'Accept': 'application/json',
    };
    if (ifNoneMatch != null && ifNoneMatch.trim().isNotEmpty) {
      headers['If-None-Match'] = ifNoneMatch.trim();
    }

    final res = await _http
        .get(
          Uri.parse('$base/api/company/rides/active-sync'),
          headers: headers,
        )
        .timeout(const Duration(seconds: 15));

    final etag = res.headers['etag'] ?? res.headers['ETag'];
    if (res.statusCode == 304) {
      return CorporateActiveSyncResult(
        notModified: true,
        etag: etag ?? ifNoneMatch,
      );
    }

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      final rawRides = decoded['rides'] as List<dynamic>? ?? const [];
      final rides = rawRides
          .whereType<Map<String, dynamic>>()
          .map(CorporateActiveSyncRide.fromJson)
          .toList(growable: false);
      final serverTimeRaw = decoded['server_time'] as String?;
      final serverTime = serverTimeRaw != null
          ? DateTime.tryParse(serverTimeRaw)?.toUtc()
          : null;
      return CorporateActiveSyncResult(
        notModified: false,
        etag: etag,
        serverTime: serverTime,
        rides: rides,
      );
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo sincronizar las carreras activas.',
    );
  }

  @override
  Future<CreateCorporateRideResult> createRide({
    required String accessToken,
    required CreateCorporateRideInput input,
  }) async {
    final base = _validatedBaseUrl();
    final res = await _http
        .post(
          Uri.parse('$base/api/company/rides'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: jsonEncode(input.toJson()),
        )
        .timeout(const Duration(seconds: 20));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      return CreateCorporateRideResult.fromJson(decoded);
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo crear la solicitud de carrera.',
    );
  }

  @override
  Future<CorporateRide> fetchRideDetail({
    required String accessToken,
    required String rideId,
  }) async {
    final base = _validatedBaseUrl();
    final res = await _http
        .get(
          Uri.parse('$base/api/company/rides/$rideId'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Accept': 'application/json',
          },
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      final rideMap = decoded['ride'] as Map<String, dynamic>? ?? decoded;
      return CorporateRide.fromJson(rideMap);
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo obtener el detalle de la carrera.',
    );
  }

  @override
  Future<QuoteResponseResult> respondToQuote({
    required String accessToken,
    required String rideId,
    required String quoteId,
    required String decision,
    String? reason,
  }) async {
    final base = _validatedBaseUrl();
    final body = <String, dynamic>{
      'quote_id': quoteId,
      'decision': decision,
      if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim(),
    };
    final res = await _http
        .post(
          Uri.parse('$base/api/company/rides/$rideId/quote-response'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: jsonEncode(body),
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      return QuoteResponseResult.fromJson(decoded);
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo responder la cotización.',
    );
  }

  @override
  Future<CorporateDigitalTicket> fetchDigitalTicket({
    required String accessToken,
    required String rideId,
  }) async {
    final base = _validatedBaseUrl();
    final res = await _http
        .get(
          Uri.parse('$base/api/company/rides/$rideId/ticket'),
          headers: {
            'Authorization': 'Bearer $accessToken',
            'Accept': 'application/json',
          },
        )
        .timeout(const Duration(seconds: 15));

    final decoded = _tryDecodeJson(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300 && decoded != null) {
      final ticketMap = decoded['ticket'] as Map<String, dynamic>? ?? decoded;
      return CorporateDigitalTicket.fromJson(ticketMap);
    }

    throw _buildError(
      res.statusCode,
      decoded,
      'No se pudo obtener el comprobante digital.',
    );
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
