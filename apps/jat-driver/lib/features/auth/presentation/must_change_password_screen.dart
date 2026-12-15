import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../application/auth_controller.dart';

/// Bloqueo de seguridad (`D-055`): cuando `profiles.must_change_password` es
/// `true`, el motoquero completa el cambio obligatorio vía
/// `POST /api/auth/force-password-change` con `Bearer access_token` antes de
/// acceder al módulo operativo.
class MustChangePasswordScreen extends ConsumerStatefulWidget {
  const MustChangePasswordScreen({super.key});

  @override
  ConsumerState<MustChangePasswordScreen> createState() =>
      _MustChangePasswordScreenState();
}

class _MustChangePasswordScreenState
    extends ConsumerState<MustChangePasswordScreen> {
  final _formKey = GlobalKey<FormState>();
  final _currentController = TextEditingController();
  final _newController = TextEditingController();
  final _confirmController = TextEditingController();
  bool _isSubmitting = false;
  bool _obscureCurrent = true;
  bool _obscureNew = true;
  String? _errorMessage;

  @override
  void dispose() {
    _currentController.dispose();
    _newController.dispose();
    _confirmController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    final err = await ref
        .read(authControllerProvider.notifier)
        .completeForcedPasswordChange(
          currentPassword: _currentController.text,
          newPassword: _newController.text,
        );

    if (mounted) {
      setState(() {
        _isSubmitting = false;
        _errorMessage = err;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(authControllerProvider).session?.profile;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Cambio de contraseña requerido'),
        actions: [
          IconButton(
            tooltip: 'Cerrar sesión',
            icon: const Icon(Icons.logout),
            onPressed: _isSubmitting
                ? null
                : () => ref.read(authControllerProvider.notifier).signOut(),
          ),
        ],
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Icon(
                  Icons.password_rounded,
                  size: 56,
                  color: Theme.of(context).colorScheme.primary,
                ),
                const SizedBox(height: 12),
                Text(
                  'Hola, ${profile?.fullName ?? 'Motoquero'}',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: 8),
                const Text(
                  'Por seguridad, actualiza tu contraseña temporal antes de '
                  'habilitar tu cuenta.',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),
                if (_errorMessage != null) ...[
                  MaterialBanner(
                    content: Text(_errorMessage!),
                    leading: const Icon(Icons.error_outline),
                    actions: const [SizedBox.shrink()],
                  ),
                  const SizedBox(height: 16),
                ],
                TextFormField(
                  controller: _currentController,
                  enabled: !_isSubmitting,
                  obscureText: _obscureCurrent,
                  decoration: InputDecoration(
                    labelText: 'Contraseña temporal actual',
                    prefixIcon: const Icon(Icons.lock_outline),
                    suffixIcon: IconButton(
                      icon: Icon(_obscureCurrent
                          ? Icons.visibility_outlined
                          : Icons.visibility_off_outlined),
                      onPressed: () =>
                          setState(() => _obscureCurrent = !_obscureCurrent),
                    ),
                  ),
                  validator: (v) => (v ?? '').isEmpty
                      ? 'Ingrese su contraseña actual.'
                      : null,
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _newController,
                  enabled: !_isSubmitting,
                  obscureText: _obscureNew,
                  decoration: InputDecoration(
                    labelText: 'Nueva contraseña',
                    prefixIcon: const Icon(Icons.lock_reset),
                    suffixIcon: IconButton(
                      icon: Icon(_obscureNew
                          ? Icons.visibility_outlined
                          : Icons.visibility_off_outlined),
                      onPressed: () =>
                          setState(() => _obscureNew = !_obscureNew),
                    ),
                  ),
                  validator: (v) {
                    final val = v ?? '';
                    if (val.length < 8) {
                      return 'Mínimo 8 caracteres.';
                    }
                    if (val == _currentController.text) {
                      return 'Debe ser diferente a la contraseña actual.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _confirmController,
                  enabled: !_isSubmitting,
                  obscureText: _obscureNew,
                  decoration: const InputDecoration(
                    labelText: 'Confirmar nueva contraseña',
                    prefixIcon: Icon(Icons.check_circle_outline),
                  ),
                  validator: (v) => v != _newController.text
                      ? 'Las contraseñas no coinciden.'
                      : null,
                ),
                const SizedBox(height: 24),
                FilledButton(
                  onPressed: _isSubmitting ? null : _submit,
                  child: _isSubmitting
                      ? const SizedBox(
                          height: 20,
                          width: 20,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Text('Actualizar contraseña'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
