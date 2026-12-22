import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/errors/error_mapper.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../domain/history_date_range.dart';
import '../domain/ride_history_models.dart';

final rideHistoryRepositoryProvider = Provider<RideHistoryRepository>((ref) {
  return SupabaseRideHistoryRepository(ref.watch(supabaseClientProvider));
});

abstract interface class RideHistoryRepository {
  Future<RideHistoryPage> fetchCompletedRides({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit = 20,
  });
}

class SupabaseRideHistoryRepository implements RideHistoryRepository {
  SupabaseRideHistoryRepository(this._client);

  /// Columnas estrictamente autorizadas para `DRIVER` en `public.rides` (RLS).
  static const String _historyColumns =
      'id, ride_code, driver_id, status, pickup_address, destination_address, '
      'payment_method, initial_fare, wait_time_cost, total_fare, '
      'surcharge_status, surcharge_amount, surcharge_reason, created_at, updated_at';

  final SupabaseClient _client;

  @override
  Future<RideHistoryPage> fetchCompletedRides({
    required String driverId,
    required HistoryDateRange dateRange,
    RideHistoryCursor? cursor,
    int limit = 20,
  }) async {
    try {
      var query = _client
          .from('rides')
          .select(_historyColumns)
          .eq('driver_id', driverId)
          .eq('status', 'completed')
          .gte('created_at', dateRange.startUtcIso)
          .lt('created_at', dateRange.endUtcIso);

      if (cursor != null) {
        query = query.or(
          'created_at.lt.${cursor.createdAt},'
          'and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})',
        );
      }

      final rows = await query
          .order('created_at', ascending: false)
          .order('id', ascending: false)
          .limit(limit + 1);

      final parsed = (rows as List<dynamic>)
          .cast<Map<String, dynamic>>()
          .map(DriverRideSummary.fromMap)
          .toList(growable: false);

      final hasMore = parsed.length > limit;
      final pageItems = hasMore ? parsed.sublist(0, limit) : parsed;
      final last = pageItems.isNotEmpty ? pageItems.last : null;
      final nextCursor = (hasMore && last != null && last.createdAt != null)
          ? RideHistoryCursor(createdAt: last.createdAt!, id: last.id)
          : null;

      return RideHistoryPage(
        items: pageItems,
        hasMore: hasMore,
        nextCursor: nextCursor,
      );
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }
}
