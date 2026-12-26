import 'dart:async';

import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../application/corporate_active_rides_sync_controller.dart';
import '../application/corporate_context_controller.dart';

class CorporateShellScreen extends ConsumerStatefulWidget {
  const CorporateShellScreen({
    super.key,
    required this.navigationShell,
  });

  final StatefulNavigationShell navigationShell;

  @override
  ConsumerState<CorporateShellScreen> createState() =>
      _CorporateShellScreenState();
}

class _CorporateShellScreenState extends ConsumerState<CorporateShellScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(ref.read(corporateContextProvider.notifier).loadIfNeeded());
      unawaited(
        ref.read(corporateActiveRidesSyncProvider.notifier).activateAndPoll(),
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    final activeSyncCount =
        ref.watch(corporateActiveRidesSyncProvider).rides.length;

    return Scaffold(
      backgroundColor: AppColors.background,
      body: widget.navigationShell,
      bottomNavigationBar: Container(
        decoration: const BoxDecoration(
          border: Border(
            top: BorderSide(color: AppColors.border),
          ),
        ),
        child: NavigationBarTheme(
          data: NavigationBarThemeData(
            backgroundColor: AppColors.surface,
            indicatorColor: AppColors.primary.withValues(alpha: 0.16),
            labelTextStyle: WidgetStateProperty.resolveWith((states) {
              final selected = states.contains(WidgetState.selected);
              return AppTextStyles.bodyMuted.copyWith(
                fontSize: 12,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                color: selected
                    ? AppColors.primary
                    : AppColors.mutedForeground,
              );
            }),
            iconTheme: WidgetStateProperty.resolveWith((states) {
              final selected = states.contains(WidgetState.selected);
              return IconThemeData(
                color: selected
                    ? AppColors.primary
                    : AppColors.mutedForeground,
                size: 22,
              );
            }),
          ),
          child: NavigationBar(
            selectedIndex: widget.navigationShell.currentIndex,
            onDestinationSelected: (index) {
              widget.navigationShell.goBranch(
                index,
                initialLocation: index == widget.navigationShell.currentIndex,
              );
            },
            destinations: [
              const NavigationDestination(
                icon: Icon(Icons.add_location_alt_outlined),
                selectedIcon: Icon(Icons.add_location_alt),
                label: 'Solicitar',
              ),
              NavigationDestination(
                icon: Badge(
                  isLabelVisible: activeSyncCount > 0,
                  label: Text('$activeSyncCount'),
                  child: const Icon(Icons.local_shipping_outlined),
                ),
                selectedIcon: Badge(
                  isLabelVisible: activeSyncCount > 0,
                  label: Text('$activeSyncCount'),
                  child: const Icon(Icons.local_shipping),
                ),
                label: 'Mis carreras',
              ),
              const NavigationDestination(
                icon: Icon(Icons.business_outlined),
                selectedIcon: Icon(Icons.business),
                label: 'Cuenta',
              ),
            ],
          ),
        ),
      ),
    );
  }
}
