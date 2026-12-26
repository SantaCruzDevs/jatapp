import 'dart:convert';

import '../../../core/storage/secure_session_storage.dart';

/// Almacenamiento efímero y seguro para preservar un token de invitación
/// corporativa únicamente durante el salto a Google OAuth PKCE o login inicial.
/// Nunca se imprime en logs y expira automáticamente a los 15 minutos.
class PendingInvitationStore {
  PendingInvitationStore(this._store);

  static const String _storageKey = 'jat_driver.pending_invitation.v1';
  static const Duration _ttl = Duration(minutes: 15);
  static final RegExp _tokenPattern = RegExp(r'^[A-Za-z0-9._-]{16,256}$');

  final SecureKeyValueStore _store;
  String? _memoryToken;
  DateTime? _expiresAtUtc;

  /// Extrae un token válido únicamente desde `/auth/accept-invitation#token=...`
  /// o `bo.motojat.jatdriver://accept-invitation#token=...`.
  static String? extractTokenFromUri(Uri uri) {
    final isHttpsAppLink = (uri.scheme == 'https' || uri.scheme == 'http') &&
        uri.path.replaceFirst(RegExp(r'/+$'), '') == '/auth/accept-invitation';
    final isCustomScheme = uri.scheme == 'bo.motojat.jatdriver' &&
        uri.host == 'accept-invitation';
    if (!isHttpsAppLink && !isCustomScheme) return null;

    if (uri.fragment.isEmpty) return null;
    final params = Uri.splitQueryString(uri.fragment);
    final candidate = params['token']?.trim() ?? '';
    if (!_tokenPattern.hasMatch(candidate)) return null;
    return candidate;
  }

  Future<void> saveToken(String rawToken) async {
    final clean = rawToken.trim();
    if (!_tokenPattern.hasMatch(clean)) return;
    final expiry = DateTime.now().toUtc().add(_ttl);
    _memoryToken = clean;
    _expiresAtUtc = expiry;
    await _store.write(
      _storageKey,
      jsonEncode({
        'token': clean,
        'expiresAtMs': expiry.millisecondsSinceEpoch,
      }),
    );
  }

  Future<String?> loadValidToken() async {
    final now = DateTime.now().toUtc();
    if (_memoryToken != null && _expiresAtUtc != null) {
      if (now.isBefore(_expiresAtUtc!)) {
        return _memoryToken;
      }
      await clear();
      return null;
    }

    final raw = await _store.read(_storageKey);
    if (raw == null || raw.isEmpty) return null;

    try {
      final map = jsonDecode(raw) as Map<String, dynamic>;
      final token = (map['token'] as String? ?? '').trim();
      final expiresAtMs = map['expiresAtMs'];
      if (!_tokenPattern.hasMatch(token) || expiresAtMs is! int) {
        await clear();
        return null;
      }
      final expiry =
          DateTime.fromMillisecondsSinceEpoch(expiresAtMs, isUtc: true);
      if (!now.isBefore(expiry)) {
        await clear();
        return null;
      }
      _memoryToken = token;
      _expiresAtUtc = expiry;
      return token;
    } catch (_) {
      await clear();
      return null;
    }
  }

  Future<void> clear() async {
    _memoryToken = null;
    _expiresAtUtc = null;
    try {
      await _store.delete(_storageKey);
    } catch (_) {
      // Ignorar si el almacenamiento nativo no está inicializado (p. ej. unit tests).
    }
  }
}
