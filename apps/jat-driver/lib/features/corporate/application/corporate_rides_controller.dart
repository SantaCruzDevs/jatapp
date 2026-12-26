import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/application/auth_controller.dart';
import '../data/corporate_bff_service.dart';
import '../domain/corporate_ride_models.dart';
import 'corporate_active_rides_sync_controller.dart';

class CorporateRidesState {
  const CorporateRidesState({
    this.rides = const [],
    this.page = 1,
    this.totalPages = 1,
    this.totalCount = 0,
    this.statusFilter = 'all',
    this.periodFilter = 'all',
    this.isLoading = false,
    this.isLoadingMore = false,
    this.errorMessage,
    this.selectedRide,
    this.isDetailLoading = false,
    this.detailError,
    this.isRespondingQuote = false,
    this.quoteActionError,
    this.quoteActionNotice,
  });

  final List<CorporateRide> rides;
  final int page;
  final int totalPages;
  final int totalCount;
  final String statusFilter;
  final String periodFilter;
  final bool isLoading;
  final bool isLoadingMore;
  final String? errorMessage;

  final CorporateRide? selectedRide;
  final bool isDetailLoading;
  final String? detailError;
  final bool isRespondingQuote;
  final String? quoteActionError;
  final String? quoteActionNotice;

  bool get hasMore => page < totalPages;

  CorporateRidesState copyWith({
    List<CorporateRide>? rides,
    int? page,
    int? totalPages,
    int? totalCount,
    String? statusFilter,
    String? periodFilter,
    bool? isLoading,
    bool? isLoadingMore,
    String? errorMessage,
    bool clearError = false,
    CorporateRide? selectedRide,
    bool? isDetailLoading,
    String? detailError,
    bool clearDetailError = false,
    bool? isRespondingQuote,
    String? quoteActionError,
    bool clearQuoteError = false,
    String? quoteActionNotice,
    bool clearQuoteNotice = false,
  }) {
    return CorporateRidesState(
      rides: rides ?? this.rides,
      page: page ?? this.page,
      totalPages: totalPages ?? this.totalPages,
      totalCount: totalCount ?? this.totalCount,
      statusFilter: statusFilter ?? this.statusFilter,
      periodFilter: periodFilter ?? this.periodFilter,
      isLoading: isLoading ?? this.isLoading,
      isLoadingMore: isLoadingMore ?? this.isLoadingMore,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      selectedRide: selectedRide ?? this.selectedRide,
      isDetailLoading: isDetailLoading ?? this.isDetailLoading,
      detailError:
          clearDetailError ? null : (detailError ?? this.detailError),
      isRespondingQuote: isRespondingQuote ?? this.isRespondingQuote,
      quoteActionError:
          clearQuoteError ? null : (quoteActionError ?? this.quoteActionError),
      quoteActionNotice:
          clearQuoteNotice ? null : (quoteActionNotice ?? this.quoteActionNotice),
    );
  }
}

final corporateRidesProvider =
    NotifierProvider<CorporateRidesController, CorporateRidesState>(
  CorporateRidesController.new,
);

class CorporateRidesController extends Notifier<CorporateRidesState> {
  String _lastSyncFingerprint = '';

  @override
  CorporateRidesState build() {
    final session = ref.watch(authControllerProvider).corporateSession;
    if (session == null) {
      _lastSyncFingerprint = '';
      return const CorporateRidesState();
    }

    // Escuchar actualizaciones de active-sync para refrescar detalle/lista si cambió algo.
    ref.listen<CorporateActiveSyncState>(
      corporateActiveRidesSyncProvider,
      (previous, next) {
        final fingerprint = next.rides
            .map(
              (r) =>
                  '${r.id}:${r.status}:${r.effectiveFareStatus}:${r.totalFare}:${r.activeQuoteId}:${r.reservationStatus}:${r.driverMovilNumber}:${r.updatedAt?.toIso8601String() ?? ''}',
            )
            .join('|');
        if (_lastSyncFingerprint.isNotEmpty &&
            fingerprint != _lastSyncFingerprint) {
          unawaited(refresh(silent: true));
          final currentDetail = state.selectedRide;
          if (currentDetail != null) {
            unawaited(fetchRideDetail(currentDetail.id, silent: true));
          }
        }
        _lastSyncFingerprint = fingerprint;
      },
    );

    return const CorporateRidesState();
  }

  Future<void> setStatusFilter(String status) async {
    if (state.statusFilter == status) return;
    state = state.copyWith(statusFilter: status);
    await refresh();
  }

