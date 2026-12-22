import 'package:material_ui/material_ui.dart';

import 'app_colors.dart';

/// Jerarquía tipográfica oficial de JATapp:
/// - `Outfit` para títulos y encabezados.
/// - `Inter` para cuerpo, formularios y etiquetas.
/// - `JetBrainsMono` para importes monetarios (`Bs.`) y códigos de carrera.
abstract final class AppTextStyles {
  static const String headingFamily = 'Outfit';
  static const String bodyFamily = 'Inter';
  static const String monoFamily = 'JetBrainsMono';

  static const TextStyle displayTitle = TextStyle(
    fontFamily: headingFamily,
    fontSize: 28,
    fontWeight: FontWeight.w800,
    height: 1.15,
    letterSpacing: -0.5,
    color: AppColors.foreground,
  );

  static const TextStyle headline = TextStyle(
    fontFamily: headingFamily,
    fontSize: 22,
    fontWeight: FontWeight.w700,
    height: 1.2,
    letterSpacing: -0.3,
    color: AppColors.foreground,
  );

  static const TextStyle sectionTitle = TextStyle(
    fontFamily: headingFamily,
    fontSize: 17,
    fontWeight: FontWeight.w700,
    height: 1.25,
    color: AppColors.foreground,
  );

  static const TextStyle cardTitle = TextStyle(
    fontFamily: headingFamily,
    fontSize: 16,
    fontWeight: FontWeight.w700,
    height: 1.3,
    color: AppColors.foreground,
  );

  static const TextStyle body = TextStyle(
    fontFamily: bodyFamily,
    fontSize: 14,
    fontWeight: FontWeight.w400,
    height: 1.45,
    color: AppColors.foreground,
  );

  static const TextStyle bodyMedium = TextStyle(
    fontFamily: bodyFamily,
    fontSize: 14,
    fontWeight: FontWeight.w500,
    height: 1.45,
    color: AppColors.foreground,
  );

  static const TextStyle bodyMuted = TextStyle(
    fontFamily: bodyFamily,
    fontSize: 13,
    fontWeight: FontWeight.w400,
    height: 1.4,
    color: AppColors.mutedForeground,
  );

  static const TextStyle labelUppercase = TextStyle(
    fontFamily: bodyFamily,
    fontSize: 11,
    fontWeight: FontWeight.w700,
    letterSpacing: 0.9,
    height: 1.2,
    color: AppColors.mutedForeground,
  );

  static const TextStyle badge = TextStyle(
    fontFamily: bodyFamily,
    fontSize: 11,
    fontWeight: FontWeight.w800,
    letterSpacing: 0.6,
    height: 1.1,
  );

  static const TextStyle button = TextStyle(
    fontFamily: headingFamily,
    fontSize: 15,
    fontWeight: FontWeight.w800,
    letterSpacing: 0.5,
    height: 1.1,
  );

  static const TextStyle monoCode = TextStyle(
    fontFamily: monoFamily,
    fontSize: 13,
    fontWeight: FontWeight.w700,
    letterSpacing: 0.2,
    color: AppColors.info,
  );

  static const TextStyle monoFareLarge = TextStyle(
    fontFamily: monoFamily,
    fontSize: 26,
    fontWeight: FontWeight.w800,
    height: 1.1,
    color: AppColors.primary,
  );

  static const TextStyle monoFareCompact = TextStyle(
    fontFamily: monoFamily,
    fontSize: 15,
    fontWeight: FontWeight.w700,
    height: 1.2,
    color: AppColors.primary,
  );
}
