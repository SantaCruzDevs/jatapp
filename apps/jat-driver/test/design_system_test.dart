import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:jat_driver/core/theme/app_colors.dart';
import 'package:jat_driver/core/theme/app_text_styles.dart';
import 'package:jat_driver/core/theme/app_theme.dart';
import 'package:jat_driver/core/widgets/action_buttons.dart';
import 'package:jat_driver/core/widgets/fare_highlight_box.dart';
import 'package:jat_driver/core/widgets/operational_banner.dart';
import 'package:jat_driver/core/widgets/status_badge.dart';

void main() {
  test('AppTheme.dark expone tokens oficiales Dark-first de JATapp', () {
    final theme = AppTheme.dark();

    expect(theme.brightness, Brightness.dark);
    expect(theme.scaffoldBackgroundColor, AppColors.background);
    expect(theme.colorScheme.surface, AppColors.surface);
    expect(theme.colorScheme.primary, AppColors.primary);
    expect(theme.colorScheme.onPrimary, AppColors.primaryForeground);
    expect(theme.colorScheme.outline, AppColors.border);
    expect(AppTextStyles.headingFamily, 'Outfit');
    expect(AppTextStyles.bodyFamily, 'Inter');
    expect(AppTextStyles.monoFamily, 'JetBrainsMono');
  });

  testWidgets('StatusBadge mapea estados de carrera, recargo y conductor',
      (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.dark(),
        home: Scaffold(
          body: Column(
            children: [
              StatusBadge.forRideStatus('assigned'),
              StatusBadge.forRideStatus('ontheway'),
              StatusBadge.forRideStatus('completed'),
              StatusBadge.forSurchargeStatus('pending'),
              StatusBadge.forDriverStatus('available'),
            ],
          ),
        ),
      ),
    );

    expect(find.text('ASIGNADA'), findsOneWidget);
    expect(find.text('EN CAMINO'), findsOneWidget);
    expect(find.text('COMPLETADA'), findsOneWidget);
    expect(find.text('AJUSTE PENDIENTE'), findsOneWidget);
    expect(find.text('DISPONIBLE'), findsOneWidget);
  });

  testWidgets('FareHighlightBox y OperationalBanner renderizan correctamente',
      (tester) async {
    var retried = false;

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.dark(),
        home: Scaffold(
          body: Column(
            children: [
              const FareHighlightBox(
                totalFare: 25.5,
                paymentMethod: 'Efectivo',
                highlighted: true,
              ),
              OperationalBanner(
                title: 'Aviso',
                message: 'Error temporal',
                tone: StatusTone.destructive,
                actionLabel: 'Reintentar',
                onAction: () => retried = true,
              ),
              PrimaryActionButton(
                label: 'Confirmar',
                onPressed: () {},
              ),
              SecondaryActionButton(
                label: 'Volver',
                onPressed: () {},
              ),
            ],
          ),
        ),
      ),
    );

    expect(find.text('TARIFA AUTORIZADA'), findsOneWidget);
    expect(find.text('Bs. 25.50'), findsOneWidget);
    expect(find.text('Efectivo'), findsOneWidget);
    expect(find.text('Confirmar'), findsOneWidget);
    expect(find.text('Volver'), findsOneWidget);

    await tester.tap(find.text('Reintentar'));
    expect(retried, isTrue);
  });
}
