import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';

class CorporateHomeScreen extends ConsumerWidget {
  const CorporateHomeScreen({super.key});

  static const TextStyle _captionStyle = TextStyle(
    fontFamily: AppTextStyles.bodyFamily,
    fontSize: 12,
    fontWeight: FontWeight.w400,
    height: 1.4,
    color: AppColors.mutedForeground,
  );

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authState = ref.watch(authControllerProvider);
    final corporate = authState.corporateSession?.profile;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        title: const Text(
          'Portal Corporativo',
          style: AppTextStyles.sectionTitle,
        ),
        actions: [
          IconButton(
            tooltip: 'Cerrar sesión',
            icon: const Icon(
              Icons.logout_rounded,
              color: AppColors.secondaryForeground,
            ),
            onPressed: () async {
              await ref.read(authControllerProvider.notifier).signOut();
            },
          ),
        ],
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Container(
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: AppColors.primary.withValues(alpha: 0.35),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: AppColors.primary.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: const Icon(
                            Icons.business_rounded,
                            color: AppColors.primary,
                            size: 26,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                corporate?.companyName ?? 'Empresa Corporativa',
                                style: AppTextStyles.sectionTitle,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                              if (corporate?.nit != null &&
                                  corporate!.nit!.isNotEmpty)
                                Text(
                                  'NIT: ${corporate.nit}',
                                  style: _captionStyle,
                                ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        _Badge(
                          label: corporate?.corporateRole.label ?? 'Corporativo',
                          color: AppColors.primary,
                        ),
                        _Badge(
                          label: (corporate?.ticketAllowed ?? false)
                              ? 'Convenio Ticket Activo'
                              : 'Modalidad Efectivo / QR',
                          color: (corporate?.ticketAllowed ?? false)
                              ? AppColors.success
                              : AppColors.secondaryForeground,
                        ),
                      ],
                    ),
                    if (corporate != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        'Usuario: ${corporate.fullName}',
                        style: AppTextStyles.body,
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 20),
              const _PlaceholderCard(
                icon: Icons.add_location_alt_rounded,
                title: 'Solicitar Carrera',
                subtitle:
                    'Disponible en el siguiente bloque (tarifario contractual, rutas personalizadas y método de pago).',
              ),
              const SizedBox(height: 12),
              _PlaceholderCard(
                icon: Icons.history_rounded,
                title: corporate?.corporateRole == CorporateRole.primaryAdmin
                    ? 'Historial de la Empresa'
                    : 'Mis Carreras Solicitadas',
                subtitle:
                    'Seguimiento de despachos y comprobantes digitales en preparación.',
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Text(
        label,
        style: CorporateHomeScreen._captionStyle.copyWith(
          color: color,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class _PlaceholderCard extends StatelessWidget {
  const _PlaceholderCard({
    required this.icon,
    required this.title,
    required this.subtitle,
  });

  final IconData icon;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: AppColors.primary, size: 24),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTextStyles.cardTitle),
                const SizedBox(height: 4),
                Text(subtitle, style: CorporateHomeScreen._captionStyle),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
