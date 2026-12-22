import '../../rides/data/supabase_ride_repository.dart';

/// Cursor compuesto `(created_at, id)` para paginación estable sin duplicados.
class RideHistoryCursor {
  const RideHistoryCursor({
    required this.createdAt,
    required this.id,
  });

  final String createdAt;
  final String id;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is RideHistoryCursor &&
          runtimeType == other.runtimeType &&
          createdAt == other.createdAt &&
          id == other.id;

  @override
  int get hashCode => Object.hash(createdAt, id);
}

class RideHistoryPage {
  const RideHistoryPage({
    required this.items,
    required this.hasMore,
    this.nextCursor,
  });

  final List<DriverRideSummary> items;
  final bool hasMore;
  final RideHistoryCursor? nextCursor;
}
