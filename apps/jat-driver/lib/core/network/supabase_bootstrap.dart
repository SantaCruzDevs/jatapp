import 'package:supabase_flutter/supabase_flutter.dart';

import '../config/env_config.dart';
import '../storage/secure_session_storage.dart';
import '../storage/supabase_local_storage.dart';

class SupabaseBootstrap {
  const SupabaseBootstrap._();

  static Future<SupabaseClient> initialize({
    required EnvConfig env,
    required SecureKeyValueStore secureStore,
  }) async {
    await Supabase.initialize(
      url: env.supabaseUrl,
      publishableKey: env.supabaseAnonKey,
      authOptions: FlutterAuthClientOptions(
        authFlowType: AuthFlowType.pkce,
        localStorage: SecureSupabaseLocalStorage(secureStore),
        autoRefreshToken: true,
      ),
    );
    return Supabase.instance.client;
  }
}
