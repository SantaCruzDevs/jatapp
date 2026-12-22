import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';

class RegisterAccountScreen extends ConsumerStatefulWidget {
  const RegisterAccountScreen({super.key});

  @override
  ConsumerState<RegisterAccountScreen> createState() =>
      _RegisterAccountScreenState();
}

class _RegisterAccountScreenState extends ConsumerState<RegisterAccountScreen>
    with WidgetsBindingObserver {
  final _formKey = GlobalKey<FormState>();
  final _nameController = TextEditingController();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmController = TextEditingController();

  bool _loading = false;
  bool _googleLoading = false;
  bool _obscure = true;
  String? _errorMsg;
  bool _registeredNeedsEmailConfirm = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _googleLoading) {
      Future<void>.delayed(const Duration(milliseconds: 1200), () {
        if (mounted && _googleLoading) {
          setState(() => _googleLoading = false);
        }
      });
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _nameController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _confirmController.dispose();
    super.dispose();
  }

  Future<void> _signInWithGoogle() async {
    if (_loading || _googleLoading) return;
    setState(() {
      _googleLoading = true;
      _errorMsg = null;
    });
    final launched =
        await ref.read(authControllerProvider.notifier).signInWithGoogle();
    if (mounted && !launched) {
      setState(() => _googleLoading = false);
    }
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false) || _loading) return;
    setState(() {
      _loading = true;
      _errorMsg = null;
    });

    try {
      final response = await Supabase.instance.client.auth.signUp(
        email: _emailController.text.trim(),
        password: _passwordController.text,
        data: {'full_name': _nameController.text.trim()},
      );

      if (!mounted) return;
      if (response.session != null) {
        // Si el proyecto tiene auto-confirmación habilitada, iniciar flujo de onboarding
        await ref.read(authControllerProvider.notifier).signIn(
              email: _emailController.text.trim(),
              password: _passwordController.text,
            );
      } else {
        setState(() {
          _registeredNeedsEmailConfirm = true;
          _loading = false;
        });
      }
    } on AuthException catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _errorMsg = e.message.contains('rate limit')
            ? 'Demasiados intentos de envío de correo. Intente en unos minutos.'
            : e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _errorMsg = 'No se pudo completar el registro. Intente nuevamente.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final env = ref.watch(envConfigProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        title: const Text('Registro de Motoquero'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () => context.go('/login'),
        ),
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: _registeredNeedsEmailConfirm
                      ? Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            const Icon(
                              Icons.mark_email_read_outlined,
                              size: 56,
                              color: AppColors.success,
                            ),
                            const SizedBox(height: 16),
                            const Text(
                              'Confirme su correo',
                              textAlign: TextAlign.center,
                              style: AppTextStyles.headline,
                            ),
                            const SizedBox(height: 10),
                            Text(
                              'Enviamos un enlace de verificación a ${_emailController.text.trim()}. Una vez confirmado, inicie sesión para completar su postulación.',
                              textAlign: TextAlign.center,
                              style: AppTextStyles.bodyMuted,
                            ),
                            const SizedBox(height: 24),
                            PrimaryActionButton(
                              label: 'Ir a Iniciar Sesión',
                              onPressed: () => context.go('/login'),
                            ),
                          ],
                        )
                      : Form(
                          key: _formKey,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (!env.isProduction)
                                Padding(
                                  padding: const EdgeInsets.only(bottom: 12),
                                  child: Align(
                                    alignment: Alignment.center,
                                    child: StatusBadge(
                                      label:
                                          'AMBIENTE: ${env.environment.name.toUpperCase()}',
                                      tone: StatusTone.warning,
                                      compact: true,
                                    ),
                                  ),
                                ),
                              const Text(
                                'Crear cuenta de aspirante',
                                style: AppTextStyles.headline,
                              ),
                              const SizedBox(height: 6),
                              const Text(
                                'Su cuenta permanecerá en revisión hasta que Administración apruebe su solicitud.',
                                style: AppTextStyles.bodyMuted,
                              ),
                              const SizedBox(height: 20),
                              if (_errorMsg != null) ...[
                                OperationalBanner(
                                  message: _errorMsg!,
                                  tone: StatusTone.destructive,
                                ),
                                const SizedBox(height: 16),
                              ],
                              TextFormField(
                                controller: _nameController,
                                textCapitalization: TextCapitalization.words,
                                decoration: const InputDecoration(
                                  labelText: 'Nombre completo',
                                  prefixIcon: Icon(Icons.person_outline),
                                ),
                                validator: (v) {
                                  final t = (v ?? '').trim();
                                  if (t.length < 3) {
                                    return 'Ingrese su nombre completo.';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 14),
                              TextFormField(
                                controller: _emailController,
                                keyboardType: TextInputType.emailAddress,
                                decoration: const InputDecoration(
                                  labelText: 'Correo electrónico',
                                  prefixIcon: Icon(Icons.email_outlined),
                                ),
                                validator: (v) {
                                  final t = (v ?? '').trim();
                                  if (!t.contains('@') || !t.contains('.')) {
                                    return 'Ingrese un correo válido.';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 14),
                              TextFormField(
                                controller: _passwordController,
                                obscureText: _obscure,
                                decoration: InputDecoration(
                                  labelText: 'Contraseña (mín. 8 caracteres)',
                                  prefixIcon: const Icon(Icons.lock_outline),
                                  suffixIcon: IconButton(
                                    icon: Icon(_obscure
                                        ? Icons.visibility_outlined
                                        : Icons.visibility_off_outlined),
                                    onPressed: () =>
                                        setState(() => _obscure = !_obscure),
                                  ),
                                ),
                                validator: (v) {
                                  if ((v ?? '').length < 8) {
                                    return 'Debe tener al menos 8 caracteres.';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 14),
                              TextFormField(
                                controller: _confirmController,
                                obscureText: _obscure,
                                decoration: const InputDecoration(
                                  labelText: 'Confirmar contraseña',
                                  prefixIcon: Icon(Icons.lock_reset_outlined),
                                ),
                                validator: (v) {
                                  if (v != _passwordController.text) {
                                    return 'Las contraseñas no coinciden.';
                                  }
                                  return null;
                                },
                              ),
                              const SizedBox(height: 22),
                              PrimaryActionButton(
                                label: 'Registrarme',
                                isLoading: _loading,
                                onPressed: _googleLoading ? null : _submit,
                              ),
                              const SizedBox(height: 12),
                              OutlinedButton.icon(
                                onPressed: (_loading || _googleLoading)
                                    ? null
                                    : _signInWithGoogle,
                                icon: _googleLoading
                                    ? const SizedBox(
                                        width: 18,
                                        height: 18,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                        ),
                                      )
                                    : const Icon(
                                        Icons.g_mobiledata_rounded,
                                        size: 24,
                                      ),
                                label: Text(
                                  _googleLoading
                                      ? 'Abriendo Google...'
                                      : 'Continuar con Google',
                                ),
                              ),
                              const SizedBox(height: 12),
                              TextButton(
                                onPressed: (_loading || _googleLoading)
                                    ? null
                                    : () => context.go('/login'),
                                child: const Text('Ya tengo cuenta — Iniciar sesión'),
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
