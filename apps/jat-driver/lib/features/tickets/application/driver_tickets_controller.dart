import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../data/supabase_driver_tickets_repository.dart';
import '../domain/driver_ticket_models.dart';

final driverTicketsControllerProvider =
    NotifierProvider<DriverTicketsController, DriverTicketsState>(
  DriverTicketsController.new,
);

class DriverTicketsState {
  const DriverTicketsState({
    this.items = const [],
    this.selectedTab = TicketFilterTab.pending,
    this.summary,
    this.nextCursor,
    this.hasMore = false,
    this.isLoading = false,
    this.isLoadingMore = false,
    this.hasLoadedOnce = false,
    this.errorMessage,
    this.paginationErrorMessage,
  });

  final List<DriverTicketItem> items;
  final TicketFilterTab selectedTab;
  final DriverTicketSummary? summary;
  final DriverTicketsCursor? nextCursor;
  final bool hasMore;
  final bool isLoading;
  final bool isLoadingMore;
  final bool hasLoadedOnce;
  final String? errorMessage;
  final String? paginationErrorMessage;

  List<DriverTicketItem> get pendingItems =>
      items.where((t) => !t.isSettled).toList(growable: false);

  List<DriverTicketItem> get settledItems =>
      items.where((t) => t.isSettled).toList(growable: false);

  List<DriverTicketItem> get visibleItems =>
      selectedTab == TicketFilterTab.pending ? pendingItems : settledItems;

  DriverTicketsState copyWith({
    List<DriverTicketItem>? items,
    TicketFilterTab? selectedTab,
    DriverTicketSummary? summary,
    bool clearSummary = false,
    DriverTicketsCursor? nextCursor,
    bool clearCursor = false,
    bool? hasMore,
    bool? isLoading,
    bool? isLoadingMore,
    bool? hasLoadedOnce,
    String? errorMessage,
    bool clearError = false,
    String? paginationErrorMessage,
    bool clearPaginationError = false,
  }) {
    return DriverTicketsState(
      items: items ?? this.items,
      selectedTab: selectedTab ?? this.selectedTab,
      summary: clearSummary ? null : (summary ?? this.summary),
      nextCursor: clearCursor ? null : (nextCursor ?? this.nextCursor),
      hasMore: hasMore ?? this.hasMore,
      isLoading: isLoading ?? this.isLoading,
      isLoadingMore: isLoadingMore ?? this.isLoadingMore,
      hasLoadedOnce: hasLoadedOnce ?? this.hasLoadedOnce,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      paginationErrorMessage: clearPaginationError
          ? null
          : (paginationErrorMessage ?? this.paginationErrorMessage),
    );
  }
}

class DriverTicketsController extends Notifier<DriverTicketsState> {
  int _epoch = 0;
  bool _inFlightLoad = false;
  bool _inFlightLoadMore = false;

  @override
  DriverTicketsState build() {
    ref.onDispose(() {
      _epoch++;
      _inFlightLoad = false;
      _inFlightLoadMore = false;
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
    return const DriverTicketsState();
  }

  void _resetState() {
    _epoch++;
    _inFlightLoad = false;
    _inFlightLoadMore = false;
    state = const DriverTicketsState();
  }

  String? get _currentDriverId {
    final auth = ref.read(authControllerProvider);
    if (auth.status != AuthStatus.authenticated) return null;
    return auth.session?.profile.driverId;
  }

  /// Carga inicial única: si ya cargó o está en curso, no repite solicitudes.
  Future<void> loadInitial() async {
    if (state.hasLoadedOnce || _inFlightLoad) return;
    await refresh();
  }

  /// Cambio de pestaña Pendientes/Liquidados exclusivamente local (0 consultas).
  void setTab(TicketFilterTab tab) {
    if (state.selectedTab == tab) return;
    state = state.copyWith(selectedTab: tab);
  }

  /// Actualización manual o inicial con control single-flight y epoch.
  Future<void> refresh() async {
    if (_inFlightLoad) return;
    final driverId = _currentDriverId;
    if (driverId == null || driverId.isEmpty) {
      state = state.copyWith(
        items: const [],
        clearSummary: true,
        clearCursor: true,
        hasMore: false,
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
    );

    try {
      final repo = ref.read(driverTicketsRepositoryProvider);
      final results = await Future.wait([
        repo.fetchPendingTicketsSummary(),
        repo.fetchTicketRides(driverId: driverId),
      ]);
      if (reqEpoch != _epoch) return;

      final summary = results[0] as DriverTicketSummary;
      final page = results[1] as DriverTicketsPage;
      state = state.copyWith(
        items: page.items,
        summary: summary,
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
      if (reqEpoch == _epoch) {
        _inFlightLoad = false;
      } else {
        // Si otro refresh o reset invalidó este epoch, no pisar su estado;
        // solo asegurar que _inFlightLoad no quede bloqueado si no hay otro activo.
        _inFlightLoad = false;
      }
    }
  }

  /// Carga únicamente la siguiente página usando el cursor `(created_at, id)`.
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
      final page = await ref.read(driverTicketsRepositoryProvider).fetchTicketRides(
            driverId: driverId,
            cursor: cursor,
          );
      if (reqEpoch != _epoch) return;

      final existingIds = state.items.map((e) => e.ride.id).toSet();
      final dedupedNew = page.items.where((e) => !existingIds.contains(e.ride.id));
      state = state.copyWith(
        items: [...state.items, ...dedupedNew],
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

  void _handleError(Object error, {required bool isLoadMore}) {
    final mapped = ErrorMapper.map(error);
    if (mapped is SessionRevokedException ||
        mapped is AccountInactiveException) {
      state = state.copyWith(
        items: const [],
        clearSummary: true,
        clearCursor: true,
        hasMore: false,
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
