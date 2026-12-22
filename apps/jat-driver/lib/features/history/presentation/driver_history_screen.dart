import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../application/ride_history_controller.dart';
import '../domain/history_date_range.dart';

/// Pantalla de Historial de carreras finalizadas (`FASE 04 — BLOQUE 1 / Etapa 6`).
class DriverHistoryScreen extends ConsumerStatefulWidget {
  const DriverHistoryScreen({super.key});

  @override
  ConsumerState<DriverHistoryScreen> createState() =>
      _DriverHistoryScreenState();
}

class _DriverHistoryScreenState extends ConsumerState<DriverHistoryScreen> {
  final ScrollController _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ref.read(rideHistoryControllerProvider.notifier).loadInitial();
      }
    });
  }

  @override
  void dispose() {
    _scrollController.removeListener(_onScroll);
    _scrollController.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scrollController.hasClients) return;
    final position = _scrollController.position;
    if (position.pixels >= position.maxScrollExtent - 200) {
      ref.read(rideHistoryControllerProvider.notifier).loadMore();
    }
  }

  Future<void> _pickCustomRange(RideHistoryState state) async {
    final nowLaPaz = HistoryDateRange.toLaPazWallClock(DateTime.now().toUtc());
    final firstDate = DateTime(nowLaPaz.year - 2, 1, 1);
    final lastDate = DateTime(nowLaPaz.year, nowLaPaz.month, nowLaPaz.day);
    final initialStart = state.customStart ?? lastDate;
    final initialEnd = state.customEnd ?? initialStart;

    final picked = await showDateRangePicker(
      context: context,
      firstDate: firstDate,
      lastDate: lastDate,
      initialDateRange: DateTimeRange(start: initialStart, end: initialEnd),
      helpText: 'Seleccionar rango de fechas',
      confirmText: 'Aplicar',
      cancelText: 'Cancelar',
      builder: (context, child) {
        return Theme(
          data: Theme.of(context).copyWith(
            colorScheme: Theme.of(context).colorScheme.copyWith(
                  primary: AppColors.primary,
                  onPrimary: AppColors.primaryForeground,
                  surface: AppColors.surface,
                  onSurface: AppColors.foreground,
                ),
          ),
          child: child!,
        );
      },
    );

    if (picked != null && mounted) {
      await ref.read(rideHistoryControllerProvider.notifier).setFilter(
            HistoryPeriodFilter.custom,
            customStart: picked.start,
            customEnd: picked.end,
          );
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(rideHistoryControllerProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Historial'),
        actions: [
          IconButton(
            tooltip: 'Actualizar historial',
            icon: const Icon(Icons.refresh),
            onPressed: state.isLoading
                ? null
                : () =>
                    ref.read(rideHistoryControllerProvider.notifier).refresh(),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            _FilterBar(
              selectedFilter: state.filter,
              customStart: state.customStart,
              customEnd: state.customEnd,
              onSelectFilter: (filter) {
                if (filter == HistoryPeriodFilter.custom) {
                  _pickCustomRange(state);
                } else {
                  ref
                      .read(rideHistoryControllerProvider.notifier)
                      .setFilter(filter);
                }
              },
            ),
            Expanded(
              child: RefreshIndicator(
                color: AppColors.primary,
                backgroundColor: AppColors.surface,
                onRefresh: () =>
                    ref.read(rideHistoryControllerProvider.notifier).refresh(),
                child: _buildBody(state),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildBody(RideHistoryState state) {
    if (state.isLoading && state.items.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(24),
        children: const [
          SizedBox(height: 80),
          Center(child: CircularProgressIndicator()),
          SizedBox(height: 16),
          Center(
            child: Text(
              'Cargando carreras finalizadas...',
              style: AppTextStyles.bodyMuted,
            ),
          ),
        ],
      );
    }

    if (state.errorMessage != null && state.items.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          OperationalBanner(
            title: 'No se pudo cargar el historial',
            message: state.errorMessage!,
            tone: StatusTone.destructive,
          ),
          const SizedBox(height: 14),
          PrimaryActionButton(
            label: 'Reintentar',
            icon: Icons.refresh,
            onPressed: () =>
                ref.read(rideHistoryControllerProvider.notifier).refresh(),
          ),
        ],
      );
    }

    if (state.items.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 32),
              child: Column(
                children: [
                  Icon(
                    Icons.history_toggle_off_rounded,
                    size: 42,
                    color: AppColors.mutedForeground.withValues(alpha: 0.8),
                  ),
                  const SizedBox(height: 12),
                  const Text(
                    'Sin carreras finalizadas',
                    style: AppTextStyles.cardTitle,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 6),
                  const Text(
                    'No registras carreras completadas en este período.',
                    style: AppTextStyles.bodyMuted,
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
        ],
      );
    }

    final itemCount =
        state.items.length + (state.hasMore || state.errorMessage != null ? 1 : 0);

    return ListView.separated(
      controller: _scrollController,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
      itemCount: itemCount,
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (context, index) {
        if (index < state.items.length) {
          final ride = state.items[index];
          return _HistoryRideCard(
            ride: ride,
            onTap: () => context.push('/rides/${ride.id}'),
          );
        }

        if (state.errorMessage != null) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              OperationalBanner(
                title: 'Error al cargar más carreras',
                message: state.errorMessage!,
                tone: StatusTone.destructive,
              ),
              const SizedBox(height: 10),
              SecondaryActionButton(
                label: 'Reintentar',
                icon: Icons.refresh,
                onPressed: () =>
                    ref.read(rideHistoryControllerProvider.notifier).loadMore(),
              ),
            ],
          );
        }

        if (state.isLoadingMore) {
          return const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Center(child: CircularProgressIndicator()),
          );
        }

        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: SecondaryActionButton(
            label: 'Cargar más carreras',
            icon: Icons.expand_more,
            onPressed: () =>
                ref.read(rideHistoryControllerProvider.notifier).loadMore(),
          ),
        );
      },
    );
  }
}

