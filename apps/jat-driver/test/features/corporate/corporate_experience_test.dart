import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:jat_driver/core/config/env_config.dart';
import 'package:jat_driver/core/storage/secure_session_storage.dart';
import 'package:jat_driver/features/auth/application/auth_controller.dart';
import 'package:jat_driver/features/auth/data/bff_auth_service.dart';
import 'package:jat_driver/features/auth/data/supabase_auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/auth_gateway.dart';
import 'package:jat_driver/features/auth/domain/driver_session.dart';
import 'package:jat_driver/features/corporate/application/corporate_active_rides_sync_controller.dart';
import 'package:jat_driver/features/corporate/application/corporate_context_controller.dart';
import 'package:jat_driver/features/corporate/data/corporate_bff_service.dart';
import 'package:jat_driver/features/corporate/domain/corporate_context.dart';
import 'package:jat_driver/features/corporate/domain/corporate_ride_models.dart';
import 'package:jat_driver/features/corporate/presentation/corporate_ride_detail_screen.dart';
import 'package:jat_driver/features/corporate/presentation/corporate_ride_request_screen.dart';
import 'package:jat_driver/features/onboarding/application/onboarding_controller.dart';
import 'package:jat_driver/features/onboarding/data/onboarding_bff_service.dart';

class _MemStore implements SecureKeyValueStore {
  final Map<String, String> data = {};

  @override
  Future<void> delete(String key) async => data.remove(key);

  @override
  Future<String?> read(String key) async => data[key];

  @override
  Future<void> write(String key, String value) async => data[key] = value;
}

class _StubBffAuth implements BffAuthService {
  @override
  Future<void> changeForcedPassword({
    required String accessToken,
    required String currentPassword,
    required String newPassword,
  }) async {}

  @override
  Future<bool> logoutGlobal({
    required String accessToken,
    required String logoutId,
  }) async =>
      true;
}

class _StubAuthGateway implements AuthGateway {
  final StreamController<AuthSessionEvent> _events =
      StreamController<AuthSessionEvent>.broadcast();
  int signOutCalls = 0;

  @override
  Stream<AuthSessionEvent> get sessionEvents => _events.stream;

  @override
  Future<DriverSession> signInWithPassword({
    required String email,
    required String password,
  }) async {
    throw const CorporateCandidateException(
      tokens: PersistedAuthTokens(
        accessToken: 'jwt-corp-1',
        refreshToken: 'refresh-1',
        userId: 'u-1',
      ),
      mustChangePassword: false,
    );
  }

  @override
  Future<bool> signInWithGoogle() async => true;

  @override
  Future<DriverSession?> restoreSession({required String refreshToken}) async =>
      null;

  @override
  Future<DriverProfileInfo> validateActiveDriverAccount({
    required String userId,
    required String accessToken,
  }) async =>
      throw UnimplementedError();

  @override
  Future<DriverProfileInfo> validateSessionForSignIn({
    required PersistedAuthTokens tokens,
  }) async =>
      throw const CorporateCandidateException(
        tokens: PersistedAuthTokens(
          accessToken: 'jwt-corp-1',
          refreshToken: 'refresh-1',
          userId: 'u-1',
        ),
        mustChangePassword: false,
      );

  @override
  Future<DriverSession> reauthenticateAfterPasswordChange({
    required String newPassword,
  }) async =>
      throw UnimplementedError();

  @override
  Future<void> signOut() async {
    signOutCalls += 1;
  }
}

class _FakeCorporateBff implements CorporateBffService {
  CorporateContextPayload? contextPayload;
  CorporateActiveSyncResult syncResult =
      const CorporateActiveSyncResult(notModified: false, rides: []);
  CorporateBffException? syncError;
  CorporateRide? detailRide;
  QuoteResponseResult? quoteResult;
  CorporateBffException? quoteError;
  int syncCalls = 0;
  String? lastIfNoneMatch;

