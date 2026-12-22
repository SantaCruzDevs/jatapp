import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../history/domain/history_date_range.dart';
import '../application/driver_tickets_controller.dart';
import '../domain/driver_ticket_models.dart';

/// Pantalla Mis Tickets (`FASE 04 — ETAPA 7`), accesible desde Balance (`/tickets`).
class DriverTicketsScreen extends ConsumerStatefulWidget {
  const DriverTicketsScreen({super.key});

  @override
  ConsumerState<DriverTicketsScreen> createState() =>
      _DriverTicketsScreenState();
}

class _DriverTicketsScreenState extends ConsumerState<DriverTicketsScreen> {
  final ScrollController _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ref.read(driverTicketsControllerProvider.notifier).loadInitial();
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
      ref.read(driverTicketsControllerProvider.notifier).loadMore();
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(driverTicketsControllerProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Mis Tickets'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/balance');
            }
          },
        ),
        actions: [
          IconButton(
            tooltip: 'Actualizar tickets',
            icon: const Icon(Icons.refresh),
            onPressed: state.isLoading
                ? null
                : () => ref
                    .read(driverTicketsControllerProvider.notifier)
                    .refresh(),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            _PendingSummaryHeader(summary: state.summary),
            _TicketTabBar(
              selectedTab: state.selectedTab,
              pendingCount: state.pendingItems.length,
              settledCount: state.settledItems.length,
              hasLoaded: state.hasLoadedOnce,
              onSelectTab: (tab) => ref
                  .read(driverTicketsControllerProvider.notifier)
                  .setTab(tab),
            ),
            Expanded(
              child: RefreshIndicator(
                color: AppColors.primary,
                backgroundColor: AppColors.surface,
                onRefresh: () => ref
                    .read(driverTicketsControllerProvider.notifier)
                    .refresh(),
                child: _buildBody(state),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildBody(DriverTicketsState state) {
    if (state.isLoading && !state.hasLoadedOnce) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(24),
        children: const [
          SizedBox(height: 80),
          Center(child: CircularProgressIndicator()),
          SizedBox(height: 16),
          Center(
            child: Text(
              'Cargando tickets...',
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
            title: 'No se pudieron cargar los tickets',
            message: state.errorMessage!,
            tone: StatusTone.destructive,
          ),
          const SizedBox(height: 14),
          PrimaryActionButton(
            label: 'Reintentar',
            icon: Icons.refresh,
            onPressed: () =>
                ref.read(driverTicketsControllerProvider.notifier).refresh(),
          ),
        ],
      );
    }

    final visible = state.visibleItems;
    if (visible.isEmpty) {
      final isGeneralEmpty = state.items.isEmpty;
      final title = isGeneralEmpty
          ? 'Sin tickets registrados'
          : (state.selectedTab == TicketFilterTab.pending
              ? 'Sin tickets pendientes'
              : 'Sin tickets liquidados');
      final subtitle = isGeneralEmpty
          ? 'Tus carreras finalizadas con método Ticket aparecerán aquí.'
          : (state.selectedTab == TicketFilterTab.pending
              ? 'No tienes tickets pendientes de liquidación.'
              : 'Aún no registras tickets incluidos en una liquidación.');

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
                    Icons.confirmation_number_outlined,
                    size: 42,
                    color: AppColors.mutedForeground.withValues(alpha: 0.8),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    title,
                    style: AppTextStyles.cardTitle,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 6),
                  Text(
                    subtitle,
                    style: AppTextStyles.bodyMuted,
                    textAlign: TextAlign.center,
                  ),
                  if (!isGeneralEmpty && state.hasMore) ...[
                    const SizedBox(height: 16),
                    SecondaryActionButton(
                      label: state.isLoadingMore
                          ? 'Cargando...'
                          : 'Cargar más tickets',
                      icon: Icons.expand_more,
                      onPressed: state.isLoadingMore
                          ? null
                          : () => ref
                              .read(driverTicketsControllerProvider.notifier)
                              .loadMore(),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      );
    }

    final hasFooter = state.hasMore || state.paginationErrorMessage != null;
    final itemCount = visible.length + (hasFooter ? 1 : 0);

    return ListView.separated(
      controller: _scrollController,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
      itemCount: itemCount,
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (context, index) {
        if (index < visible.length) {
          final item = visible[index];
          return _TicketCard(
            item: item,
            onTap: () => context.push('/rides/${item.ride.id}'),
          );
        }

        if (state.paginationErrorMessage != null) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              OperationalBanner(
                title: 'Error al cargar más tickets',
                message: state.paginationErrorMessage!,
                tone: StatusTone.destructive,
              ),
              const SizedBox(height: 10),
              SecondaryActionButton(
                label: 'Reintentar',
                icon: Icons.refresh,
                onPressed: () => ref
                    .read(driverTicketsControllerProvider.notifier)
                    .loadMore(),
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
            label: 'Cargar más tickets',
            icon: Icons.expand_more,
            onPressed: () =>
                ref.read(driverTicketsControllerProvider.notifier).loadMore(),
          ),
        );
      },
    );
  }
}

class _PendingSummaryHeader extends StatelessWidget {
  const _PendingSummaryHeader({required this.summary});

  final DriverTicketSummary? summary;

  @override
  Widget build(BuildContext context) {
    final amountText = summary != null
        ? 'Bs. ${summary!.ticketPendingAmount.toStringAsFixed(2)}'
        : 'Bs. -';

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
      decoration: const BoxDecoration(
        color: AppColors.surface,
        border: Border(
          bottom: BorderSide(color: AppColors.border, width: 1),
        ),
      ),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.background,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: AppColors.primary.withValues(alpha: 0.35),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Expanded(
                  child: Text(
                    'TICKETS PENDIENTES DE LIQUIDACIÓN',
                    style: AppTextStyles.labelUppercase,
                  ),
                ),
                Text(
                  amountText,
                  style: AppTextStyles.sectionTitle.copyWith(
                    color: AppColors.primary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            const Text(
              'Importe bruto de tus carreras en Ticket aún no incluidas en una liquidación.',
              style: AppTextStyles.bodyMuted,
            ),
          ],
        ),
      ),
    );
  }
}

