import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/application/auth_controller.dart';
import '../data/corporate_bff_service.dart';
import '../domain/corporate_ride_models.dart';
import 'corporate_active_rides_sync_controller.dart';
import 'corporate_rides_controller.dart';

class CorporateRequestState {
  const CorporateRequestState({
    this.isSubmitting = false,
    this.lastResult,
    this.errorMessage,
  });

  final bool isSubmitting;
  final CreateCorporateRideResult? lastResult;
  final String? errorMessage;

  CorporateRequestState copyWith({
    bool? isSubmitting,
    CreateCorporateRideResult? lastResult,
    String? errorMessage,
    bool clearError = false,
    bool clearResult = false,
  }) {
    return CorporateRequestState(
      isSubmitting: isSubmitting ?? this.isSubmitting,
      lastResult: clearResult ? null : (lastResult ?? this.lastResult),
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

final corporateRequestProvider =
    NotifierProvider<CorporateRequestController, CorporateRequestState>(
  CorporateRequestController.new,
);

class CorporateRequestController extends Notifier<CorporateRequestState> {
  @override
  CorporateRequestState build() {
    ref.watch(authControllerProvider);
    return const CorporateRequestState();
  }

  Future<CreateCorporateRideResult?> submitRide(
    CreateCorporateRideInput input,
  ) async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null) {
      state = state.copyWith(
        errorMessage: 'No hay una sesión corporativa activa.',
      );
      return null;
    }

    state = state.copyWith(
      isSubmitting: true,
      clearError: true,
      clearResult: true,
    );

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final result = await bff.createRide(
        accessToken: session.tokens.accessToken,
        input: input,
      );
      state = CorporateRequestState(
        isSubmitting: false,
        lastResult: result,
      );

      // Activar sync de carreras activas y refrescar listado en segundo plano.
      unawaited(
        ref.read(corporateActiveRidesSyncProvider.notifier).activateAndPoll(),
      );
      unawaited(ref.read(corporateRidesProvider.notifier).refresh());

      return result;
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return null;
      }
      state = state.copyWith(
        isSubmitting: false,
        errorMessage: e.message,
      );
      return null;
    } catch (_) {
      state = state.copyWith(
        isSubmitting: false,
        errorMessage: 'No se pudo enviar la solicitud. Intenta nuevamente.',
      );
      return null;
    }
  }

  void clearLastResult() {
    state = state.copyWith(clearResult: true, clearError: true);
  }
}