  @override
  Future<CorporateContextPayload> fetchContext({
    required String accessToken,
    bool mustChangePassword = false,
    DateTime? tokenValidAfter,
  }) async {
    return contextPayload ??
        const CorporateContextPayload(
          profile: CorporateProfileInfo(
            profileId: 'u-1',
            fullName: 'Admin Corp',
            role: 'CLIENT_USER',
            isActive: true,
            mustChangePassword: false,
            companyId: 'c-1',
            rootCompanyId: 'c-1',
            companyName: 'Empresa Test',
            businessName: 'Empresa Test S.A.',
            corporateRole: CorporateRole.primaryAdmin,
            ticketAllowed: true,
            favoriteDriversEnabled: true,
          ),
          destinations: [],
          favoriteDrivers: [],
        );
  }

  @override
  Future<InvitationAcceptanceResult> acceptInvitation({
    required String accessToken,
    required String invitationToken,
  }) async =>
      const InvitationAcceptanceResult(
        success: true,
        corporateRole: CorporateRole.primaryAdmin,
      );

  @override
  Future<CorporateActiveSyncResult> fetchActiveSync({
    required String accessToken,
    String? ifNoneMatch,
  }) async {
    syncCalls += 1;
    lastIfNoneMatch = ifNoneMatch;
    if (syncError != null) throw syncError!;
    return syncResult;
  }

  @override
  Future<CorporateRidesPageResult> fetchRides({
    required String accessToken,
    int page = 1,
    int pageSize = 20,
    String status = 'all',
    String period = 'all',
  }) async {
    return const CorporateRidesPageResult(
      rides: [],
      pagination: CorporateRidesPagination(
        page: 1,
        pageSize: 20,
        totalCount: 0,
        unfilteredTotalCount: 0,
        totalPages: 1,
      ),
    );
  }

  @override
  Future<CreateCorporateRideResult> createRide({
    required String accessToken,
    required CreateCorporateRideInput input,
  }) async {
    throw UnimplementedError();
  }

  @override
  Future<CorporateRide> fetchRideDetail({
    required String accessToken,
    required String rideId,
  }) async {
    return detailRide!;
  }

  @override
  Future<QuoteResponseResult> respondToQuote({
    required String accessToken,
    required String rideId,
    required String quoteId,
    required String decision,
    String? reason,
  }) async {
    if (quoteError != null) throw quoteError!;
    return quoteResult!;
  }

  @override
  Future<CorporateDigitalTicket> fetchDigitalTicket({
    required String accessToken,
    required String rideId,
  }) async {
    throw UnimplementedError();
  }
}

