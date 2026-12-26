import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme/app_colors.dart';
import '../core/theme/app_text_styles.dart';
import '../features/auth/application/auth_controller.dart';
import '../features/auth/domain/driver_session.dart';
import '../features/auth/presentation/login_screen.dart';
import '../features/auth/presentation/must_change_password_screen.dart';
import '../features/balance/presentation/driver_balance_screen.dart';
import '../features/corporate/presentation/corporate_digital_ticket_screen.dart';
import '../features/corporate/presentation/corporate_home_screen.dart';
import '../features/corporate/presentation/corporate_ride_detail_screen.dart';
import '../features/corporate/presentation/corporate_ride_request_screen.dart';
import '../features/corporate/presentation/corporate_rides_list_screen.dart';
import '../features/corporate/presentation/corporate_shell_screen.dart';
import '../features/history/presentation/driver_history_screen.dart';
import '../features/home/presentation/driver_home_screen.dart';
import '../features/notifications/application/notification_controller.dart';
import '../features/onboarding/presentation/onboarding_wizard_screen.dart';
import '../features/onboarding/presentation/register_account_screen.dart';
import '../features/rides/presentation/ride_detail_screen.dart';
import '../features/shell/presentation/driver_shell_screen.dart';
import '../features/tickets/presentation/driver_tickets_screen.dart';

class _RouterRefreshNotifier extends ChangeNotifier {
  void trigger() => notifyListeners();
}

final appRouterProvider = Provider<GoRouter>((ref) {
  final refreshNotifier = _RouterRefreshNotifier();
  final log = ref.read(fcmLoggerProvider);

  ref.listen<AuthState>(
    authControllerProvider,
    (_, _) => refreshNotifier.trigger(),
  );
  ref.listen<String?>(
    notificationControllerProvider.select((s) => s.pendingRideId),
    (_, _) => refreshNotifier.trigger(),
  );

  final router = GoRouter(
    initialLocation: '/splash',
    refreshListenable: refreshNotifier,
    redirect: (context, state) {
      final authState = ref.read(authControllerProvider);
      final pendingRideId =
          ref.read(notificationControllerProvider).pendingRideId;
      final loc = state.matchedLocation;

      switch (authState.status) {
        case AuthStatus.initial:
        case AuthStatus.loading:
          return loc == '/splash' ? null : '/splash';
        case AuthStatus.unauthenticated:
          if (loc == '/login' || loc == '/register') return null;
          return '/login';
        case AuthStatus.onboarding:
          return loc == '/onboarding' ? null : '/onboarding';
        case AuthStatus.mustChangePassword:
          return loc == '/must-change-password'
              ? null
              : '/must-change-password';
        case AuthStatus.authenticated:
          if (pendingRideId != null && loc != '/rides/$pendingRideId') {
            final target = '/rides/$pendingRideId';
            log('Solicitud de navegación GoRouter: $loc -> $target');
            return target;
          }
          if (loc == '/home' ||
              loc == '/history' ||
              loc == '/balance' ||
              loc == '/tickets' ||
              loc.startsWith('/rides/')) {
            return null;
          }
          return '/home';
        case AuthStatus.authenticatedCorporate:
          if (loc == '/company/request' ||
              loc == '/company/rides' ||
              loc == '/company/account' ||
              loc.startsWith('/company/rides/')) {
            return null;
          }
          return '/company/request';
      }
    },
    routes: [
      GoRoute(
        path: '/company/home',
        redirect: (_, _) => '/company/request',
      ),
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) =>
            CorporateShellScreen(navigationShell: navigationShell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/company/request',
                builder: (context, state) => const CorporateRideRequestScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/company/rides',
                builder: (context, state) => const CorporateRidesListScreen(),
                routes: [
                  GoRoute(
                    path: ':id',
                    builder: (context, state) {
                      final rideId = state.pathParameters['id'] ?? '';
                      return CorporateRideDetailScreen(rideId: rideId);
                    },
                    routes: [
                      GoRoute(
                        path: 'ticket',
                        builder: (context, state) {
                          final rideId = state.pathParameters['id'] ?? '';
                          return CorporateDigitalTicketScreen(rideId: rideId);
                        },
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/company/account',
                builder: (context, state) => const CorporateHomeScreen(),
              ),
            ],
          ),
        ],
      ),
      GoRoute(
        path: '/splash',
        builder: (context, state) => const _SplashScreen(),
      ),
      GoRoute(
        path: '/login',
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: '/register',
        builder: (context, state) => const RegisterAccountScreen(),
      ),
      GoRoute(
        path: '/onboarding',
        builder: (context, state) => const OnboardingHostScreen(),
      ),
      GoRoute(
        path: '/must-change-password',
        builder: (context, state) => const MustChangePasswordScreen(),
      ),
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) =>
            DriverShellScreen(navigationShell: navigationShell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/history',
                builder: (context, state) => const DriverHistoryScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/home',
                builder: (context, state) => const DriverHomeScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/balance',
                builder: (context, state) => const DriverBalanceScreen(),
              ),
            ],
          ),
        ],
      ),
      GoRoute(
        path: '/tickets',
        builder: (context, state) => const DriverTicketsScreen(),
      ),
      GoRoute(
        path: '/rides/:rideId',
        builder: (context, state) => RideDetailScreen(
          rideId: state.pathParameters['rideId'] ?? '',
        ),
      ),
    ],
  );

  ref.onDispose(() {
    router.dispose();
    refreshNotifier.dispose();
  });

  return router;
});

class _SplashScreen extends StatelessWidget {
  const _SplashScreen();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 72,
                height: 72,
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: AppColors.primary.withValues(alpha: 0.6),
                    width: 1.5,
                  ),
                ),
                child: const Icon(
                  Icons.two_wheeler_rounded,
                  size: 38,
                  color: AppColors.primary,
                ),
              ),
              const SizedBox(height: 16),
              const Text('JATapp Mobile', style: AppTextStyles.headline),
              const SizedBox(height: 16),
              const SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(strokeWidth: 2.5),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
