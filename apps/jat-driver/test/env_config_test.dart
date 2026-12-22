import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/core/config/env_config.dart';

void main() {
  group('EnvConfig', () {
    test('loads valid staging configuration', () {
      final cfg = EnvConfig.fromDartDefines(
        rawEnv: 'staging',
        rawSupabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
        rawSupabaseAnonKey: 'anon-key-staging',
        rawBffBaseUrl: 'https://staging.example.com',
      );
      expect(cfg.environment, AppEnvironment.staging);
      expect(cfg.isStaging, isTrue);
      expect(cfg.isProduction, isFalse);
    });

    test('fails closed when SUPABASE_URL or SUPABASE_ANON_KEY is missing', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: '',
          rawSupabaseAnonKey: 'anon',
        ),
        throwsFormatException,
      );
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          rawSupabaseAnonKey: '',
        ),
        throwsFormatException,
      );
    });

    test('blocks production Supabase ref in staging or local', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: 'https://kttrzfwgccsukwkgogox.supabase.co',
          rawSupabaseAnonKey: 'anon',
        ),
        throwsFormatException,
      );
    });

    test('blocks staging Supabase ref in production', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'production',
          rawSupabaseUrl: 'https://sfasatzcowqwrtgsbagh.supabase.co',
          rawSupabaseAnonKey: 'anon',
        ),
        throwsFormatException,
      );
    });

    test('requires HTTPS outside local environment', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: 'http://127.0.0.1:54321',
          rawSupabaseAnonKey: 'anon',
        ),
        throwsFormatException,
      );
      final localCfg = EnvConfig.fromDartDefines(
        rawEnv: 'local',
        rawSupabaseUrl: 'http://127.0.0.1:54321',
        rawSupabaseAnonKey: 'anon',
      );
      expect(localCfg.isLocal, isTrue);
    });
  });
}
