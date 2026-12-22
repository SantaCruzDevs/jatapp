import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/errors/error_mapper.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../domain/driver_ticket_models.dart';

final driverTicketsRepositoryProvider = Provider<DriverTicketsRepository>((ref) {
  return SupabaseDriverTicketsRepository(ref.watch(supabaseClientProvider));
});

abstract interface class DriverTicketsRepository {
  Future<DriverTicketSummary> fetchPendingTicketsSummary();
  Future<DriverTicketsPage> fetchTicketRides({
    required String driverId,
    DriverTicketsCursor? cursor,
    int limit = 20,
  });
}

class SupabaseDriverTicketsRepository implements DriverTicketsRepository {
  SupabaseDriverTicketsRepository(this._client);

  static const String _ticketRideColumns =
      'id, ride_code, driver_id, status, pickup_address, destination_address, '
      'payment_method, initial_fare, wait_time_cost, total_fare, '
      'surcharge_status, surcharge_amount, surcharge_reason, '
      'is_settled, settlement_id, created_at, updated_at';

  static const String _settlementColumns =
      'id, settlement_status, payment_status, paid_at, '
      'rendition_reference, rendition_received_at, cutoff_at';

  final SupabaseClient _client;

  @override
  Future<DriverTicketSummary> fetchPendingTicketsSummary() async {
    try {
      final result = await _client.rpc<dynamic>(
        'get_driver_cash_summary',
        params: const {
          'p_period': 'all',
          'p_only_pending': true,
        },
      );
      if (result is Map<String, dynamic>) {
        return DriverTicketSummary.fromRpc(result);
      }
      if (result is Map) {
        return DriverTicketSummary.fromRpc(Map<String, dynamic>.from(result));
      }
      return const DriverTicketSummary(ticketPendingAmount: 0);
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverTicketsPage> fetchTicketRides({
    required String driverId,
    DriverTicketsCursor? cursor,
    int limit = 20,
  }) async {
    try {
      var query = _client
          .from('rides')
          .select(_ticketRideColumns)
          .eq('driver_id', driverId)
          .eq('status', 'completed')
          .eq('payment_method', 'Ticket');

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

      final rawList = (rows as List<dynamic>).cast<Map<String, dynamic>>();
      final hasMore = rawList.length > limit;
      final pageRows = hasMore ? rawList.sublist(0, limit) : rawList;

      // Batch query único a driver_settlements solo si existen settlement_ids no nulos.
      final settlementIds = pageRows
          .map((r) => r['settlement_id'])
          .whereType<String>()
          .where((id) => id.isNotEmpty)
          .toSet()
          .toList(growable: false);

      final settlementsById = <String, DriverSettlementRef>{};
      if (settlementIds.isNotEmpty) {
        final settlementRows = await _client
            .from('driver_settlements')
            .select(_settlementColumns)
            .inFilter('id', settlementIds);

        for (final row
            in (settlementRows as List<dynamic>).cast<Map<String, dynamic>>()) {
          final parsed = DriverSettlementRef.fromMap(row);
          settlementsById[parsed.id] = parsed;
        }
      }

      final items = pageRows.map((row) {
        final ride = DriverRideSummary.fromMap(row);
        final isSettled = row['is_settled'] == true;
        final settlementId = row['settlement_id'] as String?;
        return DriverTicketItem(
          ride: ride,
          isSettled: isSettled,
          settlementId: settlementId,
          settlement:
              settlementId != null ? settlementsById[settlementId] : null,
        );
      }).toList(growable: false);

      final lastRide = items.isNotEmpty ? items.last.ride : null;
      final nextCursor = (hasMore && lastRide != null && lastRide.createdAt != null)
          ? DriverTicketsCursor(createdAt: lastRide.createdAt!, id: lastRide.id)
          : null;

      return DriverTicketsPage(
        items: items,
        hasMore: hasMore,
        nextCursor: nextCursor,
      );
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }
}
