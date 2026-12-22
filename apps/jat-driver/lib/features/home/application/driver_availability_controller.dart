import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../../rides/application/driver_rides_controller.dart';
import '../data/driver_availability_repository.dart';

final driverAvailabilityControllerProvider = NotifierProvider<
    DriverAvailabilityController, DriverAvailabilityState>(
  DriverAvailabilityController.new,
);

class DriverAvailabilityState {
  const DriverAvailabilityState({
    required this.status,
    this.isUpdating = false,
    this.errorMessage,
    this.lastAttemptedStatus,
  });

  const DriverAvailabilityState.initial()
      : status = 'offline',
        isUpdating = false,
        errorMessage = null,
        lastAttemptedStatus = null;

  final String status;
  final bool isUpdating;
  final String? errorMessage;
  final String? lastAttemptedStatus;

  bool get isAvailable => status == 'available';
  bool get isOffline => status == 'offline';
  bool get isBusy => status == 'busy';
  bool get canToggle => isAvailable || isOffline;

  DriverAvailabilityState copyWith({
    String? status,
    bool? isUpdating,
    String? errorMessage,
    bool clearErrorMessage = false,
    String? lastAttemptedStatus,
    bool clearLastAttemptedStatus = false,
  }) {
    return DriverAvailabilityState(
      status: status ?? this.status,
      isUpdating: isUpdating ?? this.isUpdating,
      errorMessage:
          clearErrorMessage ? null : (errorMessage ?? this.errorMessage),
      lastAttemptedStatus: clearLastAttemptedStatus
          ? null
          : (lastAttemptedStatus ?? this.lastAttemptedStatus),
    );
  }
}

/// Controlador de disponibilidad del conductor (`FASE 03 BLOQUE 5 ETAPA 2`).
/// Fuente de verdad: `drivers.status` en Supabase vía
/// `public.set_driver_availability_atomic(p_status)` y resincronización
/// reactiva tras cambios en la cola de carreras.
class DriverAvailabilityController extends Notifier<DriverAvailabilityState> {
  Future<void>? _inFlightRequest;
  Future<void>? _inFlightSync;
  String? _boundDriverId;
  String? _boundProfileId;

  DriverAvailabilityRepository get _repo =>
      ref.read(driverAvailabilityRepositoryProvider);

  @override
  DriverAvailabilityState build() {
    final (authStatus, profileId, driverId, driverStatus) = ref.watch(
      authControllerProvider.select(
        (s) => (
          s.status,
          s.session?.profile.profileId,
          s.session?.profile.driverId,
          s.session?.profile.driverStatus,
        ),
      ),
    );

    ref.listen<DateTime?>(
      driverRidesControllerProvider.select((s) => s.lastSyncedAt),
      (prev, next) {
        if (next != null && next != prev) {
          unawaited(syncFromBackend());
        }
      },
    );

    if (authStatus != AuthStatus.authenticated ||
        profileId == null ||
        driverId == null ||
        driverStatus == null) {
      _boundDriverId = null;
      _boundProfileId = null;
      _inFlightRequest = null;
      _inFlightSync = null;
      return const DriverAvailabilityState.initial();
    }

    _boundDriverId = driverId;
    _boundProfileId = profileId;
    return DriverAvailabilityState(status: driverStatus);
  }

  /// Sincroniza `drivers.status` desde Supabase cuando cambia la cola de
  /// carreras (inicio, finalización, recuperación de segundo plano o resync).
  Future<void> syncFromBackend() async {
    final profileId = _boundProfileId;
    final expectedDriverId = _boundDriverId;
    if (profileId == null ||
        expectedDriverId == null ||
        _inFlightRequest != null ||
        _inFlightSync != null) {
      return;
    }

    final completer = Completer<void>();
    _inFlightSync = completer.future;

    try {
      final freshStatus = await _repo.fetchCurrentStatus(profileId: profileId);
      if (_boundDriverId != expectedDriverId ||
          _inFlightRequest != null ||
          freshStatus == null ||
          freshStatus == state.status) {
        return;
      }
      state = state.copyWith(
        status: freshStatus,
        clearErrorMessage: true,
      );
      ref
          .read(authControllerProvider.notifier)
          .updateDriverStatus(freshStatus);
    } catch (_) {
      // Silencioso en resync de fondo; no sobrescribe el estado actual.
    } finally {
      _inFlightSync = null;
      if (!completer.isCompleted) {
        completer.complete();
      }
    }
  }

  Future<void> toggleAvailability() {
    final nextStatus = state.isAvailable ? 'offline' : 'available';
    return setAvailability(nextStatus);
  }

  Future<void> retryLastChange() {
    final target = state.lastAttemptedStatus ??
        (state.isAvailable ? 'offline' : 'available');
    return setAvailability(target);
  }

  Future<void> setAvailability(String targetStatus) async {
    if (_inFlightRequest != null || state.isUpdating) {
      return;
    }
    if (targetStatus != 'available' && targetStatus != 'offline') {
      return;
    }
    if (!state.canToggle || state.status == targetStatus) {
      return;
    }

    final expectedDriverId = _boundDriverId;
    if (expectedDriverId == null) {
      return;
    }

    state = state.copyWith(
      isUpdating: true,
      clearErrorMessage: true,
      lastAttemptedStatus: targetStatus,
    );

    final completer = Completer<void>();
    _inFlightRequest = completer.future;

    try {
      final confirmedStatus = await _repo.setAvailability(status: targetStatus);
      // Descartar respuesta si la cuenta cambió o cerró sesión durante la llamada.
      if (_boundDriverId != expectedDriverId) {
        return;
      }
      state = state.copyWith(
        status: confirmedStatus,
        isUpdating: false,
        clearErrorMessage: true,
        clearLastAttemptedStatus: true,
      );
      ref
          .read(authControllerProvider.notifier)
          .updateDriverStatus(confirmedStatus);
    } catch (e) {
      if (_boundDriverId != expectedDriverId) {
        return;
      }
      final mapped = ErrorMapper.map(e);
      state = state.copyWith(
        isUpdating: false,
        errorMessage: mapped.message,
      );
    } finally {
      _inFlightRequest = null;
      if (!completer.isCompleted) {
        completer.complete();
      }
    }
  }
}
