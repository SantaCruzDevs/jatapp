import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../../notifications/application/notification_controller.dart';
import '../../notifications/domain/fcm_contract.dart';
import '../data/ride_realtime_service.dart';
import '../data/supabase_ride_repository.dart';

final ridesDebounceDurationProvider = Provider<Duration>((ref) {
  return const Duration(milliseconds: 300);
});

final ridesResumedThrottleProvider = Provider<Duration>((ref) {
  return const Duration(seconds: 2);
});

final ridesFallbackPollingIntervalProvider = Provider<Duration>((ref) {
  return const Duration(seconds: 45);
});

final ridesClockProvider = Provider<DateTime Function()>((ref) {
  return DateTime.now;
});

final driverRidesControllerProvider =
    NotifierProvider<DriverRidesController, DriverRidesState>(
  DriverRidesController.new,
);

class DriverRidesState {
  const DriverRidesState({
    this.activeDriverId,
    this.rides = const [],
    this.isInitialLoading = false,
    this.isSyncing = false,
    this.connectionStatus = RideRealtimeConnectionStatus.disconnected,
    this.lastSyncedAt,
    this.errorMessage,
  });

  const DriverRidesState.empty()
      : activeDriverId = null,
        rides = const [],
        isInitialLoading = false,
        isSyncing = false,
        connectionStatus = RideRealtimeConnectionStatus.disconnected,
        lastSyncedAt = null,
        errorMessage = null;

  final String? activeDriverId;
  final List<DriverRideSummary> rides;
  final bool isInitialLoading;
  final bool isSyncing;
  final RideRealtimeConnectionStatus connectionStatus;
  final DateTime? lastSyncedAt;
  final String? errorMessage;

