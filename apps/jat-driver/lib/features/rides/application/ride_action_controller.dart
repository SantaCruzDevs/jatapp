import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../../home/application/driver_availability_controller.dart';
import '../data/supabase_ride_repository.dart';
import 'driver_rides_controller.dart';

final rideActionControllerProvider =
    NotifierProvider<RideActionController, RideActionState>(
  RideActionController.new,
);

class RideActionState {
  const RideActionState({
    this.activeRideId,
    this.isSubmitting = false,
    this.errorMessage,
  });

  const RideActionState.idle()
      : activeRideId = null,
        isSubmitting = false,
        errorMessage = null;

  final String? activeRideId;
  final bool isSubmitting;
  final String? errorMessage;

  RideActionState copyWith({
    String? activeRideId,
    bool clearActiveRideId = false,
    bool? isSubmitting,
    String? errorMessage,
    bool clearErrorMessage = false,
  }) {
    return RideActionState(
      activeRideId:
          clearActiveRideId ? null : (activeRideId ?? this.activeRideId),
      isSubmitting: isSubmitting ?? this.isSubmitting,
      errorMessage:
          clearErrorMessage ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

/// Controlador de acciones operativas sobre carreras (`FASE 03 BLOQUE 5`).
/// Etapa 3 implementa exclusivamente `assigned` -> `ontheway` vía
/// `public.update_ride_status_atomic`.
class RideActionController extends Notifier<RideActionState> {
  Future<void>? _inFlight;
  String? _boundDriverId;

  RideDetailRepository get _repo => ref.read(rideDetailRepositoryProvider);

  @override
  RideActionState build() {
    final (authStatus, driverId) = ref.watch(
      authControllerProvider.select(
        (s) => (s.status, s.session?.profile.driverId),
      ),
    );

    if (authStatus != AuthStatus.authenticated || driverId == null) {
      _boundDriverId = null;
      _inFlight = null;
      return const RideActionState.idle();
    }

    _boundDriverId = driverId;
    return const RideActionState.idle();
  }

  void clearError() {
    if (state.errorMessage != null) {
      state = state.copyWith(clearErrorMessage: true);
    }
  }

  static const Set<String> validPaymentMethods = {'Efectivo', 'QR', 'Ticket'};

  Future<bool> startRide(String rideId) {
    return _runAction(
      rideId: rideId,
      syncReason: 'ride_started',
      action: () => _repo.startRide(rideId: rideId),
    );
  }

  Future<bool> requestSurcharge({
    required String rideId,
    required double amount,
    required String reason,
  }) {
    return _runAction(
      rideId: rideId,
      syncReason: 'surcharge_requested',
      action: () => _repo.requestSurcharge(
        rideId: rideId,
        amount: amount,
        reason: reason,
      ),
    );
  }

  Future<bool> checkTicketEligible(String rideId) async {
    try {
      return await _repo.checkTicketEligible(rideId: rideId);
    } catch (_) {
      return false;
    }
  }

  Future<bool> completeRide({
    required String rideId,
    required String paymentMethod,
  }) async {
    if (!validPaymentMethods.contains(paymentMethod)) {
      state = RideActionState(
        activeRideId: rideId,
        isSubmitting: false,
        errorMessage: 'Método de pago no válido.',
      );
      return false;
    }
    return _runAction(
      rideId: rideId,
      syncReason: 'ride_completed',
      action: () => _repo.completeRide(
        rideId: rideId,
        paymentMethod: paymentMethod,
      ),
    );
  }

  Future<bool> _runAction({
    required String rideId,
    required String syncReason,
    required Future<void> Function() action,
  }) async {
    if (_inFlight != null || state.isSubmitting) {
      return false;
    }
    final expectedDriverId = _boundDriverId;
    if (expectedDriverId == null) {
      return false;
    }

    state = RideActionState(
      activeRideId: rideId,
      isSubmitting: true,
    );

    final completer = Completer<void>();
    _inFlight = completer.future;

    try {
      await action();
      if (_boundDriverId != expectedDriverId) {
        return false;
      }
      state = const RideActionState.idle();
      await ref
          .read(driverRidesControllerProvider.notifier)
          .syncNow(reason: syncReason);
      await ref
          .read(driverAvailabilityControllerProvider.notifier)
          .syncFromBackend();
      return true;
    } catch (e) {
      if (_boundDriverId != expectedDriverId) {
        return false;
      }
      final mapped = ErrorMapper.map(e);
      state = RideActionState(
        activeRideId: rideId,
        isSubmitting: false,
        errorMessage: mapped.message,
      );
      return false;
    } finally {
      _inFlight = null;
      if (!completer.isCompleted) {
        completer.complete();
      }
    }
  }
}
