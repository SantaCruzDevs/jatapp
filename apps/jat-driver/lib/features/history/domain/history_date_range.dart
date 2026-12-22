/// Filtros temporales para el Historial de carreras en `America/La_Paz` (UTC-4).
enum HistoryPeriodFilter {
  today('Hoy'),
  week('Esta semana'),
  month('Este mes'),
  custom('Personalizado');

  const HistoryPeriodFilter(this.label);
  final String label;
}

/// Rango semiabierto `[startUtcIso, endUtcIso)` calculado en `America/La_Paz` (`UTC-4`).
class HistoryDateRange {
  const HistoryDateRange({
    required this.startUtc,
    required this.endUtc,
  });

  final DateTime startUtc;
  final DateTime endUtc;

  String get startUtcIso => startUtc.toIso8601String();
  String get endUtcIso => endUtc.toIso8601String();

  static const Duration laPazOffset = Duration(hours: -4);

  /// Convierte un instante UTC a fecha/hora calendario de `America/La_Paz` (`UTC-4` fijo).
  static DateTime toLaPazWallClock(DateTime utcInstant) {
    return utcInstant.toUtc().add(laPazOffset);
  }

  /// Construye un instante UTC a partir de `year/month/day 00:00:00` en `America/La_Paz`.
  static DateTime laPazMidnightToUtc(int year, int month, int day) {
    return DateTime.utc(year, month, day, 4, 0, 0);
  }

  /// Resuelve el rango `[start, end)` para el filtro elegido usando `nowUtc` (inyectable para tests).
  static HistoryDateRange resolve(
    HistoryPeriodFilter filter, {
    DateTime? nowUtc,
    DateTime? customStart,
    DateTime? customEnd,
  }) {
    final laPazNow = toLaPazWallClock((nowUtc ?? DateTime.now()).toUtc());
    final todayStartUtc =
        laPazMidnightToUtc(laPazNow.year, laPazNow.month, laPazNow.day);

    switch (filter) {
      case HistoryPeriodFilter.today:
        return HistoryDateRange(
          startUtc: todayStartUtc,
          endUtc: todayStartUtc.add(const Duration(days: 1)),
        );

      case HistoryPeriodFilter.week:
        // Semana operativa MotoJAT: Lunes 00:00 -04:00 a Domingo 00:00 -04:00 exclusivo.
        // Si hoy es domingo (weekday == 7), retrocede 6 días al lunes de esa semana.
        final daysSinceMonday = laPazNow.weekday - DateTime.monday;
        final mondayLaPaz = DateTime.utc(
          laPazNow.year,
          laPazNow.month,
          laPazNow.day,
        ).subtract(Duration(days: daysSinceMonday));
        final start = laPazMidnightToUtc(
          mondayLaPaz.year,
          mondayLaPaz.month,
          mondayLaPaz.day,
        );
        return HistoryDateRange(
          startUtc: start,
          endUtc: start.add(const Duration(days: 6)),
        );

      case HistoryPeriodFilter.month:
        final start = laPazMidnightToUtc(laPazNow.year, laPazNow.month, 1);
        final nextMonthYear =
            laPazNow.month == 12 ? laPazNow.year + 1 : laPazNow.year;
        final nextMonth = laPazNow.month == 12 ? 1 : laPazNow.month + 1;
        final end = laPazMidnightToUtc(nextMonthYear, nextMonth, 1);
        return HistoryDateRange(startUtc: start, endUtc: end);

      case HistoryPeriodFilter.custom:
        final s = customStart ?? DateTime(laPazNow.year, laPazNow.month, laPazNow.day);
        final e = customEnd ?? s;
        final orderedStart = s.isAfter(e) ? e : s;
        final orderedEnd = s.isAfter(e) ? s : e;
        final start = laPazMidnightToUtc(
          orderedStart.year,
          orderedStart.month,
          orderedStart.day,
        );
        final endExclusive = laPazMidnightToUtc(
          orderedEnd.year,
          orderedEnd.month,
          orderedEnd.day,
        ).add(const Duration(days: 1));
        return HistoryDateRange(startUtc: start, endUtc: endExclusive);
    }
  }

  /// Formatea un timestamp ISO-8601 UTC a `DD/MM/YYYY HH:mm` en `America/La_Paz` (`UTC-4`).
  static String formatLaPazDateTime(String? isoTimestamp) {
    if (isoTimestamp == null || isoTimestamp.trim().isEmpty) return '-';
    final parsed = DateTime.tryParse(isoTimestamp);
    if (parsed == null) return '-';
    final lp = toLaPazWallClock(parsed);
    final dd = lp.day.toString().padLeft(2, '0');
    final mm = lp.month.toString().padLeft(2, '0');
    final yyyy = lp.year.toString();
    final hh = lp.hour.toString().padLeft(2, '0');
    final min = lp.minute.toString().padLeft(2, '0');
    return '$dd/$mm/$yyyy $hh:$min';
  }
}
