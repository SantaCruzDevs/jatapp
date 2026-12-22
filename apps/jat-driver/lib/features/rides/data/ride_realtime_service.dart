import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'supabase_ride_repository.dart';

typedef RealtimeLogFn = void Function(String message);

void defaultRealtimeLog(String message) {
  debugPrint('[JAT-RT] $message');
}

final realtimeLoggerProvider = Provider<RealtimeLogFn>((ref) {
  return defaultRealtimeLog;
});

final rideRealtimeServiceProvider = Provider<RideRealtimeService>((ref) {
  final service = SupabaseRideRealtimeService(
    ref.watch(supabaseClientProvider),
    logFn: ref.watch(realtimeLoggerProvider),
  );
  ref.onDispose(() {
    unawaited(service.dispose());
  });
  return service;
});

enum RideRealtimeConnectionStatus {
  disconnected,
  connecting,
  subscribed,
  reconnecting,
  error,
}

class RideRealtimeChangeEvent {
  const RideRealtimeChangeEvent({
    required this.eventType,
    this.rideId,
    this.driverId,
    this.status,
  });

  final String eventType;
  final String? rideId;
  final String? driverId;
  final String? status;
}

abstract interface class RideRealtimeService {
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream;
  Stream<RideRealtimeChangeEvent> get changeEvents;
  Future<void> connect({required String driverId, String? accessToken});
  Future<void> updateAuth(String accessToken);
  Future<void> disconnect();
}

class SupabaseRideRealtimeService implements RideRealtimeService {
  SupabaseRideRealtimeService(
    this._client, {
    RealtimeLogFn logFn = defaultRealtimeLog,
  }) : _log = logFn;

  final SupabaseClient _client;
  final RealtimeLogFn _log;

  final StreamController<RideRealtimeConnectionStatus> _statusController =
      StreamController<RideRealtimeConnectionStatus>.broadcast();
  final StreamController<RideRealtimeChangeEvent> _changesController =
      StreamController<RideRealtimeChangeEvent>.broadcast();

  RealtimeChannel? _channel;
  String? _activeDriverId;
  bool _disposed = false;
  int _connectionEpoch = 0;

  @override
  Stream<RideRealtimeConnectionStatus> get connectionStatusStream =>
      _statusController.stream;

  @override
  Stream<RideRealtimeChangeEvent> get changeEvents => _changesController.stream;

  @override
  Future<void> connect({
    required String driverId,
    String? accessToken,
  }) async {
    if (_disposed) return;
    if (_activeDriverId == driverId && _channel != null) {
      if (accessToken != null && accessToken.isNotEmpty) {
        await updateAuth(accessToken);
      }
      return;
    }

    await disconnect();
    if (_disposed) return;

    final epoch = ++_connectionEpoch;
    _activeDriverId = driverId;
    _emitStatus(RideRealtimeConnectionStatus.connecting);

    if (accessToken != null && accessToken.isNotEmpty) {
      await _client.realtime.setAuth(accessToken);
    }

    final channelName = 'driver-rides:$driverId';
    _log('Suscribiendo canal Realtime $channelName sobre public.rides...');

    final channel = _client.channel(channelName).onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'rides',
          filter: PostgresChangeFilter(
            type: PostgresChangeFilterType.eq,
            column: 'driver_id',
            value: driverId,
          ),
          callback: (payload) {
            if (_disposed || epoch != _connectionEpoch) return;
            final newMap = payload.newRecord;
            final oldMap = payload.oldRecord;
            final rideId = (newMap['id'] ?? oldMap['id']) as String?;
            final rowDriverId = newMap['driver_id'] as String?;
            final status = newMap['status'] as String?;
            _log(
              'Evento Realtime ${payload.eventType.name}: ride_id=${rideId ?? "-"}, status=${status ?? "-"}',
            );
            if (!_changesController.isClosed) {
              _changesController.add(
                RideRealtimeChangeEvent(
                  eventType: payload.eventType.name.toUpperCase(),
                  rideId: rideId,
                  driverId: rowDriverId,
                  status: status,
                ),
              );
            }
          },
        );

    _channel = channel;
    channel.subscribe((status, error) {
      if (_disposed || epoch != _connectionEpoch) return;
      switch (status) {
        case RealtimeSubscribeStatus.subscribed:
          _log('Canal Realtime SUBSCRIBED ($channelName).');
          _emitStatus(RideRealtimeConnectionStatus.subscribed);
        case RealtimeSubscribeStatus.closed:
          _log('Canal Realtime CLOSED ($channelName).');
          _emitStatus(RideRealtimeConnectionStatus.disconnected);
        case RealtimeSubscribeStatus.channelError:
          _log('Error en canal Realtime ($channelName): ${error ?? "unknown"}.');
          _emitStatus(RideRealtimeConnectionStatus.error);
        case RealtimeSubscribeStatus.timedOut:
          _log('Timeout en canal Realtime ($channelName).');
          _emitStatus(RideRealtimeConnectionStatus.reconnecting);
      }
    });
  }

  @override
  Future<void> updateAuth(String accessToken) async {
    if (_disposed || accessToken.isEmpty) return;
    await _client.realtime.setAuth(accessToken);
    _log('Token Realtime actualizado mediante setAuth sin recrear canal.');
  }

  @override
  Future<void> disconnect() async {
    _connectionEpoch++;
    final existing = _channel;
    final prevDriverId = _activeDriverId;
    _channel = null;
    _activeDriverId = null;

    if (existing != null) {
      try {
        await _client.removeChannel(existing);
      } catch (e) {
        _log('Error al remover canal Realtime ($prevDriverId): $e');
      }
      _log('Canal Realtime removido para driverId=${prevDriverId ?? "-"}.');
    }
    _emitStatus(RideRealtimeConnectionStatus.disconnected);
  }

  void _emitStatus(RideRealtimeConnectionStatus status) {
    if (!_disposed && !_statusController.isClosed) {
      _statusController.add(status);
    }
  }

  Future<void> dispose() async {
    if (_disposed) return;
    await disconnect();
    _disposed = true;
    await _statusController.close();
    await _changesController.close();
  }
}
