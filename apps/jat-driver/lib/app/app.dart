import 'dart:async';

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
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    Future.microtask(() {
      ref.read(driverRidesControllerProvider);
      unawaited(
        ref
            .read(notificationControllerProvider.notifier)
            .initializePushListeners(),
      );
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
      title: 'JAT Driver',
      theme: AppTheme.dark(),
      darkTheme: AppTheme.dark(),
      themeMode: ThemeMode.dark,
      routerConfig: router,
      debugShowCheckedModeBanner: false,
    );
  }
}
