import 'dart:convert';

import '../../../core/storage/secure_session_storage.dart';

/// Contrato de notificaciones push FCM (`D-056` / `FASE 03 BLOQUE 2-3`).
/// FCM es exclusivamente informativa (`at-least-once`): la fuente de verdad
/// sigue siendo `public.rides` en Supabase.
enum DriverPushEventType {
  rideAssigned,
  rideReassignedAway,
  rideCancelled,
  surchargeResolved,
}

class DriverPushSignal {
  const DriverPushSignal({
    required this.eventKey,
    required this.eventType,
    required this.rideId,
  });

  final String eventKey;
  final DriverPushEventType eventType;
  final String rideId;

  String get defaultTitle {
    switch (eventType) {
      case DriverPushEventType.rideAssigned:
        return 'Nueva carrera asignada';
      case DriverPushEventType.rideReassignedAway:
        return 'Carrera reasignada';
      case DriverPushEventType.rideCancelled:
        return 'Carrera cancelada';
      case DriverPushEventType.surchargeResolved:
        return 'Recargo actualizado';
    }
  }

  String get defaultBody {
    switch (eventType) {
      case DriverPushEventType.rideAssigned:
        return 'La Central te asignó una nueva carrera. Abre la app para ver los detalles.';
      case DriverPushEventType.rideReassignedAway:
        return 'Una carrera asignada fue reasignada por la Central.';
      case DriverPushEventType.rideCancelled:
        return 'Una carrera asignada fue cancelada.';
      case DriverPushEventType.surchargeResolved:
        return 'La Central resolvió una solicitud de recargo.';
    }
  }

  /// Parsea el mapa `data` enviado por `fcm-dispatcher.ts` (`SNAKE_CASE`).
  /// Retorna `null` si falta `event_key`, `event_type` o `ride_id`, o si el
  /// tipo de evento no pertenece al contrato.
  static DriverPushSignal? tryFromMap(Map<String, dynamic> data) {
    final eventKey = _readNonEmptyString(data['event_key']);
    final rawType = _readNonEmptyString(data['event_type']);
    final rideId = _readNonEmptyString(data['ride_id']);
    if (eventKey == null || rawType == null || rideId == null) {
      return null;
    }

    final eventType = _parseEventType(rawType);
    if (eventType == null) {
      return null;
    }

    return DriverPushSignal(
      eventKey: eventKey,
      eventType: eventType,
      rideId: rideId,
    );
  }

  static String? _readNonEmptyString(dynamic value) {
    if (value is! String) return null;
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static DriverPushEventType? _parseEventType(String raw) {
    switch (raw.toUpperCase()) {
      case 'RIDE_ASSIGNED':
        return DriverPushEventType.rideAssigned;
      case 'RIDE_REASSIGNED_AWAY':
        return DriverPushEventType.rideReassignedAway;
      case 'RIDE_CANCELLED':
        return DriverPushEventType.rideCancelled;
      case 'SURCHARGE_RESOLVED':
        return DriverPushEventType.surchargeResolved;
      default:
        return null;
    }
  }
}

abstract interface class DeviceTokenRegistrar {
  Future<void> registerAndroidToken({
    required String accessToken,
    required String fcmToken,
    String? deviceId,
  });

  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
  });
}

/// Deduplicador persistente de `event_key` para tolerar entrega `at-least-once`
/// de FCM sin duplicar alertas locales al motoquero.
/// Se utiliza únicamente para alertas visuales; la intención de navegación
/// del usuario al tocar una notificación no se bloquea por esta caché.
class PersistentEventDeduplicator {
  PersistentEventDeduplicator(this._store, {this.maxEntries = 100});

  static const String _storageKey = 'jat_driver.fcm.seen_events.v1';
  final SecureKeyValueStore _store;
  final int maxEntries;

  Future<bool> markIfNew(String eventKey) async {
    final trimmed = eventKey.trim();
    if (trimmed.isEmpty) return false;

    final raw = await _store.read(_storageKey);
    final list = <String>[];
    if (raw != null && raw.isNotEmpty) {
      try {
        final decoded = jsonDecode(raw) as List<dynamic>;
        list.addAll(decoded.whereType<String>());
      } catch (_) {}
    }

    if (list.contains(trimmed)) {
      return false;
    }

    list.add(trimmed);
    if (list.length > maxEntries) {
      list.removeRange(0, list.length - maxEntries);
    }
    await _store.write(_storageKey, jsonEncode(list));
    return true;
  }
}
