import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../domain/driver_balance_models.dart';

final driverBalanceRepositoryProvider = Provider<DriverBalanceRepository>((ref) {
  return SupabaseDriverBalanceRepository(ref.watch(supabaseClientProvider));
});

abstract interface class DriverBalanceRepository {
  Future<DriverCashSummary> fetchPendingSummary();
  Future<DriverSettlementsPage> fetchSettlements({
    required String driverId,
    DriverSettlementsCursor? cursor,
    int limit = 20,
  });
  Future<List<DriverSettlementItemDetail>> fetchSettlementItems({
    required String settlementId,
  });
}

class SupabaseDriverBalanceRepository implements DriverBalanceRepository {
  SupabaseDriverBalanceRepository(this._client);

  static const String _settlementColumns =
      'id, driver_id, period_start, period_end, cutoff_at, total_rides, '
      'gross_amount, driver_base_share, cash_collected, qr_collected, '
      'ticket_collected, bonus_amount, discount_amount, discount_reason, '
      'final_net_balance, result_type, settlement_status, payment_status, '
      'paid_at, rendition_reference, rendition_received_at, void_reason, '
      'voided_at, created_at';

  static const String _itemColumns =
      'id, settlement_id, ride_id, fare_amount_snapshot, driver_pct_snapshot, '
      'driver_share_snapshot, payment_method_snapshot, ticket_id, is_voided, '
      'ride_created_at';

  final SupabaseClient _client;

  @override
  Future<DriverCashSummary> fetchPendingSummary() async {
    try {
      final result = await _client.rpc<dynamic>(
        'get_driver_cash_summary',
        params: const {
          'p_period': 'all',
          'p_only_pending': true,
        },
      );
      if (result is Map<String, dynamic>) {
        return DriverCashSummary.fromRpc(result);
      }
      if (result is Map) {
        return DriverCashSummary.fromRpc(Map<String, dynamic>.from(result));
      }
      throw const NetworkOrServerException(
        'Respuesta inválida al consultar el resumen financiero.',
      );
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverSettlementsPage> fetchSettlements({
    required String driverId,
    DriverSettlementsCursor? cursor,
    int limit = 20,
  }) async {
    try {
      var query = _client
          .from('driver_settlements')
          .select(_settlementColumns)
          .eq('driver_id', driverId);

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
          .map(DriverSettlementSummary.fromMap)
          .toList(growable: false);

      final hasMore = parsed.length > limit;
      final pageItems = hasMore ? parsed.sublist(0, limit) : parsed;
      final last = pageItems.isNotEmpty ? pageItems.last : null;
      final nextCursor = (hasMore && last != null && last.createdAt != null)
          ? DriverSettlementsCursor(createdAt: last.createdAt!, id: last.id)
          : null;

      return DriverSettlementsPage(
        items: pageItems,
        hasMore: hasMore,
        nextCursor: nextCursor,
      );
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<List<DriverSettlementItemDetail>> fetchSettlementItems({
    required String settlementId,
  }) async {
    try {
      final rows = await _client
          .from('driver_settlement_items')
          .select(
            '$_itemColumns, ride:rides(ride_code, pickup_address, destination_address)',
          )
          .eq('settlement_id', settlementId)
          .order('ride_created_at', ascending: true);

      return (rows as List<dynamic>)
          .cast<Map<String, dynamic>>()
          .map(DriverSettlementItemDetail.fromMap)
          .toList(growable: false);
    } catch (e) {
      final mapped = ErrorMapper.map(e);
      if (mapped is SessionRevokedException ||
          mapped is AccountInactiveException) {
        throw mapped;
      }
      // Fallback sin relación foránea si la relación PostgREST falla.
      try {
        final rows = await _client
            .from('driver_settlement_items')
            .select(_itemColumns)
            .eq('settlement_id', settlementId)
            .order('ride_created_at', ascending: true);

        return (rows as List<dynamic>)
            .cast<Map<String, dynamic>>()
            .map(DriverSettlementItemDetail.fromMap)
            .toList(growable: false);
      } catch (fallbackErr) {
        throw ErrorMapper.map(fallbackErr);
      }
    }
  }
}
