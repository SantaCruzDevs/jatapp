import 'package:material_ui/material_ui.dart';

import '../theme/app_colors.dart';
import '../theme/app_text_styles.dart';

/// Caja destacada para tarifa autorizada en `Bs.` y método de pago.
class FareHighlightBox extends StatelessWidget {
  const FareHighlightBox({
    super.key,
    required this.totalFare,
    this.paymentMethod,
    this.label = 'TARIFA AUTORIZADA',
    this.highlighted = false,
  });

  final double? totalFare;
  final String? paymentMethod;
  final String label;
  final bool highlighted;

  @override
  Widget build(BuildContext context) {
    final fareText = totalFare != null
        ? 'Bs. ${totalFare!.toStringAsFixed(2)}'
        : 'Por definir';

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.background,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: highlighted
              ? AppColors.primary.withValues(alpha: 0.55)
              : AppColors.border,
        ),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: AppTextStyles.labelUppercase),
                const SizedBox(height: 6),
                Text(
                  fareText,
                  style: totalFare != null
                      ? AppTextStyles.monoFareLarge
                      : AppTextStyles.sectionTitle.copyWith(
                          color: AppColors.mutedForeground,
                        ),
                ),
              ],
            ),
          ),
          if (paymentMethod != null && paymentMethod!.isNotEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: AppColors.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: AppColors.border),
              ),
              child: Text(
                paymentMethod!,
                style: AppTextStyles.bodyMedium.copyWith(
                  fontSize: 12,
                  color: AppColors.secondaryForeground,
                ),
              ),
            ),
        ],
      ),
    );
  }
}
