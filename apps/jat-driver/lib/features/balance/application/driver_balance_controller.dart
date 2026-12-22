import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../data/supabase_driver_balance_repository.dart';
import '../domain/driver_balance_models.dart';

final driverBalanceControllerProvider =
    NotifierProvider<DriverBalanceController, DriverBalanceState>(
  DriverBalanceController.new,
);

class DriverBalanceState {
  const DriverBalanceState({
    this.summary,
    this.settlements = const [],
    this.filter = SettlementFilter.all,
    this.nextCursor,
    this.hasMore = false,
    this.isLoading = false,
    this.isLoadingMore = false,
    this.hasLoadedOnce = false,
    this.errorMessage,
    this.paginationErrorMessage,
    this.itemsCache = const {},
    this.loadingDetailId,
    this.detailErrorMessage,
  });

  final DriverCashSummary? summary;
  final List<DriverSettlementSummary> settlements;
  final SettlementFilter filter;
  final DriverSettlementsCursor? nextCursor;
  final bool hasMore;
  final bool isLoading;
  final bool isLoadingMore;
  final bool hasLoadedOnce;
  final String? errorMessage;
  final String? paginationErrorMessage;
  final Map<String, List<DriverSettlementItemDetail>> itemsCache;
  final String? loadingDetailId;
  final String? detailErrorMessage;

  List<DriverSettlementSummary> get filteredSettlements {
    switch (filter) {
      case SettlementFilter.all:
        return settlements;
      case SettlementFilter.closed:
        return settlements
            .where((s) => s.settlementStatus == 'closed')
            .toList(growable: false);
      case SettlementFilter.voided:
        return settlements.where((s) => s.isVoided).toList(growable: false);
    }
  }

  DriverBalanceState copyWith({
    DriverCashSummary? summary,
    bool clearSummary = false,
    List<DriverSettlementSummary>? settlements,
    SettlementFilter? filter,
    DriverSettlementsCursor? nextCursor,
    bool clearCursor = false,
    bool? hasMore,
    bool? isLoading,
    bool? isLoadingMore,
    bool? hasLoadedOnce,
    String? errorMessage,
    bool clearError = false,
    String? paginationErrorMessage,
    bool clearPaginationError = false,
    Map<String, List<DriverSettlementItemDetail>>? itemsCache,
    String? loadingDetailId,
    bool clearLoadingDetailId = false,
    String? detailErrorMessage,
    bool clearDetailError = false,
  }) {
    return DriverBalanceState(
      summary: clearSummary ? null : (summary ?? this.summary),
      settlements: settlements ?? this.settlements,
      filter: filter ?? this.filter,
      nextCursor: clearCursor ? null : (nextCursor ?? this.nextCursor),
      hasMore: hasMore ?? this.hasMore,
      isLoading: isLoading ?? this.isLoading,
      isLoadingMore: isLoadingMore ?? this.isLoadingMore,
      hasLoadedOnce: hasLoadedOnce ?? this.hasLoadedOnce,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      paginationErrorMessage: clearPaginationError
          ? null
          : (paginationErrorMessage ?? this.paginationErrorMessage),
      itemsCache: itemsCache ?? this.itemsCache,
      loadingDetailId: clearLoadingDetailId
          ? null
          : (loadingDetailId ?? this.loadingDetailId),
      detailErrorMessage: clearDetailError
          ? null
          : (detailErrorMessage ?? this.detailErrorMessage),
    );
  }
}

class DriverBalanceController extends Notifier<DriverBalanceState> {
  int _epoch = 0;
  bool _inFlightLoad = false;
  bool _inFlightLoadMore = false;
  final Set<String> _inFlightDetailIds = {};

  @override
  DriverBalanceState build() {
    ref.onDispose(() {
      _epoch++;
      _inFlightLoad = false;
      _inFlightLoadMore = false;
      _inFlightDetailIds.clear();
    });

    ref.listen<(AuthStatus, String?)>(
      authControllerProvider.select(
        (s) => (s.status, s.session?.profile.driverId),
      ),
      (prev, next) {
        final (prevStatus, prevDriverId) = prev ?? (AuthStatus.initial, null);
        final (nextStatus, nextDriverId) = next;
        if (nextStatus != AuthStatus.authenticated ||
            prevDriverId != nextDriverId) {
          _resetState();
        }
      },
    );
    return const DriverBalanceState();
  }

  void _resetState() {
    _epoch++;
    _inFlightLoad = false;
    _inFlightLoadMore = false;
    _inFlightDetailIds.clear();
    state = const DriverBalanceState();
  }

  String? get _currentDriverId {
    final auth = ref.read(authControllerProvider);
    if (auth.status != AuthStatus.authenticated) return null;
    return auth.session?.profile.driverId;
  }

  /// Carga inicial única: 1 RPC + 1 consulta de liquidaciones.
  Future<void> loadInitial() async {
    if (state.hasLoadedOnce || _inFlightLoad) return;
    await refresh();
  }

  /// Filtro local de historial (0 consultas).
  void setFilter(SettlementFilter filter) {
    if (state.filter == filter) return;
    state = state.copyWith(filter: filter);
  }

