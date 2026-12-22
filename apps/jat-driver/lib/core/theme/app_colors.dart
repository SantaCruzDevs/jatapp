import 'package:material_ui/material_ui.dart';

/// Tokens cromáticos oficiales de JATapp (identidad Dark-first compartida con
/// `apps/jat-app/tailwind.config.ts` y `apps/jat-app/app/globals.css`).
abstract final class AppColors {
  // Colores base
  static const Color background = Color(0xFF0F172A);
  static const Color surface = Color(0xFF1E293B);
  static const Color surfaceElevated = Color(0xFF273549);
  static const Color border = Color(0xFF334155);

  // Marca
  static const Color primary = Color(0xFFFDDE12);
  static const Color primaryHover = Color(0xFFE5C800);
  static const Color primaryForeground = Color(0xFF0F172A);

  // Texto
  static const Color foreground = Color(0xFFF8FAFC);
  static const Color secondaryForeground = Color(0xFFCBD5E1);
  static const Color mutedForeground = Color(0xFF94A3B8);

  // Semánticos
  static const Color info = Color(0xFF38BDF8); // Assigned / Info
  static const Color infoText = Color(0xFF7DD3FC);

  static const Color onTheWay = Color(0xFFA855F7); // On the way
  static const Color onTheWayText = Color(0xFFD8B4FE);

  static const Color success = Color(0xFF10B981); // Completed / Success
  static const Color successText = Color(0xFF6EE7B7);

  static const Color warning = Color(0xFFF59E0B); // Pending / Warning
  static const Color warningText = Color(0xFFFCD34D);

  static const Color destructive = Color(0xFFF43F5E); // Rejected / Error
  static const Color destructiveText = Color(0xFFFDA4AF);

  static const Color neutral = Color(0xFF64748B);
  static const Color neutralText = Color(0xFFCBD5E1);
}
