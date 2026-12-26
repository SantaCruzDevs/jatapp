import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/data/supabase_auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:supabase_flutter/supabase_flutter.dart' as sb;

String _fakeJwt({required int iat}) {
  final header = base64Url.encode(utf8.encode('{"alg":"HS256","typ":"JWT"}')).replaceAll('=', '');
  final payload = base64Url
      .encode(utf8.encode('{"sub":"user-1","iat":$iat,"exp":${iat + 3600}}'))
      .replaceAll('=', '');
  return '$header.$payload.sig';
}

sb.SupabaseClient _buildStubSupabaseClient({
  required Map<String, dynamic>? profileRow,
  Map<String, dynamic>? driverRow,
  int authStatus = 200,
  Map<String, dynamic>? authErrorBody,
}) {
  final jwt = _fakeJwt(iat: 1800000000);
  final mockHttp = MockClient((request) async {
    final path = request.url.path;
    if (path.endsWith('/auth/v1/token')) {
      if (authStatus != 200) {
        return http.Response(
          jsonEncode(authErrorBody ?? {'error': 'invalid_grant', 'error_description': 'Invalid login credentials'}),
          authStatus,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response(
        jsonEncode({
          'access_token': jwt,
          'token_type': 'bearer',
          'expires_in': 3600,
          'refresh_token': 'refresh-tok-1',
          'user': {
            'id': 'user-1',
            'aud': 'authenticated',
            'role': 'authenticated',
            'email': 'qa@motojat.test',
            'app_metadata': <String, dynamic>{},
            'user_metadata': <String, dynamic>{},
            'created_at': '2026-01-01T00:00:00Z',
          },
        }),
        200,
        headers: {'content-type': 'application/json'},
      );
    }
    if (path.endsWith('/auth/v1/logout')) {
      return http.Response('', 204);
    }
    if (path.endsWith('/rest/v1/profiles')) {
      return http.Response(
        jsonEncode([profileRow]),
        200,
        request: request,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (path.endsWith('/rest/v1/drivers')) {
      return http.Response(
        jsonEncode([driverRow]),
        200,
        request: request,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    return http.Response('{}', 200, request: request, headers: {'content-type': 'application/json'});
  });

  return sb.SupabaseClient(
    'https://sfasatzcowqwrtgsbagh.supabase.co',
    'anon-test-key',
    httpClient: mockHttp,
    authOptions: const sb.AuthClientOptions(autoRefreshToken: false),
  );
}

void main() {
  test('F08-QA-01: SupabaseAuthGateway lanza CorporateCandidateException para CLIENT_USER activo', () async {
    final client = _buildStubSupabaseClient(
      profileRow: {
        'id': 'user-1',
        'full_name': 'QA Corporate',
        'role': 'CLIENT_USER',
        'avatar_url': null,
        'is_active': true,
        'must_change_password': false,
        'token_valid_after': null,
      },
    );
    final gateway = SupabaseAuthGateway(client);

    await expectLater(
      gateway.signInWithPassword(email: 'corp@motojat.test', password: 'secret'),
      throwsA(
        isA<CorporateCandidateException>()
            .having((e) => e.mustChangePassword, 'mustChangePassword', false),
      ),
    );

    await expectLater(
      gateway.validateSessionForSignIn(
        tokens: PersistedAuthTokens(
          accessToken: _fakeJwt(iat: 1800000000),
          refreshToken: 'r-1',
          userId: 'user-1',
        ),
      ),
      throwsA(isA<CorporateCandidateException>()),
    );
  });

  test('SupabaseAuthGateway mantiene flujo DRIVER activo', () async {
    final client = _buildStubSupabaseClient(
      profileRow: {
        'id': 'user-1',
        'full_name': 'Moto QA',
        'role': 'DRIVER',
        'avatar_url': null,
        'is_active': true,
        'must_change_password': false,
        'token_valid_after': null,
      },
      driverRow: {
        'id': 'drv-1',
        'movil_number': 99,
        'status': 'offline',
      },
    );
    final gateway = SupabaseAuthGateway(client);

    final session = await gateway.signInWithPassword(
      email: 'drv@motojat.test',
      password: 'secret',
    );
    expect(session, isA<DriverSession>());
    expect(session.profile.movilNumber, 99);
    expect(session.profile.driverStatus, 'offline');
  });

  test('SupabaseAuthGateway mantiene OnboardingCandidateException, UnauthorizedRoleException y ErrorMapper', () async {
    final inactiveClient = _buildStubSupabaseClient(
      profileRow: {
        'id': 'user-1',
        'full_name': 'Invitado',
        'role': 'CLIENT_USER',
        'avatar_url': null,
        'is_active': false,
        'must_change_password': false,
        'token_valid_after': null,
      },
    );
    await expectLater(
      SupabaseAuthGateway(inactiveClient)
          .signInWithPassword(email: 'inv@motojat.test', password: 'secret'),
      throwsA(isA<OnboardingCandidateException>()),
    );

    final adminClient = _buildStubSupabaseClient(
      profileRow: {
        'id': 'user-1',
        'full_name': 'Admin Interno',
        'role': 'ADMIN',
        'avatar_url': null,
        'is_active': true,
        'must_change_password': false,
        'token_valid_after': null,
      },
    );
    await expectLater(
      SupabaseAuthGateway(adminClient)
          .signInWithPassword(email: 'admin@motojat.test', password: 'secret'),
      throwsA(isA<UnauthorizedRoleException>()),
    );

    final badCredsClient = _buildStubSupabaseClient(
      profileRow: null,
      authStatus: 400,
    );
    await expectLater(
      SupabaseAuthGateway(badCredsClient)
          .signInWithPassword(email: 'bad@motojat.test', password: 'wrong'),
      throwsA(isA<AuthCredentialsException>()),
    );
  });
}