  Future<void> refresh({bool silent = false}) async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null) return;

    if (!silent) {
      state = state.copyWith(isLoading: true, clearError: true);
    }

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final result = await bff.fetchRides(
        accessToken: session.tokens.accessToken,
        page: 1,
        pageSize: 20,
        status: state.statusFilter,
        period: state.periodFilter,
      );
      state = state.copyWith(
        rides: result.rides,
        page: result.pagination.page,
        totalPages: result.pagination.totalPages,
        totalCount: result.pagination.totalCount,
        isLoading: false,
        isLoadingMore: false,
        clearError: true,
      );

      // Si hay carreras activas en la lista, asegurar que active-sync esté activo.
      if (result.rides.any((r) => r.isActive)) {
        final syncState = ref.read(corporateActiveRidesSyncProvider);
        if (!syncState.isPollingActive) {
          unawaited(
            ref
                .read(corporateActiveRidesSyncProvider.notifier)
                .activateAndPoll(),
          );
        }
      }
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
        errorMessage: 'No se pudieron cargar tus carreras corporativas.',
      );
    }
  }

  Future<void> loadMore() async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null ||
        state.isLoadingMore ||
        !state.hasMore) {
      return;
    }

    state = state.copyWith(isLoadingMore: true, clearError: true);
    try {
      final bff = ref.read(corporateBffServiceProvider);
      final nextPage = state.page + 1;
      final result = await bff.fetchRides(
        accessToken: session.tokens.accessToken,
        page: nextPage,
        pageSize: 20,
        status: state.statusFilter,
        period: state.periodFilter,
      );
      state = state.copyWith(
        rides: [...state.rides, ...result.rides],
        page: result.pagination.page,
        totalPages: result.pagination.totalPages,
        totalCount: result.pagination.totalCount,
        isLoadingMore: false,
      );
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return;
      }
      state = state.copyWith(
        isLoadingMore: false,
        errorMessage: e.message,
      );
    } catch (_) {
      state = state.copyWith(
        isLoadingMore: false,
        errorMessage: 'No se pudieron cargar más carreras.',
      );
    }
  }

  Future<void> fetchRideDetail(String rideId, {bool silent = false}) async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null) return;

    if (!silent) {
      state = state.copyWith(
        isDetailLoading: true,
        clearDetailError: true,
        clearQuoteError: true,
        clearQuoteNotice: true,
      );
    }

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final ride = await bff.fetchRideDetail(
        accessToken: session.tokens.accessToken,
        rideId: rideId,
      );
      state = state.copyWith(
        selectedRide: ride,
        isDetailLoading: false,
        clearDetailError: true,
      );
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return;
      }
      state = state.copyWith(
        isDetailLoading: false,
        detailError: e.message,
      );
    } catch (_) {
      state = state.copyWith(
        isDetailLoading: false,
        detailError: 'No se pudo cargar el detalle de la carrera.',
      );
    }
  }

  Future<QuoteResponseResult?> respondToQuote({
    required String rideId,
    required String quoteId,
    required String decision,
    String? reason,
  }) async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null || state.isRespondingQuote) return null;

    state = state.copyWith(
      isRespondingQuote: true,
      clearQuoteError: true,
      clearQuoteNotice: true,
    );

    try {
      final bff = ref.read(corporateBffServiceProvider);
      final res = await bff.respondToQuote(
        accessToken: session.tokens.accessToken,
        rideId: rideId,
        quoteId: quoteId,
        decision: decision,
        reason: reason,
      );

      String notice;
      if (decision == 'ACCEPT') {
        if (res.assignedOnAccept && res.movilNumber != null) {
          notice =
              'Cotización aceptada. Móvil ${res.movilNumber} asignado automáticamente.';
        } else if (res.reservationOutcome == 'EXPIRED' ||
            res.reservationOutcome == 'UNAVAILABLE_AT_ACCEPT') {
          notice =
              'Cotización aceptada. La reserva temporal del motoquero favorito expiró o ya no está disponible; Central asignará otro móvil.';
        } else {
          notice =
              'Cotización aceptada. La carrera pasó a cola de despacho.';
        }
      } else {
        notice = 'Cotización rechazada. La carrera fue cancelada.';
      }

      state = state.copyWith(
        isRespondingQuote: false,
        quoteActionNotice: notice,
      );

      await fetchRideDetail(rideId, silent: true);
      unawaited(refresh(silent: true));
      unawaited(
        ref.read(corporateActiveRidesSyncProvider.notifier).pollNow(),
      );
      return res;
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return null;
      }

      String friendly = e.message;
      if (e.isGone || e.code == 'QUOTE_EXPIRED') {
        friendly =
            'La cotización expiró antes de confirmarse. Solicita una nueva cotización si aún necesitas el servicio.';
      } else if (e.isConflict ||
          e.code == 'QUOTE_ALREADY_RESPONDED' ||
          e.code == 'RIDE_ALREADY_CANCELLED') {
        friendly = e.message.isNotEmpty
            ? e.message
            : 'Esta cotización ya fue procesada o la carrera fue cancelada.';
      }

      state = state.copyWith(
        isRespondingQuote: false,
        quoteActionError: friendly,
      );
      await fetchRideDetail(rideId, silent: true);
      return null;
    } catch (_) {
      state = state.copyWith(
        isRespondingQuote: false,
        quoteActionError: 'No se pudo procesar tu respuesta. Intenta de nuevo.',
      );
      return null;
    }
  }
}
