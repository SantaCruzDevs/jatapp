import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/application/auth_controller.dart';
import '../data/corporate_bff_service.dart';
import '../domain/corporate_context.dart';

class CorporateContextState {
  const CorporateContextState({
    this.isLoading = false,
    this.payload,
    this.errorMessage,
  });

  final bool isLoading;
  final CorporateContextPayload? payload;
  final String? errorMessage;

  CorporateContextState copyWith({
    bool? isLoading,
    CorporateContextPayload? payload,
    String? errorMessage,
    bool clearError = false,
  }) {
    return CorporateContextState(
      isLoading: isLoading ?? this.isLoading,
      payload: payload ?? this.payload,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

final corporateContextProvider =
    NotifierProvider<CorporateContextController, CorporateContextState>(
  CorporateContextController.new,
);

class CorporateContextController extends Notifier<CorporateContextState> {
  bool _inFlight = false;

  @override
  CorporateContextState build() {
    final session = ref.watch(authControllerProvider).corporateSession;
    if (session == null) {
      return const CorporateContextState();
    }
    return const CorporateContextState();
  }

  Future<void> loadIfNeeded() async {
    if (state.payload != null || _inFlight) return;
    await refresh();
  }

  Future<void> refresh() async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null || _inFlight) return;

    _inFlight = true;
    state = state.copyWith(isLoading: true, clearError: true);

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final payload = await bff.fetchContext(
        accessToken: session.tokens.accessToken,
        mustChangePassword: session.profile.mustChangePassword,
        tokenValidAfter: session.profile.tokenValidAfter,
      );
      state = CorporateContextState(
        isLoading: false,
        payload: payload,
      );
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return;
      }
      state = state.copyWith(
        isLoading: false,
        errorMessage: e.message,
      );
    } catch (_) {
      state = state.copyWith(
        isLoading: false,
        errorMessage: 'No se pudo cargar el contexto corporativo.',
      );
    } finally {
      _inFlight = false;
    }
  }
}