void main() {
  const env = EnvConfig(
    environment: AppEnvironment.staging,
    supabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
    supabaseAnonKey: 'anon-key',
    bffBaseUrl: 'https://staging.motojat.santacruzdevs.com',
  );

  group('Etapa 3A - Modelos y HttpCorporateBffService', () {
    test('CorporateContextPayload parsea destinations y filtra favoriteDrivers elegibles', () {
      final payload = CorporateContextPayload.fromJson({
        'corporateRole': 'REQUESTER',
        'rootCompanyId': 'c-1',
        'ticketAllowed': false,
        'favoriteDriversEnabled': true,
        'company': {
          'id': 'c-1',
          'business_name': 'Empresa Demo S.R.L.',
          'trade_name': 'Empresa Demo',
          'nit': '999999',
        },
        'userProfile': {
          'id': 'u-1',
          'full_name': 'Ana Solicitante',
          'role': 'CLIENT_USER',
        },
        'destinations': [
          {
            'id': 'd-1',
            'label': 'Centro -> Equipetrol',
            'origin_address': 'Plaza 24',
            'destination_address': 'Av. San Martín',
            'base_fare': 25,
          },
        ],
        'favoriteDrivers': [
          {
            'driver_id': 'drv-1',
            'is_eligible_now': true,
            'driver': {
              'id': 'drv-1',
              'movil_number': '12',
              'profile': {'full_name': 'Juan Perez'},
            },
          },
          {
            'driver_id': 'drv-2',
            'is_eligible_now': false,
            'driver': {
              'id': 'drv-2',
              'movil_number': '18',
              'profile': {'full_name': 'Luis Ocupado'},
            },
          },
        ],
      }, mustChangePassword: false);

      expect(payload.destinationCount, 1);
      expect(payload.destinations.first.baseFare, 25);
      expect(payload.favoriteDriverCount, 2);
      expect(payload.eligibleFavoriteDrivers.length, 1);
      expect(payload.eligibleFavoriteDrivers.first.movilNumber, '12');
    });

    test('HttpCorporateBffService soporta active-sync ETag/304 y respondToQuote 410', () async {
      var callIndex = 0;
      final client = MockClient((request) async {
        callIndex += 1;
        if (request.url.path == '/api/company/rides/active-sync') {
          if (callIndex == 1) {
            return http.Response(
              jsonEncode({
                'success': true,
                'server_time': '2026-12-26T15:00:00Z',
                'rides': [
                  {
                    'id': 'r-1',
                    'ride_code': 'JAT-001',
                    'status': 'pending',
                    'fare_status': 'quoted',
                    'effective_fare_status': 'quoted',
                    'initial_fare': 0,
                    'total_fare': 35,
                    'active_quote_id': 'q-1',
                    'proposed_fare': 35,
                  }
                ],
              }),
              200,
              headers: {'etag': '"etag-v1"'},
            );
          }
          expect(request.headers['If-None-Match'], '"etag-v1"');
          return http.Response('', 304, headers: {'etag': '"etag-v1"'});
        }

        if (request.url.path == '/api/company/rides/r-1/quote-response') {
          return http.Response(
            jsonEncode({'error': 'Cotización expirada', 'code': 'QUOTE_EXPIRED'}),
            410,
          );
        }

        return http.Response('{}', 404);
      });

      final service = HttpCorporateBffService(env: env, httpClient: client);
      final sync1 = await service.fetchActiveSync(accessToken: 'tok');
      expect(sync1.notModified, isFalse);
      expect(sync1.etag, '"etag-v1"');
      expect(sync1.rides.single.proposedFare, 35);

      final sync2 = await service.fetchActiveSync(
        accessToken: 'tok',
        ifNoneMatch: sync1.etag,
      );
      expect(sync2.notModified, isTrue);

      await expectLater(
        () => service.respondToQuote(
          accessToken: 'tok',
          rideId: 'r-1',
          quoteId: 'q-1',
          decision: 'ACCEPT',
        ),
        throwsA(
          isA<CorporateBffException>()
              .having((e) => e.isGone, 'isGone', isTrue)
              .having((e) => e.code, 'code', 'QUOTE_EXPIRED'),
        ),
      );
    });
  });

  group('Etapa 3G - CorporateActiveRidesSyncController', () {
    test('detiene polling cuando rides está vacío y cierra sesión en 401', () async {
      final kv = _MemStore();
      final gw = _StubAuthGateway();
      final bff = _FakeCorporateBff();
      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(kv),
          secureStorageProvider.overrideWithValue(SecureSessionStorage(kv)),
          authGatewayProvider.overrideWithValue(gw),
          bffAuthServiceProvider.overrideWithValue(_StubBffAuth()),
          corporateBffServiceProvider.overrideWithValue(bff),
          onboardingBffServiceProvider.overrideWithValue(
            HttpOnboardingBffService(env: env),
          ),
        ],
      );
      addTearDown(container.dispose);

      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'admin@test.com', password: 'pw');

      await container
          .read(corporateActiveRidesSyncProvider.notifier)
          .activateAndPoll();
      expect(
        container.read(corporateActiveRidesSyncProvider).isPollingActive,
        isFalse,
      );

      bff.syncError = const CorporateBffException(
        message: 'Sesión revocada',
        statusCode: 401,
      );
      await container
          .read(corporateActiveRidesSyncProvider.notifier)
          .activateAndPoll();
      expect(gw.signOutCalls, greaterThanOrEqualTo(1));
    });
  });

  group('Etapa 3C/3E/3F - Widget Screens', () {
    testWidgets('CorporateRideRequestScreen muestra favoritos elegibles y aviso de reserva 10 min', (tester) async {
      final kv = _MemStore();
      final gw = _StubAuthGateway();
      final bff = _FakeCorporateBff()
        ..contextPayload = const CorporateContextPayload(
          profile: CorporateProfileInfo(
            profileId: 'u-1',
            fullName: 'Admin Corp',
            role: 'CLIENT_USER',
            isActive: true,
            mustChangePassword: false,
            companyId: 'c-1',
            rootCompanyId: 'c-1',
            companyName: 'Empresa Test',
            businessName: 'Empresa Test S.A.',
            corporateRole: CorporateRole.primaryAdmin,
            ticketAllowed: false,
            favoriteDriversEnabled: true,
          ),
          destinations: [],
          favoriteDrivers: [
            CorporateFavoriteDriver(
              driverId: 'drv-1',
              isEligibleNow: true,
              movilNumber: '07',
              fullName: 'Carlos Elegible',
            ),
            CorporateFavoriteDriver(
              driverId: 'drv-2',
              isEligibleNow: false,
              movilNumber: '99',
              fullName: 'Pedro No Disponible',
            ),
          ],
        );

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(kv),
          secureStorageProvider.overrideWithValue(SecureSessionStorage(kv)),
          authGatewayProvider.overrideWithValue(gw),
          bffAuthServiceProvider.overrideWithValue(_StubBffAuth()),
          corporateBffServiceProvider.overrideWithValue(bff),
          onboardingBffServiceProvider.overrideWithValue(
            HttpOnboardingBffService(env: env),
          ),
        ],
      );
      addTearDown(container.dispose);

      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'admin@test.com', password: 'pw');

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(home: CorporateRideRequestScreen()),
        ),
      );
      await tester.pumpAndSettle();

      await container.read(corporateContextProvider.notifier).refresh();
      await tester.pumpAndSettle();

      expect(find.text('Pago con Ticket no habilitado para esta empresa.'),
          findsOneWidget);

      await tester.ensureVisible(
        find.text('Seleccionar motoquero favorito'),
      );
      await tester.tap(find.text('Seleccionar motoquero favorito'));
      await tester.pumpAndSettle();

      expect(find.text('Móvil 07 — Carlos Elegible'), findsOneWidget);
      expect(find.text('Móvil 99 — Pedro No Disponible'), findsNothing);

      await tester.tap(find.text('Móvil 07 — Carlos Elegible').last);
      await tester.pumpAndSettle();

      expect(
        find.textContaining('Reserva temporal de 10 minutos'),
        findsOneWidget,
      );
    });

    testWidgets('CorporateRideDetailScreen renderiza cotización activa y botones Aceptar/Rechazar', (tester) async {
      final kv = _MemStore();
      final gw = _StubAuthGateway();
      final bff = _FakeCorporateBff()
        ..detailRide = CorporateRide(
          id: 'r-100',
          rideCode: 'JAT-100',
          status: 'pending',
          fareStatus: 'quoted',
          effectiveFareStatus: 'quoted',
          pickupAddress: 'Av. Cristo Redentor',
          destinationAddress: 'Parque Industrial',
          paymentMethod: 'Efectivo',
          initialFare: 0,
          totalFare: 45,
          activeQuote: CorporateRideQuote(
            id: 'q-100',
            quoteSource: 'CENTRAL_MANUAL',
            proposedFare: 45,
            quoteStatus: 'PENDING',
            expiresAt: DateTime.now().toUtc().add(const Duration(minutes: 5)),
          ),
        );

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(kv),
          secureStorageProvider.overrideWithValue(SecureSessionStorage(kv)),
          authGatewayProvider.overrideWithValue(gw),
          bffAuthServiceProvider.overrideWithValue(_StubBffAuth()),
          corporateBffServiceProvider.overrideWithValue(bff),
          onboardingBffServiceProvider.overrideWithValue(
            HttpOnboardingBffService(env: env),
          ),
        ],
      );
      addTearDown(container.dispose);

      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'admin@test.com', password: 'pw');

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: CorporateRideDetailScreen(rideId: 'r-100'),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Cotización de Central'), findsOneWidget);
      expect(find.text('Bs. 45.00'), findsOneWidget);
      expect(find.text('Aceptar cotización'), findsOneWidget);
      expect(find.text('Rechazar'), findsOneWidget);
    });

    test('Etapa 6B-1 & 6B-4: CreateCorporateRideInput trim y CorporateRideQuote estados', () {
      const input = CreateCorporateRideInput(
        pickupAddress: 'Origen',
        destinationAddress: 'Destino',
        cargoDescription: 'Sobre',
        recipientName: 'Ana',
        observations: '  Entregar en recepcion  ',
        paymentMethod: 'Efectivo',
      );
      expect(input.toJson()['observations'], 'Entregar en recepcion');

      final pendingResp = CorporateRideQuote.fromJson({
        'id': 'q1',
        'proposed_fare': 30,
        'quote_status': 'PENDING_RESPONSE',
        'is_expired': false,
      });
      expect(pendingResp.isPending, isTrue);

      final pendingLegacy = CorporateRideQuote.fromJson({
        'id': 'q2',
        'proposed_fare': 30,
        'quote_status': 'PENDING',
        'is_expired': false,
      });
      expect(pendingLegacy.isPending, isTrue);

      for (final st in ['ACCEPTED', 'REJECTED', 'EXPIRED', 'UNKNOWN_STATUS']) {
        final q = CorporateRideQuote.fromJson({
          'id': 'q-$st',
          'proposed_fare': 30,
          'quote_status': st,
          'is_expired': false,
        });
        expect(q.isPending, isFalse);
      }
    });

    testWidgets('Etapa 6B-1 & 6B-4: Observaciones obligatorias y PENDING_RESPONSE en UI', (tester) async {
      final kv = _MemStore();
      final gw = _StubAuthGateway();
      final bff = _FakeCorporateBff()
        ..detailRide = CorporateRide(
          id: 'r-200',
          rideCode: 'JAT-200',
          status: 'pending',
          fareStatus: 'quoted',
          effectiveFareStatus: 'quoted',
          pickupAddress: 'Av. Cristo Redentor',
          destinationAddress: 'Parque Industrial',
          paymentMethod: 'Efectivo',
          initialFare: 0,
          totalFare: 50,
          activeQuote: CorporateRideQuote(
            id: 'q-200',
            quoteSource: 'MANUAL_OPERATOR',
            proposedFare: 50,
            quoteStatus: 'PENDING_RESPONSE',
            expiresAt: DateTime.now().toUtc().add(const Duration(minutes: 5)),
          ),
        );

      final container = ProviderContainer(
        overrides: [
          envConfigProvider.overrideWithValue(env),
          secureKeyStoreProvider.overrideWithValue(kv),
          secureStorageProvider.overrideWithValue(SecureSessionStorage(kv)),
          authGatewayProvider.overrideWithValue(gw),
          bffAuthServiceProvider.overrideWithValue(_StubBffAuth()),
          corporateBffServiceProvider.overrideWithValue(bff),
          onboardingBffServiceProvider.overrideWithValue(
            HttpOnboardingBffService(env: env),
          ),
        ],
      );
      addTearDown(container.dispose);

      await container
          .read(authControllerProvider.notifier)
          .signIn(email: 'admin@test.com', password: 'pw');

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: CorporateRideRequestScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Observaciones obligatorias'), findsOneWidget);
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Observaciones obligatorias'),
        '   ',
      );
      await tester.ensureVisible(find.byType(ElevatedButton));
      await tester.tap(find.byType(ElevatedButton));
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.widgetWithText(TextFormField, 'Observaciones obligatorias'),
      );
      await tester.pumpAndSettle();

      expect(
        find.text('Ingresa las observaciones o instrucciones de entrega.'),
        findsOneWidget,
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MaterialApp(
            home: CorporateRideDetailScreen(rideId: 'r-200'),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Aceptar cotización'), findsOneWidget);
      expect(find.text('Rechazar'), findsOneWidget);
    });
  });
}
