import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme/app_theme.dart';
import '../features/auth/application/auth_controller.dart';
import '../features/notifications/application/notification_controller.dart';
import '../features/rides/application/driver_rides_controller.dart';
import 'router.dart';

class JatDriverApp extends ConsumerStatefulWidget {
  const JatDriverApp({super.key});

  @override
  ConsumerState<JatDriverApp> createState() => _JatDriverAppState();
}

class _JatDriverAppState extends ConsumerState<JatDriverApp>
    with WidgetsBindingObserver {
  static const MethodChannel _appLinksChannel =
      MethodChannel('bo.motojat.jat_driver/app_links');

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _appLinksChannel.setMethodCallHandler((call) async {
      if (call.method == 'onLink' && call.arguments is String) {
        await ref
            .read(authControllerProvider.notifier)
            .handleIncomingInvitationLink(call.arguments as String);
      }
    });
    Future.microtask(() async {
      ref.read(driverRidesControllerProvider);
      unawaited(
        ref
            .read(notificationControllerProvider.notifier)
            .initializePushListeners(),
      );
      try {
        final initialLink =
            await _appLinksChannel.invokeMethod<String>('getInitialLink');
        if (initialLink != null && initialLink.isNotEmpty) {
          await ref
              .read(authControllerProvider.notifier)
              .handleIncomingInvitationLink(initialLink);
        }
      } catch (_) {
        // Ignorar en entornos sin canal nativo (p. ej. widget tests).
      }
      unawaited(ref.read(authControllerProvider.notifier).restoreSession());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final ridesController = ref.read(driverRidesControllerProvider.notifier);
    switch (state) {
      case AppLifecycleState.resumed:
        ridesController.onAppResumed();
      case AppLifecycleState.paused:
      case AppLifecycleState.detached:
        ridesController.onAppPaused();
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final router = ref.watch(appRouterProvider);
    return MaterialApp.router(
      title: 'JATapp Mobile',
      theme: AppTheme.dark(),
      darkTheme: AppTheme.dark(),
      themeMode: ThemeMode.dark,
      routerConfig: router,
      debugShowCheckedModeBanner: false,
    );
  }
}
