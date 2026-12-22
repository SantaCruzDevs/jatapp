import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';
import '../application/onboarding_controller.dart';
import '../domain/onboarding_models.dart';

class OnboardingStatusScreen extends ConsumerWidget {
  const OnboardingStatusScreen({
    super.key,
    required this.request,
  });

  final DriverRegistrationRequest request;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final obState = ref.watch(onboardingControllerProvider);
    final status = request.status;

    final (
      IconData icon,
      Color iconColor,
      String title,
      String subtitle,
      StatusTone tone,
      String badgeLabel,
    ) = switch (status) {
      OnboardingRequestStatus.pending => (
          Icons.hourglass_top_rounded,
          AppColors.warning,
          'Solicitud en espera de revisión',
          'Hemos recibido su postulación (Intento #${request.attemptNumber}). Un administrador revisará sus datos y fotografías.',
          StatusTone.warning,
          'PENDIENTE',
        ),
      OnboardingRequestStatus.inReview => (
          Icons.manage_search_rounded,
          AppColors.primary,
          'Solicitud en revisión',
          'Un administrador está revisando actualmente su expediente (Intento #${request.attemptNumber}).',
          StatusTone.info,
          'EN REVISIÓN',
        ),
      OnboardingRequestStatus.rejected => (
          Icons.cancel_outlined,
          AppColors.destructive,
          'Solicitud rechazada',
          'Su intento #${request.attemptNumber} fue rechazado. Puede corregir la información y enviar un nuevo intento.',
          StatusTone.destructive,
          'RECHAZADA',
        ),
      OnboardingRequestStatus.approved => (
          Icons.verified_rounded,
          AppColors.success,
          '¡Solicitud aprobada!',
          'Su cuenta de motoquero fue activada. Al ingresar iniciará en estado offline hasta que active su disponibilidad.',
          StatusTone.success,
          'APROBADA',
        ),
      _ => (
          Icons.info_outline,
          AppColors.mutedForeground,
          'Estado de solicitud',
          'Consulte el estado actual de su registro.',
          StatusTone.neutral,
          status.name.toUpperCase(),
        ),
    };

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        title: const Text('Estado de Postulación'),
        actions: [
          IconButton(
            tooltip: 'Actualizar estado',
            onPressed: obState.loading
                ? null
                : () => ref
                    .read(onboardingControllerProvider.notifier)
                    .loadStatus(),
            icon: const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: 'Cerrar sesión',
            onPressed: () =>
                ref.read(authControllerProvider.notifier).signOut(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Center(
                        child: StatusBadge(
                          label: badgeLabel,
                          tone: tone,
                        ),
                      ),
                      const SizedBox(height: 16),
                      Icon(icon, size: 56, color: iconColor),
                      const SizedBox(height: 16),
                      Text(
                        title,
                        textAlign: TextAlign.center,
                        style: AppTextStyles.headline,
                      ),
                      const SizedBox(height: 10),
                      Text(
                        subtitle,
                        textAlign: TextAlign.center,
                        style: AppTextStyles.bodyMuted,
                      ),
                      if (status == OnboardingRequestStatus.rejected &&
                          request.rejectionReason != null &&
                          request.rejectionReason!.trim().isNotEmpty) ...[
                        const SizedBox(height: 18),
                        OperationalBanner(
                          message: 'Motivo: ${request.rejectionReason!}',
                          tone: StatusTone.destructive,
                        ),
                      ],
                      if (obState.errorMessage != null) ...[
                        const SizedBox(height: 16),
                        OperationalBanner(
                          message: obState.errorMessage!,
                          tone: StatusTone.destructive,
                        ),
                      ],
                      const SizedBox(height: 24),
                      if (status == OnboardingRequestStatus.rejected)
                        PrimaryActionButton(
                          label: 'Corregir y Nuevo Intento',
                          onPressed: () => ref
                              .read(onboardingControllerProvider.notifier)
                              .beginRetryFromRejected(),
                        )
                      else if (status == OnboardingRequestStatus.approved)
                        PrimaryActionButton(
                          label: 'Ingresar como Motoquero',
                          isLoading: obState.loading,
                          onPressed: () => ref
                              .read(authControllerProvider.notifier)
                              .restoreSession(),
                        )
                      else
                        PrimaryActionButton(
                          label: 'Actualizar Estado',
                          isLoading: obState.loading,
                          onPressed: () => ref
                              .read(onboardingControllerProvider.notifier)
                              .loadStatus(),
                        ),
                      const SizedBox(height: 12),
                      OutlinedButton(
                        onPressed: () =>
                            ref.read(authControllerProvider.notifier).signOut(),
                        child: const Text('Cerrar sesión'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
