import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';

/// Placeholder controlado para la pestaña Balance (`FASE 04 — BLOQUE 1`).
/// No simula datos financieros ni ejecuta RPCs económicas hasta Etapa 7 y 8.
class DriverBalancePlaceholderScreen extends ConsumerWidget {
  const DriverBalancePlaceholderScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final profile = ref.watch(
      authControllerProvider.select((s) => s.session?.profile),
    );

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Balance'),
        actions: [
          IconButton(
            tooltip: 'Cerrar sesión',
            icon: const Icon(Icons.logout),
            onPressed: () =>
                ref.read(authControllerProvider.notifier).signOut(),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          width: 44,
                          height: 44,
                          decoration: BoxDecoration(
                            color: AppColors.primary.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: AppColors.primary.withValues(alpha: 0.4),
                            ),
                          ),
                          child: const Icon(
                            Icons.account_balance_wallet_rounded,
                            color: AppColors.primary,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                'Mi Balance y Mis Tickets',
                                style: AppTextStyles.sectionTitle,
                              ),
                              const SizedBox(height: 2),
                              Text(
                                profile?.movilNumber != null
                                    ? 'Móvil #${profile!.movilNumber} — ${profile.fullName}'
                                    : (profile?.fullName ?? 'Motoquero'),
                                style: AppTextStyles.bodyMuted,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    const OperationalBanner(
                      title: 'Módulo económico en preparación',
                      message:
                          'En las siguientes etapas podrás consultar aquí tu '
                          'resumen 80/20, tus liquidaciones y el acceso a '
                          'Mis Tickets.',
                      tone: StatusTone.info,
                      icon: Icons.schedule_rounded,
                    ),
                    const SizedBox(height: 14),
                    PrimaryActionButton(
                      label: 'Mis Tickets',
                      icon: Icons.confirmation_number_outlined,
                      onPressed: () => context.push('/tickets'),
                    ),
                    const SizedBox(height: 16),
                    const Text(
                      'PRÓXIMAMENTE EN BALANCE',
                      style: AppTextStyles.labelUppercase,
                    ),
                    const SizedBox(height: 8),
                    const _FeaturePreviewRow(
                      icon: Icons.receipt_long_outlined,
                      label: 'Resumen de efectivo, QR y liquidaciones 80/20',
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FeaturePreviewRow extends StatelessWidget {
  const _FeaturePreviewRow({
    required this.icon,
    required this.label,
  });

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Icon(icon, size: 18, color: AppColors.mutedForeground),
        const SizedBox(width: 10),
        Expanded(
          child: Text(label, style: AppTextStyles.bodyMuted),
        ),
      ],
    );
  }
}