class _FilterBar extends StatelessWidget {
  const _FilterBar({
    required this.selectedFilter,
    required this.customStart,
    required this.customEnd,
    required this.onSelectFilter,
  });

  final HistoryPeriodFilter selectedFilter;
  final DateTime? customStart;
  final DateTime? customEnd;
  final ValueChanged<HistoryPeriodFilter> onSelectFilter;

  String _labelFor(HistoryPeriodFilter f) {
    if (f == HistoryPeriodFilter.custom &&
        selectedFilter == HistoryPeriodFilter.custom &&
        customStart != null &&
        customEnd != null) {
      String fmt(DateTime d) =>
          '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}';
      return '${fmt(customStart!)} - ${fmt(customEnd!)}';
    }
    return f.label;
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: const BoxDecoration(
        color: AppColors.surface,
        border: Border(
          bottom: BorderSide(color: AppColors.border, width: 1),
        ),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: HistoryPeriodFilter.values.map((filter) {
            final selected = filter == selectedFilter;
            return Padding(
              padding: const EdgeInsets.only(right: 8),
              child: ChoiceChip(
                label: Text(_labelFor(filter)),
                selected: selected,
                onSelected: (_) => onSelectFilter(filter),
                selectedColor: AppColors.primary,
                checkmarkColor: AppColors.primaryForeground,
                backgroundColor: AppColors.background,
                side: BorderSide(
                  color: selected ? AppColors.primary : AppColors.border,
                ),
                labelStyle: AppTextStyles.bodyMuted.copyWith(
                  fontSize: 13,
                  fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  color: selected
                      ? AppColors.primaryForeground
                      : AppColors.secondaryForeground,
                ),
              ),
            );
          }).toList(growable: false),
        ),
      ),
    );
  }
}

class _HistoryRideCard extends StatelessWidget {
  const _HistoryRideCard({
    required this.ride,
    required this.onTap,
  });

  final DriverRideSummary ride;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final codeText = (ride.rideCode != null && ride.rideCode!.isNotEmpty)
        ? ride.rideCode!
        : ride.id;
    final dateText = HistoryDateRange.formatLaPazDateTime(ride.createdAt);
    final fareText = ride.totalFare != null
        ? 'Bs. ${ride.totalFare!.toStringAsFixed(2)}'
        : 'Bs. -';
    final paymentText = (ride.paymentMethod != null &&
            ride.paymentMethod!.trim().isNotEmpty)
        ? ride.paymentMethod!
        : 'Sin método';

    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      codeText,
                      style: AppTextStyles.monoCode,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const SizedBox(width: 8),
                  StatusBadge.forRideStatus(ride.status),
                ],
              ),
              const SizedBox(height: 6),
              Text(dateText, style: AppTextStyles.bodyMuted),
              const SizedBox(height: 10),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Padding(
                    padding: EdgeInsets.only(top: 4),
                    child: Icon(
                      Icons.circle,
                      size: 8,
                      color: AppColors.success,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      ride.pickupAddress,
                      style: AppTextStyles.body,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Padding(
                    padding: EdgeInsets.only(top: 4),
                    child: Icon(
                      Icons.circle,
                      size: 8,
                      color: AppColors.destructive,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      ride.destinationAddress,
                      style: AppTextStyles.body,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              const Divider(),
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  StatusBadge(
                    label: paymentText.toUpperCase(),
                    tone: paymentText.toLowerCase() == 'ticket'
                        ? StatusTone.info
                        : StatusTone.neutral,
                  ),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        fareText,
                        style: AppTextStyles.cardTitle.copyWith(
                          color: AppColors.primary,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(width: 4),
                      const Icon(
                        Icons.chevron_right,
                        size: 20,
                        color: AppColors.mutedForeground,
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
