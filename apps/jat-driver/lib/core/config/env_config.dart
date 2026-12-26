enum AppEnvironment {
  local,
  staging,
  production,
}

class EnvConfig {
  const EnvConfig({
    required this.environment,
    required this.supabaseUrl,
    required this.supabaseAnonKey,
    required this.bffBaseUrl,
  });

  final AppEnvironment environment;
  final String supabaseUrl;
  final String supabaseAnonKey;
  final String bffBaseUrl;

  static const String _stagingRef = 'sfasatzcowqwrtgsbagh';
  static const String _prodRef = 'kttrzfwgccsukwkgogox';
  static const String _authorizedStagingBffHost =
      'staging.motojat.santacruzdevs.com';
  static const Set<String> _authorizedProductionBffHosts = {
    'motojat.santacruzdevs.com',
    'jatapp.vercel.app',
  };

  bool get isStaging => environment == AppEnvironment.staging;
  bool get isProduction => environment == AppEnvironment.production;
  bool get isLocal => environment == AppEnvironment.local;

  static bool _isLocalOrPrivateHost(String rawHost) {
    final host = rawHost.trim().toLowerCase();
    if (host.isEmpty) return true;
    if (host == 'localhost' ||
        host == '127.0.0.1' ||
        host == '10.0.2.2' ||
        host == '0.0.0.0' ||
        host == '::1' ||
        host == '[::1]' ||
        host.endsWith('.local') ||
        host.endsWith('.localhost') ||
        host.endsWith('.internal')) {
      return true;
    }

    final ipv4 = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
        .firstMatch(host);
    if (ipv4 != null) {
      final a = int.parse(ipv4.group(1)!);
      final b = int.parse(ipv4.group(2)!);
      if (a == 10 || a == 127 || a == 0) return true;
      if (a == 172 && b >= 16 && b <= 31) return true;
      if (a == 192 && b == 168) return true;
      if (a == 169 && b == 254) return true;
    }
    return false;
  }

  static String _validateRemoteBffBaseUrl({
    required AppEnvironment environment,
    required String rawBffBaseUrl,
  }) {
    final normalized = rawBffBaseUrl.trim().replaceFirst(RegExp(r'/+$'), '');
    if (normalized.isEmpty) {
      throw const FormatException(
        'Falta variable --dart-define: BFF_BASE_URL es obligatoria en Staging y Producción.',
      );
    }

    final bffUri = Uri.tryParse(normalized);
    if (bffUri == null || !bffUri.hasScheme || bffUri.host.isEmpty) {
      throw const FormatException('BFF_BASE_URL tiene un formato inválido.');
    }

    if (bffUri.scheme.toLowerCase() != 'https') {
      throw const FormatException(
        'BFF_BASE_URL debe utilizar HTTPS en Staging y Producción.',
      );
    }

    if (bffUri.userInfo.isNotEmpty ||
        bffUri.hasQuery ||
        bffUri.hasFragment) {
      throw const FormatException(
        'BFF_BASE_URL no debe incluir credenciales, query ni fragmentos.',
      );
    }

    final host = bffUri.host.toLowerCase();
    if (_isLocalOrPrivateHost(host)) {
      throw const FormatException(
        'Bloqueado: BFF_BASE_URL no puede apuntar a localhost o redes privadas en Staging/Producción.',
      );
    }

    if (environment == AppEnvironment.staging &&
        host != _authorizedStagingBffHost) {
      throw const FormatException(
        'Bloqueado: BFF_BASE_URL en Staging debe apuntar exclusivamente a staging.motojat.santacruzdevs.com.',
      );
    }

    if (environment == AppEnvironment.production &&
        !_authorizedProductionBffHosts.contains(host)) {
      throw const FormatException(
        'Bloqueado: BFF_BASE_URL en Producción debe apuntar a un dominio autorizado de Producción.',
      );
    }

    return normalized;
  }

  /// Carga y valida la configuración exclusivamente desde `--dart-define`.
  /// Nunca incluye `SUPABASE_SERVICE_ROLE_KEY` ni secretos de Firebase en el cliente.
  factory EnvConfig.fromDartDefines({
    String? rawEnv,
    String? rawSupabaseUrl,
    String? rawSupabaseAnonKey,
    String? rawBffBaseUrl,
  }) {
    final envStr = (rawEnv ??
            const String.fromEnvironment('JAT_ENV', defaultValue: 'staging'))
        .trim()
        .toLowerCase();

    final environment = switch (envStr) {
      'production' || 'prod' => AppEnvironment.production,
      'local' => AppEnvironment.local,
      _ => AppEnvironment.staging,
    };

    final supabaseUrl = (rawSupabaseUrl ??
            const String.fromEnvironment('SUPABASE_URL', defaultValue: ''))
        .trim();
    final supabaseAnonKey = (rawSupabaseAnonKey ??
            const String.fromEnvironment('SUPABASE_ANON_KEY', defaultValue: ''))
        .trim();
    final bffBaseUrl = (rawBffBaseUrl ??
            const String.fromEnvironment('BFF_BASE_URL', defaultValue: ''))
        .trim();

    if (supabaseUrl.isEmpty || supabaseAnonKey.isEmpty) {
      throw const FormatException(
        'Faltan variables --dart-define: SUPABASE_URL y SUPABASE_ANON_KEY son obligatorias.',
      );
    }

    final uri = Uri.tryParse(supabaseUrl);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      throw const FormatException('SUPABASE_URL tiene un formato inválido.');
    }

    if (environment != AppEnvironment.local && uri.scheme != 'https') {
      throw const FormatException(
        'SUPABASE_URL debe utilizar HTTPS en Staging y Producción.',
      );
    }

    // Aislamiento estricto: impedir apuntar a Producción desde ambiente staging/local.
    if (environment != AppEnvironment.production &&
        uri.host.contains(_prodRef)) {
      throw const FormatException(
        'Bloqueado: no se permite apuntar a Producción desde un build staging/local.',
      );
    }

    // Impedir apuntar a Staging desde build marcado como production.
    if (environment == AppEnvironment.production &&
        uri.host.contains(_stagingRef)) {
      throw const FormatException(
        'Bloqueado: un build de Producción no puede apuntar a Supabase Staging.',
      );
    }

    final validatedBffBaseUrl = environment == AppEnvironment.local
        ? bffBaseUrl.replaceFirst(RegExp(r'/+$'), '')
        : _validateRemoteBffBaseUrl(
            environment: environment,
            rawBffBaseUrl: bffBaseUrl,
          );

    return EnvConfig(
      environment: environment,
      supabaseUrl: supabaseUrl,
      supabaseAnonKey: supabaseAnonKey,
      bffBaseUrl: validatedBffBaseUrl,
    );
  }
}
