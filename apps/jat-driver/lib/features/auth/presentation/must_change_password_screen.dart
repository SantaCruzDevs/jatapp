import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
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
      backgroundColor: AppColors.background,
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
          padding: const EdgeInsets.all(20),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: Form(
                    key: _formKey,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Center(
                          child: Container(
                            width: 64,
                            height: 64,
                            decoration: BoxDecoration(
                              color: AppColors.warning.withValues(alpha: 0.14),
                              borderRadius: BorderRadius.circular(16),
                              border: Border.all(
                                color: AppColors.warning.withValues(alpha: 0.45),
                              ),
                            ),
                            child: const Icon(
                              Icons.password_rounded,
                              size: 32,
                              color: AppColors.warningText,
                            ),
                          ),
                        ),
                        const SizedBox(height: 14),
                        Text(
                          'Hola, ${profile?.fullName ?? 'Motoquero'}',
                          textAlign: TextAlign.center,
                          style: AppTextStyles.headline,
                        ),
                        const SizedBox(height: 8),
                        const Text(
                          'Por seguridad, actualiza tu contraseña temporal antes de '
                          'habilitar tu cuenta.',
                          textAlign: TextAlign.center,
                          style: AppTextStyles.bodyMuted,
                        ),
                        const SizedBox(height: 20),
                        if (_errorMessage != null) ...[
                          OperationalBanner(
                            message: _errorMessage!,
                            tone: StatusTone.destructive,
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
                              icon: Icon(
                                _obscureCurrent
                                    ? Icons.visibility_outlined
                                    : Icons.visibility_off_outlined,
                              ),
                              onPressed: () => setState(
                                () => _obscureCurrent = !_obscureCurrent,
                              ),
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
                              icon: Icon(
                                _obscureNew
                                    ? Icons.visibility_outlined
                                    : Icons.visibility_off_outlined,
                              ),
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
                        PrimaryActionButton(
                          label: 'Actualizar contraseña',
                          isLoading: _isSubmitting,
                          icon: Icons.verified_user_outlined,
                          onPressed: _submit,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
