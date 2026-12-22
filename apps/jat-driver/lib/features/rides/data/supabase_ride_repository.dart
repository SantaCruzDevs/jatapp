import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';

final supabaseClientProvider = Provider<SupabaseClient>((ref) {
  throw UnimplementedError('supabaseClientProvider must be overridden at bootstrap');
});

final rideDetailRepositoryProvider = Provider<RideDetailRepository>((ref) {
  return SupabaseRideDetailRepository(ref.watch(supabaseClientProvider));
});

class DriverRideSummary {
  const DriverRideSummary({
    required this.id,
    required this.status,
    required this.pickupAddress,
    required this.destinationAddress,
    this.paymentMethod,
    this.initialFare,
    this.waitTimeCost,
    this.totalFare,
    this.createdAt,
    this.rideCode,
    this.driverId,
    this.surchargeStatus,
    this.surchargeAmount,
    this.surchargeReason,
    this.updatedAt,
  });

  final String id;
  final String status;
  final String pickupAddress;
  final String destinationAddress;
  final String? paymentMethod;
  final double? initialFare;
  final double? waitTimeCost;
  final double? totalFare;
  final String? createdAt;
  final String? rideCode;
  final String? driverId;
  final String? surchargeStatus;
  final double? surchargeAmount;
  final String? surchargeReason;
  final String? updatedAt;

  factory DriverRideSummary.fromMap(Map<String, dynamic> map) {
    final initialFareRaw = map['initial_fare'];
    final waitTimeCostRaw = map['wait_time_cost'];
    final fareRaw = map['total_fare'];
    final surchargeRaw = map['surcharge_amount'];
    return DriverRideSummary(
      id: map['id'] as String,
      status: (map['status'] as String?) ?? 'unknown',
      pickupAddress: (map['pickup_address'] as String?) ?? '-',
      destinationAddress: (map['destination_address'] as String?) ?? '-',
      paymentMethod: map['payment_method'] as String?,
      initialFare: initialFareRaw is num ? initialFareRaw.toDouble() : null,
      waitTimeCost: waitTimeCostRaw is num ? waitTimeCostRaw.toDouble() : null,
      totalFare: fareRaw is num ? fareRaw.toDouble() : null,
      createdAt: map['created_at'] as String?,
      rideCode: map['ride_code'] as String?,
      driverId: map['driver_id'] as String?,
      surchargeStatus: map['surcharge_status'] as String?,
      surchargeAmount: surchargeRaw is num ? surchargeRaw.toDouble() : null,
      surchargeReason: map['surcharge_reason'] as String?,
      updatedAt: map['updated_at'] as String?,
    );
  }
}

abstract interface class RideDetailRepository {
  Future<List<DriverRideSummary>> fetchActiveRides({required String driverId});
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId);
  Future<void> startRide({required String rideId});
  Future<void> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  });
  Future<bool> checkTicketEligible({required String rideId});
  Future<void> completeRide({
    required String rideId,
    required String paymentMethod,
  });
}

class SupabaseRideDetailRepository implements RideDetailRepository {
  SupabaseRideDetailRepository(this._client);

  static const String _rideColumns =
      'id, ride_code, driver_id, status, pickup_address, destination_address, '
      'payment_method, initial_fare, wait_time_cost, total_fare, '
      'surcharge_status, surcharge_amount, surcharge_reason, created_at, updated_at';

  final SupabaseClient _client;

  @override
  Future<List<DriverRideSummary>> fetchActiveRides({
    required String driverId,
  }) async {
    try {
      final rows = await _client
          .from('rides')
          .select(_rideColumns)
          .eq('driver_id', driverId)
          .inFilter('status', const ['assigned', 'ontheway'])
          .order('created_at', ascending: true);

      return (rows as List<dynamic>)
          .cast<Map<String, dynamic>>()
          .map(DriverRideSummary.fromMap)
          .toList(growable: false);
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<DriverRideSummary?> fetchAssignedRideById(String rideId) async {
    final row = await _client
        .from('rides')
        .select(_rideColumns)
        .eq('id', rideId)
        .maybeSingle();

    if (row == null) return null;
    return DriverRideSummary.fromMap(row);
  }

  @override
  Future<void> startRide({required String rideId}) async {
    try {
      final result = await _client.rpc<dynamic>(
        'update_ride_status_atomic',
        params: {
          'p_ride_id': rideId,
          'p_new_status': 'ontheway',
          'p_payment_method': null,
          'p_reason': null,
        },
      );
      if (result is Map<String, dynamic> && result['success'] == false) {
        final message = result['error'];
        throw NetworkOrServerException(
          message is String && message.isNotEmpty
              ? message
              : 'No se pudo iniciar la carrera.',
        );
      }
    } on AppException {
      rethrow;
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<void> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  }) async {
    try {
      final result = await _client.rpc<dynamic>(
        'request_ride_surcharge_atomic',
        params: {
          'p_ride_id': rideId,
          'p_amount': amount,
          'p_reason': reason.trim(),
        },
      );
      if (result is Map<String, dynamic> && result['success'] == false) {
        final message = result['error'];
        throw NetworkOrServerException(
          message is String && message.isNotEmpty
              ? message
              : 'No se pudo registrar la solicitud de sobrecargo.',
        );
      }
    } on AppException {
      rethrow;
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<bool> checkTicketEligible({required String rideId}) async {
    try {
      final result = await _client.rpc<dynamic>(
        'check_ride_ticket_eligible',
        params: {'p_ride_id': rideId},
      );
      return result == true;
    } on AppException {
      rethrow;
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<void> completeRide({
    required String rideId,
    required String paymentMethod,
  }) async {
    try {
      final result = await _client.rpc<dynamic>(
        'update_ride_status_atomic',
        params: {
          'p_ride_id': rideId,
          'p_new_status': 'completed',
          'p_payment_method': paymentMethod,
          'p_reason': null,
        },
      );
      if (result is Map<String, dynamic> && result['success'] == false) {
        final message = result['error'];
        throw NetworkOrServerException(
          message is String && message.isNotEmpty
              ? message
              : 'No se pudo finalizar la carrera.',
        );
      }
    } on AppException {
      rethrow;
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }
}
