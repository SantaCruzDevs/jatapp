import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'core/config/env_config.dart';
import 'core/network/supabase_bootstrap.dart';
import 'core/storage/secure_session_storage.dart';
import 'features/auth/application/auth_controller.dart';
import 'features/auth/data/supabase_auth_gateway.dart';
import 'features/notifications/application/notification_controller.dart';
import 'features/notifications/data/firebase_push_gateway.dart';
import 'features/rides/data/supabase_ride_repository.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  final env = EnvConfig.fromDartDefines();
  final secureKeyStore = FlutterSecureKeyValueStore();
  final secureStorage = SecureSessionStorage(secureKeyStore);
  final supabaseClient = await SupabaseBootstrap.initialize(
    env: env,
    secureStore: secureKeyStore,
  );
  final pushGateway = FirebasePushGateway();

  final container = ProviderContainer(
    overrides: [
      envConfigProvider.overrideWithValue(env),
      secureKeyStoreProvider.overrideWithValue(secureKeyStore),
      secureStorageProvider.overrideWithValue(secureStorage),
      supabaseClientProvider.overrideWithValue(supabaseClient),
      pushGatewayProvider.overrideWithValue(pushGateway),
      authGatewayProvider.overrideWithValue(
        SupabaseAuthGateway(supabaseClient),
      ),
    ],
  );

  runApp(
    UncontrolledProviderScope(
      container: container,
      child: const JatDriverApp(),
    ),
  );
}
