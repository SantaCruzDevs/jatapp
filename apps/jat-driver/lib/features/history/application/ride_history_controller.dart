import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/errors/app_exception.dart';
import '../../../core/errors/error_mapper.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../data/supabase_ride_history_repository.dart';
import '../domain/history_date_range.dart';
import '../domain/ride_history_models.dart';

final rideHistoryControllerProvider =
    NotifierProvider<RideHistoryController, RideHistoryState>(
  RideHistoryController.new,
);

class RideHistoryState {
  const RideHistoryState({
    this.items = const [],
    this.filter = HistoryPeriodFilter.today,
    this.customStart,
    this.customEnd,
    this.nextCursor,
    this.hasMore = false,
    this.isLoading = false,
    this.isLoadingMore = false,
    this.hasLoadedOnce = false,
    this.errorMessage,
  });

  final List<DriverRideSummary> items;
  final HistoryPeriodFilter filter;
  final DateTime? customStart;
  final DateTime? customEnd;
  final RideHistoryCursor? nextCursor;
  final bool hasMore;
  final bool isLoading;
  final bool isLoadingMore;
  final bool hasLoadedOnce;
  final String? errorMessage;

  RideHistoryState copyWith({
    List<DriverRideSummary>? items,
    HistoryPeriodFilter? filter,
    DateTime? customStart,
    DateTime? customEnd,
    RideHistoryCursor? nextCursor,
    bool clearCursor = false,
    bool? hasMore,
    bool? isLoading,
    bool? isLoadingMore,
    bool? hasLoadedOnce,
    String? errorMessage,
    bool clearError = false,
  }) {
    return RideHistoryState(
      items: items ?? this.items,
      filter: filter ?? this.filter,
      customStart: customStart ?? this.customStart,
      customEnd: customEnd ?? this.customEnd,
      nextCursor: clearCursor ? null : (nextCursor ?? this.nextCursor),
      hasMore: hasMore ?? this.hasMore,
      isLoading: isLoading ?? this.isLoading,
      isLoadingMore: isLoadingMore ?? this.isLoadingMore,
      hasLoadedOnce: hasLoadedOnce ?? this.hasLoadedOnce,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

class RideHistoryController extends Notifier<RideHistoryState> {
  int _epoch = 0;

  @override
  RideHistoryState build() {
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
        if (nextStatus == AuthStatus.authenticated &&
            nextDriverId != null &&
            prevDriverId != nextDriverId) {
          unawaited(loadInitial());
        }
      },
    );
    return const RideHistoryState();
  }

  void _resetState() {
    _epoch++;
    state = const RideHistoryState();
  }

  String? get _currentDriverId {
    final auth = ref.read(authControllerProvider);
    if (auth.status != AuthStatus.authenticated) return null;
    return auth.session?.profile.driverId;
  }

  Future<void> loadInitial() async {
    if (state.isLoading || state.hasLoadedOnce) return;
    await refresh();
  }

  Future<void> setFilter(
    HistoryPeriodFilter filter, {
    DateTime? customStart,
    DateTime? customEnd,
  }) async {
    if (filter == state.filter &&
        filter != HistoryPeriodFilter.custom &&
        state.hasLoadedOnce) {
      return;
    }
    state = state.copyWith(
      filter: filter,
      customStart: customStart,
      customEnd: customEnd,
      items: const [],
      clearCursor: true,
      hasMore: false,
      hasLoadedOnce: false,
      clearError: true,
    );
    await refresh();
  }

  Future<void> refresh() async {
    final driverId = _currentDriverId;
    if (driverId == null || driverId.isEmpty) {
      state = state.copyWith(
        items: const [],
        clearCursor: true,
        hasMore: false,
        isLoading: false,
        isLoadingMore: false,
        errorMessage: 'Sesión de conductor no disponible.',
      );
      return;
    }

    final reqEpoch = ++_epoch;
    state = state.copyWith(
      isLoading: true,
      isLoadingMore: false,
      clearError: true,
    );

    final range = HistoryDateRange.resolve(
      state.filter,
      customStart: state.customStart,
      customEnd: state.customEnd,
    );

    try {
      final page = await ref.read(rideHistoryRepositoryProvider).fetchCompletedRides(
            driverId: driverId,
            dateRange: range,
          );
      if (reqEpoch != _epoch) return;
      state = state.copyWith(
        items: page.items,
        nextCursor: page.nextCursor,
        clearCursor: page.nextCursor == null,
        hasMore: page.hasMore,
        isLoading: false,
        hasLoadedOnce: true,
        clearError: true,
      );
    } catch (e) {
      if (reqEpoch != _epoch) return;
      _handleError(e, isLoadMore: false);
    }
  }

  Future<void> loadMore() async {
    if (state.isLoading || state.isLoadingMore || !state.hasMore) return;
    final cursor = state.nextCursor;
    final driverId = _currentDriverId;
    if (cursor == null || driverId == null || driverId.isEmpty) return;

    final reqEpoch = _epoch;
    state = state.copyWith(isLoadingMore: true, clearError: true);

    final range = HistoryDateRange.resolve(
      state.filter,
      customStart: state.customStart,
      customEnd: state.customEnd,
    );

    try {
      final page = await ref.read(rideHistoryRepositoryProvider).fetchCompletedRides(
            driverId: driverId,
            dateRange: range,
            cursor: cursor,
          );
      if (reqEpoch != _epoch) return;

      final existingIds = state.items.map((e) => e.id).toSet();
      final dedupedNew = page.items.where((e) => !existingIds.contains(e.id));
      state = state.copyWith(
        items: [...state.items, ...dedupedNew],
        nextCursor: page.nextCursor,
        clearCursor: page.nextCursor == null,
        hasMore: page.hasMore,
        isLoadingMore: false,
        clearError: true,
      );
    } catch (e) {
      if (reqEpoch != _epoch) return;
      _handleError(e, isLoadMore: true);
    }
  }

  void _handleError(Object error, {required bool isLoadMore}) {
    final mapped = ErrorMapper.map(error);
    if (mapped is SessionRevokedException ||
        mapped is AccountInactiveException) {
      state = state.copyWith(
        isLoading: false,
        isLoadingMore: false,
        errorMessage: mapped.message,
      );
      unawaited(ref.read(authControllerProvider.notifier).signOut());
      return;
    }
    state = state.copyWith(
      isLoading: false,
      isLoadingMore: false,
      errorMessage: mapped.message,
    );
  }
}
