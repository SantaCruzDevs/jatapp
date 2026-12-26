import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../application/auth_controller.dart';
import '../domain/driver_session.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen>
    with WidgetsBindingObserver {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;
  bool _googleLoading = false;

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
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _signInWithGoogle() async {
    if (_googleLoading) return;
    setState(() => _googleLoading = true);
    final launched =
        await ref.read(authControllerProvider.notifier).signInWithGoogle();
    if (mounted && !launched) {
      setState(() => _googleLoading = false);
    }
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    await ref.read(authControllerProvider.notifier).signIn(
          email: _emailController.text.trim(),
          password: _passwordController.text,
        );
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authControllerProvider);
    final env = ref.watch(envConfigProvider);
    final isLoading = authState.status == AuthStatus.loading;

    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Form(
                    key: _formKey,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (!env.isProduction)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 16),
                            child: Align(
                              alignment: Alignment.center,
                              child: StatusBadge(
                                label:
                                    'AMBIENTE: ${env.environment.name.toUpperCase()}',
                                tone: StatusTone.warning,
                                icon: Icons.build_circle_outlined,
                                compact: true,
                              ),
                            ),
                          ),
                        Center(
                          child: Container(
                            width: 72,
                            height: 72,
                            decoration: BoxDecoration(
                              color: AppColors.background,
                              borderRadius: BorderRadius.circular(18),
                              border: Border.all(
                                color: AppColors.primary.withValues(alpha: 0.65),
                                width: 1.5,
                              ),
                            ),
                            child: const Icon(
                              Icons.two_wheeler_rounded,
                              size: 40,
                              color: AppColors.primary,
                            ),
                          ),
                        ),
                        const SizedBox(height: 16),
                        const Text(
                          'JATapp Mobile',
                          textAlign: TextAlign.center,
                          style: AppTextStyles.displayTitle,
                        ),
                        const SizedBox(height: 6),
                        const Text(
                          'Acceso móvil MotoJAT · Conductores y Empresas',
                          textAlign: TextAlign.center,
                          style: AppTextStyles.bodyMuted,
                        ),
                        const SizedBox(height: 24),
                        if (authState.errorMessage != null) ...[
                          OperationalBanner(
                            message: authState.errorMessage!,
                            tone: StatusTone.destructive,
                          ),
                          const SizedBox(height: 16),
                        ],
                        TextFormField(
                          controller: _emailController,
                          enabled: !isLoading,
                          keyboardType: TextInputType.emailAddress,
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(
                            labelText: 'Correo electrónico',
                            prefixIcon: Icon(Icons.email_outlined),
                          ),
                          validator: (v) {
                            final val = (v ?? '').trim();
                            if (val.isEmpty || !val.contains('@')) {
                              return 'Ingrese un correo electrónico válido.';
                            }
                            return null;
                          },
                        ),
                        const SizedBox(height: 16),
                        TextFormField(
                          controller: _passwordController,
                          enabled: !isLoading,
                          obscureText: _obscurePassword,
                          textInputAction: TextInputAction.done,
                          onFieldSubmitted: (_) => _submit(),
                          decoration: InputDecoration(
                            labelText: 'Contraseña',
                            prefixIcon: const Icon(Icons.lock_outline),
                            suffixIcon: IconButton(
                              icon: Icon(
                                _obscurePassword
                                    ? Icons.visibility_outlined
                                    : Icons.visibility_off_outlined,
                              ),
                              onPressed: () => setState(
                                () => _obscurePassword = !_obscurePassword,
                              ),
                            ),
                          ),
                          validator: (v) {
                            if ((v ?? '').isEmpty) {
                              return 'Ingrese su contraseña.';
                            }
                            return null;
                          },
                        ),
                        const SizedBox(height: 24),
                        PrimaryActionButton(
                          label: 'Iniciar sesión',
                          isLoading: isLoading,
                          icon: Icons.login_rounded,
                          onPressed: _googleLoading ? null : _submit,
                        ),
                        const SizedBox(height: 12),
                        OutlinedButton.icon(
                          onPressed: (isLoading || _googleLoading)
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
                              : const Icon(Icons.g_mobiledata_rounded, size: 24),
                          label: Text(
                            _googleLoading
                                ? 'Abriendo Google...'
                                : 'Continuar con Google',
                          ),
                        ),
                        const SizedBox(height: 16),
                        TextButton(
                          onPressed: (isLoading || _googleLoading)
                              ? null
                              : () => context.go('/register'),
                          child: const Text(
                            '¿Quieres ser motoquero? Regístrate aquí',
                          ),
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
