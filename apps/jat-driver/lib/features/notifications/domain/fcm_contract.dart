import 'dart:convert';
import 'dart:math';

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
    String? installationId,
    bool takeover = false,
  });

  Future<void> deactivateToken({
    required String accessToken,
    required String fcmToken,
    String? installationId,
  });
}

/// Identificador estable por instalación de la app en almacenamiento seguro.
/// Se conserva entre cierres de sesión y cambios de cuenta; solo rota al
/// reinstalar la app o borrar sus datos.
class InstallationIdentityStore {
  InstallationIdentityStore(this._store);

  static const String storageKey = 'jat_driver.install.installation_id.v1';
  final SecureKeyValueStore _store;

  Future<String> getOrCreate() async {
    try {
      final existing = (await _store.read(storageKey))?.trim();
      if (existing != null && existing.length >= 8) {
        return existing;
      }
    } catch (_) {}

    final generated = _generateUuidV4();
    try {
      await _store.write(storageKey, generated);
    } catch (_) {}
    return generated;
  }

  static String _generateUuidV4() {
    final rng = Random.secure();
    final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
        '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }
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
