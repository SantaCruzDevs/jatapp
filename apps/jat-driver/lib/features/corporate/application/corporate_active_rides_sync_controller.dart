import 'dart:async';
import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/application/auth_controller.dart';
import '../data/corporate_bff_service.dart';
import '../domain/corporate_ride_models.dart';

class CorporateActiveSyncState {
  const CorporateActiveSyncState({
    this.rides = const [],
    this.lastSyncAt,
    this.isSyncing = false,
    this.isPollingActive = false,
    this.consecutiveErrors = 0,
    this.lastError,
  });

  final List<CorporateActiveSyncRide> rides;
  final DateTime? lastSyncAt;
  final bool isSyncing;
  final bool isPollingActive;
  final int consecutiveErrors;
  final String? lastError;

  CorporateActiveSyncRide? findById(String rideId) {
    for (final r in rides) {
      if (r.id == rideId) return r;
    }
    return null;
  }

  CorporateActiveSyncState copyWith({
    List<CorporateActiveSyncRide>? rides,
    DateTime? lastSyncAt,
    bool? isSyncing,
    bool? isPollingActive,
    int? consecutiveErrors,
    String? lastError,
    bool clearError = false,
  }) {
    return CorporateActiveSyncState(
      rides: rides ?? this.rides,
      lastSyncAt: lastSyncAt ?? this.lastSyncAt,
      isSyncing: isSyncing ?? this.isSyncing,
      isPollingActive: isPollingActive ?? this.isPollingActive,
      consecutiveErrors: consecutiveErrors ?? this.consecutiveErrors,
      lastError: clearError ? null : (lastError ?? this.lastError),
    );
  }
}

final corporateActiveRidesSyncProvider =
    NotifierProvider<CorporateActiveRidesSyncController, CorporateActiveSyncState>(
  CorporateActiveRidesSyncController.new,
);

/// Controlador de sincronización en primer plano para carreras activas
/// corporativas (`GET /api/company/rides/active-sync` con `If-None-Match` / 304).
class CorporateActiveRidesSyncController
    extends Notifier<CorporateActiveSyncState> with WidgetsBindingObserver {
  static const Duration baseInterval = Duration(seconds: 12);
  static const List<int> _backoffSeconds = [24, 48, 60];

  final Random _random = Random();
  Timer? _timer;
  String? _lastEtag;
  bool _inFlight = false;
  bool _isForeground = true;
  bool _observerAttached = false;
  bool _disposed = false;

  @override
  CorporateActiveSyncState build() {
    _disposed = false;
    final session = ref.watch(authControllerProvider).corporateSession;
    if (!_observerAttached) {
      WidgetsBinding.instance.addObserver(this);
      _observerAttached = true;
    }

    ref.onDispose(() {
      _disposed = true;
      _cancelTimer();
      if (_observerAttached) {
        WidgetsBinding.instance.removeObserver(this);
        _observerAttached = false;
      }
    });

    if (session == null) {
      _cancelTimer();
      _lastEtag = null;
      return const CorporateActiveSyncState();
    }

    return const CorporateActiveSyncState();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (_disposed) return;
    if (state == AppLifecycleState.resumed) {
      _isForeground = true;
      if (this.state.isPollingActive || this.state.rides.isNotEmpty) {
        unawaited(pollNow(forceSchedule: true));
      }
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.detached ||
        state == AppLifecycleState.hidden) {
      _isForeground = false;
      _cancelTimer();
    }
  }

  /// Inicia o reactiva el polling (ej. al entrar al shell o crear una carrera).
  Future<void> activateAndPoll() async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null || _disposed) return;
    state = state.copyWith(isPollingActive: true);
    await pollNow(forceSchedule: true);
  }

  void stopPolling() {
    _cancelTimer();
    if (!_disposed) {
      state = state.copyWith(isPollingActive: false);
    }
  }

  void _cancelTimer() {
    _timer?.cancel();
    _timer = null;
  }

  Duration _computeNextDelay(int consecutiveErrors) {
    if (consecutiveErrors <= 0) {
      final jitterMs = _random.nextInt(2001); // 0..2000ms
      return baseInterval + Duration(milliseconds: jitterMs);
    }
    final idx = (consecutiveErrors - 1).clamp(0, _backoffSeconds.length - 1);
    final jitterMs = _random.nextInt(1501);
    return Duration(seconds: _backoffSeconds[idx], milliseconds: jitterMs);
  }

  void _scheduleNext(int consecutiveErrors) {
    _cancelTimer();
    if (_disposed || !_isForeground || !state.isPollingActive) return;
    final delay = _computeNextDelay(consecutiveErrors);
    _timer = Timer(delay, () {
      unawaited(pollNow());
    });
  }

  Future<void> pollNow({bool forceSchedule = false}) async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null || _disposed) {
      _cancelTimer();
      return;
    }
    if (!_isForeground || _inFlight) {
      return;
    }

    _inFlight = true;
    state = state.copyWith(isSyncing: true, clearError: true);

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final res = await bff.fetchActiveSync(
        accessToken: session.tokens.accessToken,
        ifNoneMatch: _lastEtag,
      );

      if (_disposed) return;

      if (res.etag != null && res.etag!.isNotEmpty) {
        _lastEtag = res.etag;
      }

      final currentRides = res.notModified ? state.rides : res.rides;
      final hasActiveRides = currentRides.isNotEmpty;

      // Detener automáticamente el polling si no quedan carreras activas.
      final keepPolling = hasActiveRides;
      state = state.copyWith(
        rides: currentRides,
        lastSyncAt: DateTime.now().toUtc(),
        isSyncing: false,
        isPollingActive: keepPolling,
        consecutiveErrors: 0,
        clearError: true,
      );

      if (keepPolling && (forceSchedule || state.isPollingActive)) {
        _scheduleNext(0);
      } else {
        _cancelTimer();
      }
    } on CorporateBffException catch (e) {
      if (_disposed) return;
      if (e.isAuthInvalid || e.isForbidden) {
        _cancelTimer();
        state = state.copyWith(
          isSyncing: false,
          isPollingActive: false,
          lastError: e.message,
        );
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return;
      }

      final nextErrors = state.consecutiveErrors + 1;
      state = state.copyWith(
        isSyncing: false,
        consecutiveErrors: nextErrors,
        lastError: e.message,
      );
      _scheduleNext(nextErrors);
    } catch (_) {
      if (_disposed) return;
      final nextErrors = state.consecutiveErrors + 1;
      state = state.copyWith(
        isSyncing: false,
        consecutiveErrors: nextErrors,
        lastError: 'Error de conexión al sincronizar carreras.',
      );
      _scheduleNext(nextErrors);
    } finally {
      _inFlight = false;
    }
  }
}