class _TicketTabBar extends StatelessWidget {
  const _TicketTabBar({
    required this.selectedTab,
    required this.pendingCount,
    required this.settledCount,
    required this.hasLoaded,
    required this.onSelectTab,
  });

  final TicketFilterTab selectedTab;
  final int pendingCount;
  final int settledCount;
  final bool hasLoaded;
  final ValueChanged<TicketFilterTab> onSelectTab;

  String _label(TicketFilterTab tab) {
    if (!hasLoaded) return tab.label;
    final count =
        tab == TicketFilterTab.pending ? pendingCount : settledCount;
    return '${tab.label} ($count)';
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
      child: Row(
        children: TicketFilterTab.values.map((tab) {
          final selected = tab == selectedTab;
          return Expanded(
            child: Padding(
              padding: EdgeInsets.only(
                right: tab == TicketFilterTab.pending ? 6 : 0,
                left: tab == TicketFilterTab.settled ? 6 : 0,
              ),
              child: ChoiceChip(
                label: SizedBox(
                  width: double.infinity,
                  child: Text(
                    _label(tab),
                    textAlign: TextAlign.center,
                  ),
                ),
                selected: selected,
                onSelected: (_) => onSelectTab(tab),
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
            ),
          );
        }).toList(growable: false),
      ),
    );
  }
}

class _TicketCard extends StatelessWidget {
  const _TicketCard({
    required this.item,
    required this.onTap,
  });

  final DriverTicketItem item;
  final VoidCallback onTap;

  StatusBadge _stageBadge(TicketSettlementStage stage) {
    switch (stage) {
      case TicketSettlementStage.pendingSettlement:
        return const StatusBadge(
          label: 'PENDIENTE DE LIQUIDACIÓN',
          tone: StatusTone.warning,
        );
      case TicketSettlementStage.inSettlementPendingPayment:
        return const StatusBadge(
          label: 'EN LIQUIDACIÓN (PAGO PENDIENTE)',
          tone: StatusTone.info,
        );
      case TicketSettlementStage.settledPaid:
        return const StatusBadge(
          label: 'LIQUIDADO / PAGADO',
          tone: StatusTone.success,
        );
      case TicketSettlementStage.unknown:
        return const StatusBadge(
          label: 'LIQUIDADO (POR CONFIRMAR)',
          tone: StatusTone.neutral,
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final ride = item.ride;
    final codeText = (ride.rideCode != null && ride.rideCode!.isNotEmpty)
        ? ride.rideCode!
        : ride.id;
    final dateText = HistoryDateRange.formatLaPazDateTime(ride.createdAt);
    final fareText = ride.totalFare != null
        ? 'Bs. ${ride.totalFare!.toStringAsFixed(2)}'
        : 'Bs. -';
    final settledDateIso = item.effectiveDateIso;
    final settledRef = item.effectiveReference;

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
                crossAxisAlignment: CrossAxisAlignment.start,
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
                  _stageBadge(item.stage),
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
              if (settledDateIso != null || settledRef != null) ...[
                const SizedBox(height: 10),
                if (settledDateIso != null)
                  Text(
                    'Liquidación / pago: ${HistoryDateRange.formatLaPazDateTime(settledDateIso)}',
                    style: AppTextStyles.bodyMuted,
                  ),
                if (settledRef != null)
                  Text(
                    'Ref.: $settledRef',
                    style: AppTextStyles.bodyMuted,
                  ),
              ],
              const SizedBox(height: 12),
              const Divider(),
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const StatusBadge(
                    label: 'TICKET',
                    tone: StatusTone.info,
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
