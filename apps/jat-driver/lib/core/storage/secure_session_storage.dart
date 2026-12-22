import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Abstracción mínima sobre almacenamiento clave-valor cifrado para permitir
/// pruebas unitarias deterministas sin depender de Platform Channels.
abstract interface class SecureKeyValueStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class FlutterSecureKeyValueStore implements SecureKeyValueStore {
  FlutterSecureKeyValueStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

class PersistedAuthTokens {
  const PersistedAuthTokens({
    required this.accessToken,
    required this.refreshToken,
    required this.userId,
    this.expiresAtEpochSeconds,
  });

  final String accessToken;
  final String refreshToken;
  final String userId;
  final int? expiresAtEpochSeconds;

  Map<String, dynamic> toJson() => {
        'access_token': accessToken,
        'refresh_token': refreshToken,
        'user_id': userId,
        'expires_at': expiresAtEpochSeconds,
      };

  static PersistedAuthTokens? fromJsonString(String? raw) {
    if (raw == null || raw.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      final access = decoded['access_token'];
      final refresh = decoded['refresh_token'];
      final userId = decoded['user_id'];
      if (access is! String ||
          access.isEmpty ||
          refresh is! String ||
          refresh.isEmpty ||
          userId is! String ||
          userId.isEmpty) {
        return null;
      }
      final exp = decoded['expires_at'];
      return PersistedAuthTokens(
        accessToken: access,
        refreshToken: refresh,
        userId: userId,
        expiresAtEpochSeconds: exp is int ? exp : null,
      );
    } catch (_) {
      return null;
    }
  }
}

/// Persiste de forma segura `access_token` y `refresh_token` de Supabase Auth
/// (`D-055`) en Android Keystore / EncryptedSharedPreferences.
class SecureSessionStorage {
  SecureSessionStorage(this._store);

  static const String tokensKey = 'jat_driver.auth.tokens.v1';
  static const String supabasePersistKey = 'jat_driver.supabase.session.v1';

  final SecureKeyValueStore _store;

  Future<void> saveTokens(PersistedAuthTokens tokens) async {
    await _store.write(tokensKey, jsonEncode(tokens.toJson()));
  }

  Future<PersistedAuthTokens?> loadTokens() async {
    final raw = await _store.read(tokensKey);
    return PersistedAuthTokens.fromJsonString(raw);
  }

  Future<void> clearAll() async {
    await _store.delete(tokensKey);
    await _store.delete(supabasePersistKey);
  }
}