  DriverRidesState copyWith({
    String? activeDriverId,
    bool clearActiveDriverId = false,
    List<DriverRideSummary>? rides,
    bool? isInitialLoading,
    bool? isSyncing,
    RideRealtimeConnectionStatus? connectionStatus,
    DateTime? lastSyncedAt,
    bool clearLastSyncedAt = false,
    String? errorMessage,
    bool clearErrorMessage = false,
  }) {
    return DriverRidesState(
      activeDriverId: clearActiveDriverId
          ? null
          : (activeDriverId ?? this.activeDriverId),
      rides: rides ?? this.rides,
      isInitialLoading: isInitialLoading ?? this.isInitialLoading,
      isSyncing: isSyncing ?? this.isSyncing,
      connectionStatus: connectionStatus ?? this.connectionStatus,
      lastSyncedAt:
          clearLastSyncedAt ? null : (lastSyncedAt ?? this.lastSyncedAt),
      errorMessage:
          clearErrorMessage ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

class DriverRidesController extends Notifier<DriverRidesState> {
  StreamSubscription<RideRealtimeConnectionStatus>? _statusSub;
  StreamSubscription<RideRealtimeChangeEvent>? _changesSub;
  Timer? _debounceTimer;
  Timer? _fallbackPollingTimer;

  String? _activeDriverId;
  String? _lastAccessToken;
  int _syncEpoch = 0;
  Future<void>? _inFlightSync;
  bool _pendingResync = false;
  bool _isInForeground = true;
  DateTime? _lastResumeSyncAt;
  bool _disposed = false;
  bool _isTriggeringSignOut = false;

  RideDetailRepository get _repo => ref.read(rideDetailRepositoryProvider);
  RideRealtimeService get _realtime => ref.read(rideRealtimeServiceProvider);
  RealtimeLogFn get _log => ref.read(realtimeLoggerProvider);
  Duration get _debounceDuration => ref.read(ridesDebounceDurationProvider);
  Duration get _resumeThrottle => ref.read(ridesResumedThrottleProvider);
  Duration get _pollingInterval =>
      ref.read(ridesFallbackPollingIntervalProvider);
  DateTime Function() get _now => ref.read(ridesClockProvider);

  @override
  DriverRidesState build() {
    _disposed = false;
    _statusSub?.cancel();
    _changesSub?.cancel();

    _statusSub = _realtime.connectionStatusStream.listen(_onConnectionStatus);
    _changesSub = _realtime.changeEvents.listen(_onRealtimeChange);

    ref.listen<AuthState>(authControllerProvider, (prev, next) {
      _handleAuthState(next);
    });

    ref.listen<DriverPushSignal?>(
      notificationControllerProvider.select((s) => s.lastSignal),
      (prev, next) {
        if (next != null && next != prev && _activeDriverId != null) {
          _log(
            'Señal FCM ${next.eventType.name} (ride_id=${next.rideId}) dispara resync.',
          );
          unawaited(syncNow(reason: 'fcm:${next.eventType.name}'));
        }
      },
    );

    ref.onDispose(() {
      _disposed = true;
      _debounceTimer?.cancel();
      _fallbackPollingTimer?.cancel();
      _statusSub?.cancel();
      _changesSub?.cancel();
    });

    final initialAuth = ref.read(authControllerProvider);
    if (initialAuth.status == AuthStatus.authenticated &&
        initialAuth.session != null) {
      Future.microtask(() {
        if (!_disposed) {
          _handleAuthState(ref.read(authControllerProvider));
        }
      });
    }

    return const DriverRidesState.empty();
  }

  void _handleAuthState(AuthState authState) {
    if (_disposed) return;
    final session = authState.session;
    if (authState.status != AuthStatus.authenticated || session == null) {
      if (_activeDriverId != null || state.rides.isNotEmpty) {
        _log('Sesión no autenticada: limpiando canal Realtime y cola local.');
      }
      _resetSession();
      return;
    }

    final driverId = session.profile.driverId;
    final accessToken = session.tokens.accessToken;

    if (_activeDriverId == driverId) {
      if (accessToken.isNotEmpty && accessToken != _lastAccessToken) {
        _lastAccessToken = accessToken;
        unawaited(_realtime.updateAuth(accessToken));
      }
      return;
    }

    // Nueva identidad o inicio de sesión limpio
    _resetSession();
    _isTriggeringSignOut = false;
    _activeDriverId = driverId;
    _lastAccessToken = accessToken;
    state = DriverRidesState(
      activeDriverId: driverId,
      isInitialLoading: true,
      connectionStatus: RideRealtimeConnectionStatus.connecting,
    );

    unawaited(syncNow(reason: 'initial'));
    unawaited(_realtime.connect(driverId: driverId, accessToken: accessToken));
  }

  void _resetSession() {
    _syncEpoch++;
    _activeDriverId = null;
    _lastAccessToken = null;
    _pendingResync = false;
    _lastResumeSyncAt = null;
    _debounceTimer?.cancel();
    _debounceTimer = null;
    _fallbackPollingTimer?.cancel();
    _fallbackPollingTimer = null;
    unawaited(_realtime.disconnect());
    state = const DriverRidesState.empty();
  }

  void _onConnectionStatus(RideRealtimeConnectionStatus status) {
    if (_disposed || _activeDriverId == null) return;
    state = state.copyWith(connectionStatus: status);

    if (status == RideRealtimeConnectionStatus.subscribed) {
      _stopFallbackPolling();
      unawaited(syncNow(reason: 'realtime_subscribed'));
    } else {
      _ensureFallbackPollingIfNeeded();
    }
  }

  void _onRealtimeChange(RideRealtimeChangeEvent event) {
    if (_disposed || _activeDriverId == null) return;
    _debounceTimer?.cancel();
    _debounceTimer = Timer(_debounceDuration, () {
      if (!_disposed && _activeDriverId != null) {
        unawaited(syncNow(reason: 'realtime:${event.eventType}'));
      }
    });
  }

  void onAppPaused() {
    _isInForeground = false;
    _stopFallbackPolling();
  }

  void onAppResumed() {
    _isInForeground = true;
    final driverId = _activeDriverId;
    if (_disposed || driverId == null) return;

    final now = _now();
    final lastResume = _lastResumeSyncAt;
    if (lastResume != null && now.difference(lastResume) < _resumeThrottle) {
      return;
    }
    _lastResumeSyncAt = now;

    if (state.connectionStatus != RideRealtimeConnectionStatus.subscribed) {
      unawaited(
        _realtime.connect(driverId: driverId, accessToken: _lastAccessToken),
      );
      _ensureFallbackPollingIfNeeded();
    }
    unawaited(syncNow(reason: 'app_resumed'));
  }

  void _ensureFallbackPollingIfNeeded() {
    if (_disposed || !_isInForeground || _activeDriverId == null) return;
    if (state.connectionStatus == RideRealtimeConnectionStatus.subscribed) {
      _stopFallbackPolling();
      return;
    }
    if (_fallbackPollingTimer != null) return;

    _log('Activando fallback polling cada ${_pollingInterval.inSeconds}s.');
    _fallbackPollingTimer = Timer.periodic(_pollingInterval, (_) {
      if (!_disposed &&
          _isInForeground &&
          _activeDriverId != null &&
          state.connectionStatus != RideRealtimeConnectionStatus.subscribed) {
        unawaited(syncNow(reason: 'fallback_polling'));
      }
    });
  }

  void _stopFallbackPolling() {
    if (_fallbackPollingTimer != null) {
      _fallbackPollingTimer!.cancel();
      _fallbackPollingTimer = null;
    }
  }

  Future<void> syncNow({String reason = 'manual'}) {
    final driverId = _activeDriverId;
    if (_disposed || driverId == null) return Future.value();

    if (_inFlightSync != null) {
      _pendingResync = true;
      return _inFlightSync!;
    }

    final future = _executeSync(driverId: driverId, reason: reason);
    _inFlightSync = future;
    return future;
  }

  Future<void> _executeSync({
    required String driverId,
    required String reason,
  }) async {
    final requestEpoch = _syncEpoch;
    state = state.copyWith(isSyncing: true, clearErrorMessage: true);

    try {
      final fetched = await _repo.fetchActiveRides(driverId: driverId);
      if (_disposed ||
          _activeDriverId != driverId ||
          _syncEpoch != requestEpoch) {
        return;
      }

      state = state.copyWith(
        rides: fetched,
        isInitialLoading: false,
        isSyncing: false,
        lastSyncedAt: _now(),
        clearErrorMessage: true,
      );
      _log('Resync ($reason) OK: ${fetched.length} carreras activas.');
    } catch (e) {
      if (_disposed ||
          _activeDriverId != driverId ||
          _syncEpoch != requestEpoch) {
        return;
      }
      final mapped = ErrorMapper.map(e);
      if (mapped is SessionRevokedException ||
          mapped is AccountInactiveException) {
        _log('Sesión invalidada durante resync ($reason): ${mapped.message}');
        if (!_isTriggeringSignOut) {
          _isTriggeringSignOut = true;
          _resetSession();
          unawaited(
            ref
                .read(authControllerProvider.notifier)
                .signOut(reason: mapped.message),
          );
        }
        return;
      }
      _log('Error en resync ($reason): $e');
      state = state.copyWith(
        isInitialLoading: false,
        isSyncing: false,
        errorMessage: 'No se pudo actualizar tus carreras. Reintenta.',
      );
    } finally {
      _inFlightSync = null;
      if (_pendingResync &&
          !_disposed &&
          _activeDriverId == driverId &&
          _syncEpoch == requestEpoch) {
        _pendingResync = false;
        unawaited(syncNow(reason: 'coalesced_followup'));
      } else {
        _pendingResync = false;
      }
    }
  }
}
