import 'package:flutter_test/flutter_test.dart';
import 'package:jat_driver/core/config/env_config.dart';

void main() {
  const stagingSupabaseUrl = 'https://sfasatzcowqwrtgsbagh.supabase.co';
  const prodSupabaseUrl = 'https://kttrzfwgccsukwkgogox.supabase.co';
  const authorizedStagingBff = 'https://staging.motojat.santacruzdevs.com';
  const authorizedProdBff = 'https://motojat.santacruzdevs.com';

  group('EnvConfig', () {
    test('loads valid staging configuration with authorized HTTPS BFF', () {
      final cfg = EnvConfig.fromDartDefines(
        rawEnv: 'staging',
        rawSupabaseUrl: stagingSupabaseUrl,
        rawSupabaseAnonKey: 'anon-key-staging',
        rawBffBaseUrl: '$authorizedStagingBff/',
      );
      expect(cfg.environment, AppEnvironment.staging);
      expect(cfg.isStaging, isTrue);
      expect(cfg.isProduction, isFalse);
      expect(cfg.bffBaseUrl, authorizedStagingBff);
    });

    test('loads valid production configuration with authorized HTTPS BFF', () {
      final cfg = EnvConfig.fromDartDefines(
        rawEnv: 'production',
        rawSupabaseUrl: prodSupabaseUrl,
        rawSupabaseAnonKey: 'anon-key-prod',
        rawBffBaseUrl: authorizedProdBff,
      );
      expect(cfg.environment, AppEnvironment.production);
      expect(cfg.isProduction, isTrue);
      expect(cfg.bffBaseUrl, authorizedProdBff);
    });

    test('fails closed when SUPABASE_URL or SUPABASE_ANON_KEY is missing', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: '',
          rawSupabaseAnonKey: 'anon',
          rawBffBaseUrl: authorizedStagingBff,
        ),
        throwsFormatException,
      );
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: stagingSupabaseUrl,
          rawSupabaseAnonKey: '',
          rawBffBaseUrl: authorizedStagingBff,
        ),
        throwsFormatException,
      );
    });

    test('blocks production Supabase ref in staging or local', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: prodSupabaseUrl,
          rawSupabaseAnonKey: 'anon',
          rawBffBaseUrl: authorizedStagingBff,
        ),
        throwsFormatException,
      );
    });

    test('blocks staging Supabase ref in production', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'production',
          rawSupabaseUrl: stagingSupabaseUrl,
          rawSupabaseAnonKey: 'anon',
          rawBffBaseUrl: authorizedProdBff,
        ),
        throwsFormatException,
      );
    });

    test('requires HTTPS for Supabase outside local environment', () {
      expect(
        () => EnvConfig.fromDartDefines(
          rawEnv: 'staging',
          rawSupabaseUrl: 'http://127.0.0.1:54321',
          rawSupabaseAnonKey: 'anon',
          rawBffBaseUrl: authorizedStagingBff,
        ),
        throwsFormatException,
      );
    });

    test('rejects insecure, local, empty, malformed, or unauthorized BFF_BASE_URL in staging', () {
      const invalidStagingBffs = [
        'http://staging.motojat.santacruzdevs.com',
        'http://localhost:3105',
        'https://localhost:3105',
        'http://127.0.0.1:3105',
        'http://10.0.2.2:3105',
        'https://192.168.1.10:3105',
        'https://evil.example.com',
        'https://motojat.santacruzdevs.com',
        '',
        'not-a-valid-url',
      ];

      for (final bff in invalidStagingBffs) {
        expect(
          () => EnvConfig.fromDartDefines(
            rawEnv: 'staging',
            rawSupabaseUrl: stagingSupabaseUrl,
            rawSupabaseAnonKey: 'anon',
            rawBffBaseUrl: bff,
          ),
          throwsFormatException,
          reason: 'Should reject BFF_BASE_URL="$bff" in staging',
        );
      }
    });

    test('rejects insecure, local, staging, empty, malformed, or unauthorized BFF_BASE_URL in production', () {
      const invalidProdBffs = [
        'http://motojat.santacruzdevs.com',
        'https://localhost:3105',
        'http://10.0.2.2:3105',
        'https://10.0.0.5',
        authorizedStagingBff,
        'https://evil.example.com',
        '',
        '://bad-url',
      ];

      for (final bff in invalidProdBffs) {
        expect(
          () => EnvConfig.fromDartDefines(
            rawEnv: 'production',
            rawSupabaseUrl: prodSupabaseUrl,
            rawSupabaseAnonKey: 'anon',
            rawBffBaseUrl: bff,
          ),
          throwsFormatException,
          reason: 'Should reject BFF_BASE_URL="$bff" in production',
        );
      }
    });

    test('preserves local development compatibility with localhost and 10.0.2.2', () {
      final localLocalhost = EnvConfig.fromDartDefines(
        rawEnv: 'local',
        rawSupabaseUrl: 'http://127.0.0.1:54321',
        rawSupabaseAnonKey: 'anon',
        rawBffBaseUrl: 'http://localhost:3105',
      );
      expect(localLocalhost.isLocal, isTrue);
      expect(localLocalhost.bffBaseUrl, 'http://localhost:3105');

      final localEmulator = EnvConfig.fromDartDefines(
        rawEnv: 'local',
        rawSupabaseUrl: 'http://127.0.0.1:54321',
        rawSupabaseAnonKey: 'anon',
        rawBffBaseUrl: 'http://10.0.2.2:3105',
      );
      expect(localEmulator.isLocal, isTrue);
      expect(localEmulator.bffBaseUrl, 'http://10.0.2.2:3105');
    });
  });
}
