import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/errors/app_exception.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/supabase_auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/onboarding/application/onboarding_controller.dart';
import 'package:jat_driver/features/onboarding/data/onboarding_bff_service.dart';
import 'package:jat_driver/features/onboarding/domain/onboarding_models.dart';

class _MemStore implements SecureKeyValueStore {
  final Map<String, String> data = {};
  @override
  Future<void> delete(String key) async => data.remove(key);
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

class _FakeGateway implements AuthGateway {
  bool signOutCalled = false;
  bool googleLaunchResult = true;
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();
  Future<DriverProfileInfo> Function(PersistedAuthTokens tokens)?
      validateHandler;

  void emitEvent(AuthSessionEvent e) => _events.add(e);

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;
  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async =>
      null;
  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) =>
      throw UnimplementedError();
  @override
  Future<bool> signInWithGoogle() async => googleLaunchResult;
  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) =>
      throw UnimplementedError();
  @override
  Future<void> signOut() async {
    signOutCalled = true;
  }
  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) =>
      throw UnimplementedError();
  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) async {
    if (validateHandler != null) return validateHandler!(tokens);
    throw UnimplementedError();
  }
}

void main() {
  group('OnboardingValidator', () {
    test('valida datos personales, edad >= 18, moto, emergencia y fotos', () {
      expect(OnboardingValidator.validateFullName('Ab'), isNotNull);
      expect(OnboardingValidator.validateFullName('Carlos Perez'), isNull);
      expect(OnboardingValidator.validateNationalId('12'), isNotNull);
      expect(OnboardingValidator.validateNationalId('9876543'), isNull);
      expect(OnboardingValidator.validateBirthDate('2020-01-01'), isNotNull);
      expect(OnboardingValidator.validateBirthDate('1995-05-10'), isNull);
      expect(OnboardingValidator.validatePhone('123'), isNotNull);
      expect(OnboardingValidator.validatePhone('70011223'), isNull);
      expect(OnboardingValidator.validateBloodType('INVALID'), isNotNull);
      expect(OnboardingValidator.validateBloodType('O+'), isNull);
      expect(OnboardingValidator.validateDisplacementCc('10'), isNotNull);
      expect(OnboardingValidator.validateDisplacementCc('150'), isNull);
      expect(
        OnboardingValidator.validateEmergencyPhone('70011223', '70011223'),
        isNotNull,
      );
      expect(
        OnboardingValidator.validateEmergencyPhone('70099887', '70011223'),
        isNull,
      );

      final smallPng = Uint8List.fromList([1, 2, 3, 4]);
      expect(
        OnboardingValidator.validateImageFile(
          bytes: smallPng,
          mimeType: 'text/plain',
        ),
        isNotNull,
      );
      expect(
        OnboardingValidator.validateImageFile(
          bytes: Uint8List(5 * 1024 * 1024 + 1),
          mimeType: 'image/png',
        ),
        isNotNull,
      );
      expect(
        OnboardingValidator.validateImageFile(
          bytes: smallPng,
          mimeType: 'image/jpeg',
        ),
        isNull,
      );
    });
  });

  group('HttpOnboardingBffService & OnboardingController', () {
    const env = EnvConfig(
      environment: AppEnvironment.staging,
      supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
      supabaseAnonKey: 'anon-test',
      bffBaseUrl: 'http://127.0.0.1:3105',
    );

    test('ciclo status -> draft -> upload -> submit -> rejected -> retry', () async {
      String currentStatus = 'DRAFT';
      int attempt = 1;
      bool hasDriverPhoto = false;
      bool hasMotoPhoto = false;

      final mockClient = MockClient((req) async {
        final path = req.url.path;
        if (path.endsWith('/status')) {
          return http.Response(
            jsonEncode({
              'eligible': true,
              'userId': 'u1',
              'email': 'u1@jat.com',
              'hasRequest': true,
              'canEditDraft': currentStatus == 'DRAFT' || currentStatus == 'REJECTED',
              'canSubmit': currentStatus == 'DRAFT',
              'attemptCount': attempt,
              'currentRequest': {
                'id': 'req-$attempt',
                'attempt_number': attempt,
                'status': currentStatus,
                'full_name': 'Carlos QA',
                'has_driver_photo': hasDriverPhoto,
                'has_moto_photo': hasMotoPhoto,
                'rejection_reason':
                    currentStatus == 'REJECTED' ? 'Foto borrosa' : null,
              },
            }),
            200,
          );
        }
        if (path.endsWith('/draft')) {
          if (currentStatus == 'REJECTED') {
            attempt = 2;
            currentStatus = 'DRAFT';
            hasDriverPhoto = false;
            hasMotoPhoto = false;
          }
          return http.Response(
            jsonEncode({
              'success': true,
              'request': {
                'id': 'req-$attempt',
                'attempt_number': attempt,
                'status': 'DRAFT',
                'full_name': 'Carlos QA',
              },
            }),
            200,
          );
        }
        if (path.endsWith('/upload-url')) {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final kind = body['kind'] as String;
          if (kind == 'driver_photo') hasDriverPhoto = true;
          if (kind == 'moto_photo') hasMotoPhoto = true;
          return http.Response(
            jsonEncode({
              'requestId': 'req-$attempt',
              'kind': kind,
              'path': 'u1/req-$attempt/$kind.png',
              'signedUrl': 'https://storage.example/upload/$kind',
              'token': 'tok',
            }),
            200,
          );
        }
        if (req.url.host == 'storage.example') {
          return http.Response('', 200);
        }
        if (path.endsWith('/submit')) {
          currentStatus = 'PENDING';
          return http.Response(jsonEncode({'success': true, 'status': 'PENDING'}), 200);
        }
        return http.Response('{}', 404);
      });

      final bff = HttpOnboardingBffService(env: env, client: mockClient);
      final gw = _FakeGateway();
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
          onboardingBffServiceProvider.overrideWithValue(bff),
        ],
      );
      addTearDown(container.dispose);

      // Poner AuthState en onboarding
      container.read(authControllerProvider.notifier).state =
          const AuthState.onboarding(
        PersistedAuthTokens(
          accessToken: 'jwt-valid',
          refreshToken: 'ref-valid',
          userId: 'u1',
        ),
      );

      final ctrl = container.read(onboardingControllerProvider.notifier);
      await ctrl.loadStatus();
      expect(
        container.read(onboardingControllerProvider).status?.currentRequest?.status,
        OnboardingRequestStatus.draft,
      );

      final okDraft = await ctrl.saveDraft({'full_name': 'Carlos QA'});
      expect(okDraft, isTrue);

      final png = Uint8List.fromList([137, 80, 78, 71]);
      expect(
        await ctrl.uploadPhoto(
          kind: 'driver_photo',
          bytes: png,
          contentType: 'image/png',
        ),
        isTrue,
      );
      expect(
        await ctrl.uploadPhoto(
          kind: 'moto_photo',
          bytes: png,
          contentType: 'image/png',
        ),
        isTrue,
      );

      expect(await ctrl.submit(), isTrue);
      expect(
        container.read(onboardingControllerProvider).status?.currentRequest?.status,
        OnboardingRequestStatus.pending,
      );

      // Simular rechazo y reenvío
      currentStatus = 'REJECTED';
      await ctrl.loadStatus();
      expect(
        container.read(onboardingControllerProvider).status?.currentRequest?.rejectionReason,
        'Foto borrosa',
      );
      ctrl.beginRetryFromRejected();
      expect(container.read(onboardingControllerProvider).creatingRetryDraft, isTrue);
      await ctrl.saveDraft({'full_name': 'Carlos QA'});
      expect(
        container.read(onboardingControllerProvider).status?.currentRequest?.attemptNumber,
        2,
      );
    });

    test('401 revocado dispara signOut en OnboardingController', () async {
      final mockClient = MockClient(
        (_) async => http.Response(jsonEncode({'error': 'Revocado'}), 401),
      );
      final bff = HttpOnboardingBffService(env: env, client: mockClient);
      final gw = _FakeGateway();
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
          onboardingBffServiceProvider.overrideWithValue(bff),
        ],
      );
      addTearDown(container.dispose);

      container.read(authControllerProvider.notifier).state =
          const AuthState.onboarding(
        PersistedAuthTokens(
          accessToken: 'jwt-revoked',
          refreshToken: 'ref-revoked',
          userId: 'u1',
        ),
      );

      await container.read(onboardingControllerProvider.notifier).loadStatus();
      expect(gw.signOutCalled, isTrue);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
    });
  });

  group('Google OAuth AuthController (Bloque 4)', () {
    const env = EnvConfig(
      environment: AppEnvironment.staging,
      supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
      supabaseAnonKey: 'anon',
      bffBaseUrl: 'http://10.0.2.2:3105',
    );

    test('signedIn OAuth con CLIENT_USER inactivo pasa a AuthStatus.onboarding',
        () async {
      final mockClient = MockClient((_) async => http.Response(
            jsonEncode({
              'eligible': true,
              'profile': {'fullName': 'Google Driver', 'phone': null},
              'currentRequest': null,
              'history': [],
            }),
            200,
          ));
      final bff = HttpOnboardingBffService(env: env, client: mockClient);
      final gw = _FakeGateway()
        ..validateHandler = (tokens) async {
          throw OnboardingCandidateException(tokens: tokens);
        };
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
          onboardingBffServiceProvider.overrideWithValue(bff),
        ],
      );
      addTearDown(container.dispose);

      container.read(authControllerProvider);
      gw.emitEvent(
        const AuthSessionEvent(
          type: AuthSessionEventType.signedIn,
          accessToken: 'oauth-jwt',
          refreshToken: 'oauth-ref',
          userId: 'u-google-1',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final auth = container.read(authControllerProvider);
      expect(auth.status, AuthStatus.onboarding);
      expect(auth.onboardingTokens?.userId, 'u-google-1');
    });

    test('signedIn OAuth con cuenta activa de otro rol bloquea y limpia sesión',
        () async {
      final mockClient = MockClient((_) async => http.Response(
            jsonEncode({
              'error': 'Esta cuenta ya está activa en otro rol.',
              'code': 'ACCOUNT_ALREADY_ACTIVE',
            }),
            403,
          ));
      final bff = HttpOnboardingBffService(env: env, client: mockClient);
      final gw = _FakeGateway()
        ..validateHandler = (tokens) async {
          throw OnboardingCandidateException(tokens: tokens);
        };
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
          onboardingBffServiceProvider.overrideWithValue(bff),
        ],
      );
      addTearDown(container.dispose);

      container.read(authControllerProvider);
      gw.emitEvent(
        const AuthSessionEvent(
          type: AuthSessionEventType.signedIn,
          accessToken: 'oauth-jwt',
          refreshToken: 'oauth-ref',
          userId: 'u-client-active',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final auth = container.read(authControllerProvider);
      expect(auth.status, AuthStatus.unauthenticated);
      expect(gw.signOutCalled, isTrue);
      expect(auth.errorMessage, contains('otro rol'));
    });

    test('signedIn OAuth con sesión revocada (FASE 05) rechaza y limpia',
        () async {
      final gw = _FakeGateway()
        ..validateHandler = (_) async {
          throw const SessionRevokedException();
        };
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
        ],
      );
      addTearDown(container.dispose);

      container.read(authControllerProvider);
      gw.emitEvent(
        const AuthSessionEvent(
          type: AuthSessionEventType.signedIn,
          accessToken: 'oauth-jwt-old',
          refreshToken: 'oauth-ref-old',
          userId: 'u-revoked',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final auth = container.read(authControllerProvider);
      expect(auth.status, AuthStatus.unauthenticated);
      expect(gw.signOutCalled, isTrue);
    });

    test('signInWithGoogle retorna false y muestra error si no abre navegador',
        () async {
      final gw = _FakeGateway()..googleLaunchResult = false;
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
        ],
      );
      addTearDown(container.dispose);

      final ok = await container
          .read(authControllerProvider.notifier)
          .signInWithGoogle();
      expect(ok, isFalse);
      expect(
        container.read(authControllerProvider).status,
        AuthStatus.unauthenticated,
      );
      expect(container.read(authControllerProvider).errorMessage, isNotNull);
    });

    test(
        'error de red en BFF muestra mensaje de conectividad y conserva sesión sin cerrar',
        () async {
      final mockClient = MockClient((_) async => throw Exception('No network'));
      final bff = HttpOnboardingBffService(env: env, client: mockClient);
      final gw = _FakeGateway()
        ..validateHandler = (tokens) async {
          throw OnboardingCandidateException(tokens: tokens);
        };
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(_MemStore()),
          secureStorageProvider.overrideWith(
            (ref) => SecureSessionStorage(ref.read(secureKeyStoreProvider)),
          ),
          authGatewayProvider.overrideWithValue(gw),
          onboardingBffServiceProvider.overrideWithValue(bff),
        ],
      );
      addTearDown(container.dispose);

      container.read(authControllerProvider);
      gw.emitEvent(
        const AuthSessionEvent(
          type: AuthSessionEventType.signedIn,
          accessToken: 'oauth-jwt-net',
          refreshToken: 'oauth-ref-net',
          userId: 'u-net-err',
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));

      final auth = container.read(authControllerProvider);
      expect(auth.status, AuthStatus.unauthenticated);
      expect(gw.signOutCalled, isFalse);
      expect(auth.errorMessage, contains('verificar el estado de registro'));
    });
  });
}
