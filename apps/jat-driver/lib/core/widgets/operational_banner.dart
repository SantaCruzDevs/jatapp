import 'package:material_ui/material_ui.dart';

import '../theme/app_colors.dart';
import '../theme/app_text_styles.dart';
import 'status_badge.dart';

/// Banner operativo oscuro para estados de red, errores o avisos de seguridad.
class OperationalBanner extends StatelessWidget {
  const OperationalBanner({
    super.key,
    required this.message,
    this.tone = StatusTone.info,
    this.icon,
    this.title,
    this.actionLabel,
    this.onAction,
  });

  final String message;
  final StatusTone tone;
  final IconData? icon;
  final String? title;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final (accent, textColor, defaultIcon) = switch (tone) {
      StatusTone.info => (
          AppColors.info,
          AppColors.infoText,
          Icons.info_outline,
        ),
      StatusTone.onTheWay => (
          AppColors.onTheWay,
          AppColors.onTheWayText,
          Icons.two_wheeler_rounded,
        ),
      StatusTone.success => (
          AppColors.success,
          AppColors.successText,
          Icons.check_circle_outline,
        ),
      StatusTone.warning => (
          AppColors.warning,
          AppColors.warningText,
          Icons.warning_amber_rounded,
        ),
      StatusTone.destructive => (
          AppColors.destructive,
          AppColors.destructiveText,
          Icons.error_outline,
        ),
      StatusTone.neutral => (
          AppColors.neutral,
          AppColors.neutralText,
          Icons.cloud_off_outlined,
        ),
    };

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: accent.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: accent.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Icon(icon ?? defaultIcon, size: 20, color: textColor),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                if (title != null) ...[
                  Text(
                    title!,
                    style: AppTextStyles.bodyMedium.copyWith(
                      color: textColor,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 2),
                ],
                Text(
                  message,
                  style: AppTextStyles.body.copyWith(
                    color: AppColors.foreground,
                    fontSize: 13,
                  ),
                ),
              ],
            ),
          ),
          if (actionLabel != null && onAction != null) ...[
            const SizedBox(width: 8),
            TextButton(
              onPressed: onAction,
              style: TextButton.styleFrom(
                foregroundColor: textColor,
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: Text(actionLabel!),
            ),
          ],
        ],
      ),
    );
  }
}
