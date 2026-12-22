import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/application/auth_controller.dart';
import '../data/onboarding_bff_service.dart';
import '../domain/onboarding_models.dart';

final onboardingBffServiceProvider = Provider<OnboardingBffService>((ref) {
  return HttpOnboardingBffService(env: ref.watch(envConfigProvider));
});

class OnboardingState {
  const OnboardingState({
    this.loading = false,
    this.saving = false,
    this.uploadingDriverPhoto = false,
    this.uploadingMotoPhoto = false,
    this.submitting = false,
    this.status,
    this.errorMessage,
    this.infoMessage,
    this.creatingRetryDraft = false,
  });

  final bool loading;
  final bool saving;
  final bool uploadingDriverPhoto;
  final bool uploadingMotoPhoto;
  final bool submitting;
  final DriverOnboardingStatus? status;
  final String? errorMessage;
  final String? infoMessage;
  final bool creatingRetryDraft;

  OnboardingState copyWith({
    bool? loading,
    bool? saving,
    bool? uploadingDriverPhoto,
    bool? uploadingMotoPhoto,
    bool? submitting,
    DriverOnboardingStatus? status,
    String? errorMessage,
    String? infoMessage,
    bool? creatingRetryDraft,
    bool clearError = false,
    bool clearInfo = false,
  }) {
    return OnboardingState(
      loading: loading ?? this.loading,
      saving: saving ?? this.saving,
      uploadingDriverPhoto: uploadingDriverPhoto ?? this.uploadingDriverPhoto,
      uploadingMotoPhoto: uploadingMotoPhoto ?? this.uploadingMotoPhoto,
      submitting: submitting ?? this.submitting,
      status: status ?? this.status,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      infoMessage: clearInfo ? null : (infoMessage ?? this.infoMessage),
      creatingRetryDraft: creatingRetryDraft ?? this.creatingRetryDraft,
    );
  }
}

final onboardingControllerProvider =
    NotifierProvider<OnboardingController, OnboardingState>(
  OnboardingController.new,
);

class OnboardingController extends Notifier<OnboardingState> {
  OnboardingBffService get _bff => ref.read(onboardingBffServiceProvider);

  String? get _accessToken =>
      ref.read(authControllerProvider).onboardingTokens?.accessToken;

  @override
  OnboardingState build() => const OnboardingState();

  Future<void> _handleAuthRevoked() async {
    await ref.read(authControllerProvider.notifier).signOut();
  }

  Future<void> loadStatus() async {
    final token = _accessToken;
    if (token == null) return;

    state = state.copyWith(loading: true, clearError: true);
    try {
      final st = await _bff.fetchStatus(accessToken: token);
      state = state.copyWith(
        loading: false,
        status: st,
        creatingRetryDraft: false,
      );
    } on OnboardingBffException catch (e) {
      if (e.isAuthRevoked) {
        await _handleAuthRevoked();
        return;
      }
      if (e.code == 'ACCOUNT_ALREADY_ACTIVE') {
        await ref.read(authControllerProvider.notifier).restoreSession();
        return;
      }
      state = state.copyWith(loading: false, errorMessage: e.message);
    } catch (_) {
      state = state.copyWith(
        loading: false,
        errorMessage: 'Error de conexión al consultar su solicitud.',
      );
    }
  }

  Future<bool> saveDraft(Map<String, dynamic> payload) async {
    final token = _accessToken;
    if (token == null || state.saving) return false;

    state = state.copyWith(saving: true, clearError: true, clearInfo: true);
    try {
      await _bff.saveDraft(accessToken: token, payload: payload);
      final refreshed = await _bff.fetchStatus(accessToken: token);
      state = state.copyWith(
        saving: false,
        status: refreshed,
        creatingRetryDraft: false,
        infoMessage: 'Borrador guardado correctamente.',
      );
      return true;
    } on OnboardingBffException catch (e) {
      if (e.isAuthRevoked) {
        await _handleAuthRevoked();
        return false;
      }
      state = state.copyWith(saving: false, errorMessage: e.message);
      return false;
    } catch (_) {
      state = state.copyWith(
        saving: false,
        errorMessage: 'Error de red al guardar el borrador.',
      );
      return false;
    }
  }

