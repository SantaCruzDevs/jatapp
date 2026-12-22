import 'package:supabase_flutter/supabase_flutter.dart';

import 'secure_session_storage.dart';

/// Implementación de `LocalStorage` de `supabase_flutter` respaldada por
/// `SecureKeyValueStore` (`FlutterSecureStorage`), evitando guardar tokens en
/// `SharedPreferences` en texto plano.
class SecureSupabaseLocalStorage extends LocalStorage {
  SecureSupabaseLocalStorage(this._store);

  final SecureKeyValueStore _store;

  @override
  Future<void> initialize() async {}

  @override
  Future<bool> hasAccessToken() async {
    final value = await _store.read(SecureSessionStorage.supabasePersistKey);
    return value != null && value.isNotEmpty;
  }

  @override
  Future<String?> accessToken() async {
    return _store.read(SecureSessionStorage.supabasePersistKey);
  }

  @override
  Future<void> persistSession(String persistSessionString) async {
    await _store.write(
      SecureSessionStorage.supabasePersistKey,
      persistSessionString,
    );
  }

  @override
  Future<void> removePersistedSession() async {
    await _store.delete(SecureSessionStorage.supabasePersistKey);
  }
}