  /// Actualización manual: invalida caché y ejecuta 1 RPC + 1 consulta paginada.
  Future<void> refresh() async {
    if (_inFlightLoad) return;
    final driverId = _currentDriverId;
    if (driverId == null || driverId.isEmpty) {
      state = state.copyWith(
        clearSummary: true,
        settlements: const [],
        clearCursor: true,
        hasMore: false,
        itemsCache: const {},
        isLoading: false,
        isLoadingMore: false,
        errorMessage: 'Sesión de conductor no disponible.',
      );
      return;
    }

    _inFlightLoad = true;
    final reqEpoch = ++_epoch;
    state = state.copyWith(
      isLoading: true,
      isLoadingMore: false,
      clearError: true,
      clearPaginationError: true,
      itemsCache: const {},
    );

    try {
      final repo = ref.read(driverBalanceRepositoryProvider);
      final results = await Future.wait([
        repo.fetchPendingSummary(),
        repo.fetchSettlements(driverId: driverId),
      ]);
      if (reqEpoch != _epoch) return;

      final summary = results[0] as DriverCashSummary;
      final page = results[1] as DriverSettlementsPage;
      state = state.copyWith(
        summary: summary,
        settlements: page.items,
        nextCursor: page.nextCursor,
        clearCursor: page.nextCursor == null,
        hasMore: page.hasMore,
        isLoading: false,
        hasLoadedOnce: true,
        clearError: true,
        clearPaginationError: true,
      );
    } catch (e) {
      if (reqEpoch != _epoch) return;
      _handleError(e, isLoadMore: false);
    } finally {
      _inFlightLoad = false;
    }
  }

  /// Carga únicamente la siguiente página de liquidaciones (1 consulta, 0 RPCs).
  Future<void> loadMore() async {
    if (_inFlightLoad ||
        _inFlightLoadMore ||
        state.isLoading ||
        state.isLoadingMore ||
        !state.hasMore) {
      return;
    }
    final cursor = state.nextCursor;
    final driverId = _currentDriverId;
    if (cursor == null || driverId == null || driverId.isEmpty) return;

    _inFlightLoadMore = true;
    final reqEpoch = _epoch;
    state = state.copyWith(
      isLoadingMore: true,
      clearPaginationError: true,
    );

    try {
      final page = await ref
          .read(driverBalanceRepositoryProvider)
          .fetchSettlements(driverId: driverId, cursor: cursor);
      if (reqEpoch != _epoch) return;

      final existingIds = state.settlements.map((e) => e.id).toSet();
      final deduped = page.items.where((e) => !existingIds.contains(e.id));
      state = state.copyWith(
        settlements: [...state.settlements, ...deduped],
        nextCursor: page.nextCursor,
        clearCursor: page.nextCursor == null,
        hasMore: page.hasMore,
        isLoadingMore: false,
        clearPaginationError: true,
      );
    } catch (e) {
      if (reqEpoch != _epoch) return;
      _handleError(e, isLoadMore: true);
    } finally {
      _inFlightLoadMore = false;
    }
  }

  /// Carga ítems de una liquidación bajo demanda. Si ya está cacheado: 0 consultas.
  Future<void> loadSettlementDetail(
    String settlementId, {
    bool forceReload = false,
  }) async {
    if (!forceReload && state.itemsCache.containsKey(settlementId)) {
      state = state.copyWith(clearDetailError: true);
      return;
    }
    if (_inFlightDetailIds.contains(settlementId)) return;

    _inFlightDetailIds.add(settlementId);
    final reqEpoch = _epoch;
    state = state.copyWith(
      loadingDetailId: settlementId,
      clearDetailError: true,
    );

    try {
      final items = await ref
          .read(driverBalanceRepositoryProvider)
          .fetchSettlementItems(settlementId: settlementId);
      if (reqEpoch != _epoch) return;

      final nextCache =
          Map<String, List<DriverSettlementItemDetail>>.from(state.itemsCache)
            ..[settlementId] = items;
      state = state.copyWith(
        itemsCache: nextCache,
        clearLoadingDetailId: true,
        clearDetailError: true,
      );
    } catch (e) {
      if (reqEpoch != _epoch) return;
      final mapped = ErrorMapper.map(e);
      if (mapped is SessionRevokedException ||
          mapped is AccountInactiveException) {
        _resetState();
        unawaited(ref.read(authControllerProvider.notifier).signOut());
        return;
      }
      state = state.copyWith(
        clearLoadingDetailId: true,
        detailErrorMessage: mapped.message,
      );
    } finally {
      _inFlightDetailIds.remove(settlementId);
    }
  }

  void _handleError(Object error, {required bool isLoadMore}) {
    final mapped = ErrorMapper.map(error);
    if (mapped is SessionRevokedException ||
        mapped is AccountInactiveException) {
      state = state.copyWith(
        clearSummary: true,
        settlements: const [],
        clearCursor: true,
        hasMore: false,
        itemsCache: const {},
        isLoading: false,
        isLoadingMore: false,
        errorMessage: mapped.message,
      );
      unawaited(ref.read(authControllerProvider.notifier).signOut());
      return;
    }
    if (isLoadMore) {
      state = state.copyWith(
        isLoadingMore: false,
        paginationErrorMessage: mapped.message,
      );
    } else {
      state = state.copyWith(
        isLoading: false,
        errorMessage: mapped.message,
      );
    }
  }
}
