import 'package:material_ui/material_ui.dart';

import '../theme/app_colors.dart';
import '../theme/app_text_styles.dart';

enum StatusTone {
  info,
  onTheWay,
  success,
  warning,
  destructive,
  neutral,
}

/// Badge semántico alineado con los pills de `apps/jat-app` WebApp.
class StatusBadge extends StatelessWidget {
  const StatusBadge({
    super.key,
    required this.label,
    required this.tone,
    this.icon,
    this.compact = false,
  });

  final String label;
  final StatusTone tone;
  final IconData? icon;
  final bool compact;

  factory StatusBadge.forRideStatus(String status, {Key? key}) {
    switch (status.toLowerCase()) {
      case 'assigned':
        return StatusBadge(
          key: key,
          label: 'ASIGNADA',
          tone: StatusTone.info,
          icon: Icons.assignment_turned_in_outlined,
        );
      case 'ontheway':
        return StatusBadge(
          key: key,
          label: 'EN CAMINO',
          tone: StatusTone.onTheWay,
          icon: Icons.two_wheeler_rounded,
        );
      case 'completed':
        return StatusBadge(
          key: key,
          label: 'COMPLETADA',
          tone: StatusTone.success,
          icon: Icons.check_circle_outline,
        );
      case 'cancelled':
        return StatusBadge(
          key: key,
          label: 'CANCELADA',
          tone: StatusTone.destructive,
          icon: Icons.cancel_outlined,
        );
      default:
        return StatusBadge(
          key: key,
          label: status.toUpperCase(),
          tone: StatusTone.neutral,
        );
    }
  }

  factory StatusBadge.forSurchargeStatus(String status, {Key? key}) {
    switch (status.toLowerCase()) {
      case 'pending':
        return StatusBadge(
          key: key,
          label: 'AJUSTE PENDIENTE',
          tone: StatusTone.warning,
          icon: Icons.hourglass_top_rounded,
        );
      case 'approved':
        return StatusBadge(
          key: key,
          label: 'AJUSTE APROBADO',
          tone: StatusTone.success,
          icon: Icons.check_circle_outline,
        );
      case 'rejected':
        return StatusBadge(
          key: key,
          label: 'AJUSTE RECHAZADO',
          tone: StatusTone.destructive,
          icon: Icons.highlight_off_rounded,
        );
      default:
        return StatusBadge(
          key: key,
          label: status.toUpperCase(),
          tone: StatusTone.neutral,
        );
    }
  }

  factory StatusBadge.forDriverStatus(String? status, {Key? key}) {
    switch ((status ?? '').toLowerCase()) {
      case 'available':
        return StatusBadge(
          key: key,
          label: 'DISPONIBLE',
          tone: StatusTone.success,
          compact: true,
        );
      case 'offline':
        return StatusBadge(
          key: key,
          label: 'NO DISPONIBLE',
          tone: StatusTone.neutral,
          compact: true,
        );
      case 'busy':
        return StatusBadge(
          key: key,
          label: 'OCUPADO',
          tone: StatusTone.onTheWay,
          icon: Icons.two_wheeler_rounded,
          compact: true,
        );
      case 'baja':
        return StatusBadge(
          key: key,
          label: 'BAJA',
          tone: StatusTone.destructive,
          compact: true,
        );
      default:
        return StatusBadge(
          key: key,
          label: (status ?? '-').toUpperCase(),
          tone: StatusTone.neutral,
          compact: true,
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final (base, textColor) = switch (tone) {
      StatusTone.info => (AppColors.info, AppColors.infoText),
      StatusTone.onTheWay => (AppColors.onTheWay, AppColors.onTheWayText),
      StatusTone.success => (AppColors.success, AppColors.successText),
      StatusTone.warning => (AppColors.warning, AppColors.warningText),
      StatusTone.destructive => (
          AppColors.destructive,
          AppColors.destructiveText,
        ),
      StatusTone.neutral => (AppColors.neutral, AppColors.neutralText),
    };

    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: compact ? 8 : 10,
        vertical: compact ? 4 : 6,
      ),
      decoration: BoxDecoration(
        color: base.withValues(alpha: 0.18),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: base.withValues(alpha: 0.45)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: compact ? 12 : 14, color: textColor),
            const SizedBox(width: 5),
          ],
          Text(
            label,
            style: AppTextStyles.badge.copyWith(color: textColor),
          ),
        ],
      ),
    );
  }
}