  Future<bool> uploadPhoto({
    required String kind,
    required Uint8List bytes,
    required String contentType,
  }) async {
    final token = _accessToken;
    if (token == null) return false;
    if (kind == 'driver_photo' && state.uploadingDriverPhoto) return false;
    if (kind == 'moto_photo' && state.uploadingMotoPhoto) return false;

    final validationErr = OnboardingValidator.validateImageFile(
      bytes: bytes,
      mimeType: contentType,
    );
    if (validationErr != null) {
      state = state.copyWith(errorMessage: validationErr);
      return false;
    }

    state = state.copyWith(
      uploadingDriverPhoto: kind == 'driver_photo' ? true : null,
      uploadingMotoPhoto: kind == 'moto_photo' ? true : null,
      clearError: true,
      clearInfo: true,
    );

    try {
      // Asegurar que exista borrador antes de pedir upload-url
      if (state.status?.currentRequest == null ||
          state.status?.currentRequest?.status == OnboardingRequestStatus.rejected) {
        await _bff.saveDraft(accessToken: token, payload: const {});
      }

      final ticket = await _bff.createUploadUrl(
        accessToken: token,
        kind: kind,
        contentType: contentType,
        sizeBytes: bytes.length,
      );

      await _bff.uploadImageToSignedUrl(
        signedUrl: ticket.signedUrl,
        bytes: bytes,
        contentType: contentType,
      );

      final refreshed = await _bff.fetchStatus(accessToken: token);
      state = state.copyWith(
        uploadingDriverPhoto: kind == 'driver_photo' ? false : null,
        uploadingMotoPhoto: kind == 'moto_photo' ? false : null,
        status: refreshed,
        infoMessage: kind == 'driver_photo'
            ? 'Fotografía del conductor cargada.'
            : 'Fotografía de la motocicleta cargada.',
      );
      return true;
    } on OnboardingBffException catch (e) {
      if (e.isAuthRevoked) {
        await _handleAuthRevoked();
        return false;
      }
      state = state.copyWith(
        uploadingDriverPhoto: kind == 'driver_photo' ? false : null,
        uploadingMotoPhoto: kind == 'moto_photo' ? false : null,
        errorMessage: e.message,
      );
      return false;
    } catch (_) {
      state = state.copyWith(
        uploadingDriverPhoto: kind == 'driver_photo' ? false : null,
        uploadingMotoPhoto: kind == 'moto_photo' ? false : null,
        errorMessage: 'No se pudo subir la fotografía.',
      );
      return false;
    }
  }

  Future<bool> submit() async {
    final token = _accessToken;
    final reqId = state.status?.currentRequest?.id;
    if (token == null || reqId == null || state.submitting) return false;

    state = state.copyWith(submitting: true, clearError: true, clearInfo: true);
    try {
      await _bff.submitRequest(accessToken: token, requestId: reqId);
      final refreshed = await _bff.fetchStatus(accessToken: token);
      state = state.copyWith(
        submitting: false,
        status: refreshed,
        infoMessage: 'Solicitud enviada correctamente para revisión.',
      );
      return true;
    } on OnboardingBffException catch (e) {
      if (e.isAuthRevoked) {
        await _handleAuthRevoked();
        return false;
      }
      state = state.copyWith(submitting: false, errorMessage: e.message);
      return false;
    } catch (_) {
      state = state.copyWith(
        submitting: false,
        errorMessage: 'Error de red al enviar la solicitud.',
      );
      return false;
    }
  }

  void beginRetryFromRejected() {
    state = state.copyWith(creatingRetryDraft: true, clearError: true, clearInfo: true);
  }
}
