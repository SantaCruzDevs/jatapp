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

  bool get isStaging => environment == AppEnvironment.staging;
  bool get isProduction => environment == AppEnvironment.production;
  bool get isLocal => environment == AppEnvironment.local;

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

    return EnvConfig(
      environment: environment,
      supabaseUrl: supabaseUrl,
      supabaseAnonKey: supabaseAnonKey,
      bffBaseUrl: bffBaseUrl,
    );
  }
}
