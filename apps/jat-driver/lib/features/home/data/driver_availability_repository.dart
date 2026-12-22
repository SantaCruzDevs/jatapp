import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../rides/data/supabase_ride_repository.dart';

final driverAvailabilityRepositoryProvider =
    Provider<DriverAvailabilityRepository>((ref) {
  return SupabaseDriverAvailabilityRepository(
    ref.watch(supabaseClientProvider),
  );
});

abstract interface class DriverAvailabilityRepository {
  /// Consulta el estado operativo actual en `public.drivers` (solo lectura).
  Future<String?> fetchCurrentStatus({required String profileId});

  /// Actualiza la disponibilidad del conductor autenticado (`'available'` o
  /// `'offline'`) invocando `public.set_driver_availability_atomic(p_status)`.
  /// Retorna el estado confirmado por el backend.
  Future<String> setAvailability({required String status});
}

class SupabaseDriverAvailabilityRepository
    implements DriverAvailabilityRepository {
  SupabaseDriverAvailabilityRepository(this._client);

  final SupabaseClient _client;

  @override
  Future<String?> fetchCurrentStatus({required String profileId}) async {
    try {
      final row = await _client
          .from('drivers')
          .select('status')
          .eq('profile_id', profileId)
          .maybeSingle();
      final status = row?['status'];
      return status is String && status.isNotEmpty ? status : null;
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }

  @override
  Future<String> setAvailability({required String status}) async {
    try {
      final result = await _client.rpc<dynamic>(
        'set_driver_availability_atomic',
        params: {'p_status': status},
      );

      if (result is Map<String, dynamic>) {
        final confirmed = result['status'];
        if (confirmed is String && confirmed.isNotEmpty) {
          return confirmed;
        }
      }
      return status;
    } on PostgrestException catch (e) {
      final msg = e.message.toUpperCase();
      if (msg.contains('DRIVER_HAS_ACTIVE_RIDES')) {
        throw NetworkOrServerException(
          'No puedes desconectarte mientras tienes carreras asignadas o en curso.',
          e,
        );
      }
      if (msg.contains('DRIVER_IS_BAJA')) {
        throw const AccountInactiveException(
          'Tu cuenta de conductor se encuentra dada de baja.',
        );
      }
      if (msg.contains('INVALID_DRIVER_AVAILABILITY_STATUS')) {
        throw NetworkOrServerException(
          'Estado de disponibilidad no válido.',
          e,
        );
      }
      if (msg.contains('DRIVER_PROFILE_NOT_FOUND')) {
        throw const DriverProfileMissingException();
      }
      throw ErrorMapper.map(e);
    } catch (e) {
      throw ErrorMapper.map(e);
    }
  }
}
