import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';
import '../../history/domain/history_date_range.dart';
import '../application/driver_balance_controller.dart';
import '../domain/driver_balance_models.dart';

/// Pantalla Mi Balance (`FASE 04 — ETAPA 8`).
/// Fuente de verdad: `get_driver_cash_summary('all', true)` + `driver_settlements`
/// + `driver_settlement_items` bajo demanda. Cero cálculos financieros en Dart.
class DriverBalanceScreen extends ConsumerStatefulWidget {
  const DriverBalanceScreen({super.key});

  @override
  ConsumerState<DriverBalanceScreen> createState() =>
      _DriverBalanceScreenState();
}

class _DriverBalanceScreenState extends ConsumerState<DriverBalanceScreen> {
  final ScrollController _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ref.read(driverBalanceControllerProvider.notifier).loadInitial();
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
      ref.read(driverBalanceControllerProvider.notifier).loadMore();
    }
  }

  void _openSettlementDetail(DriverSettlementSummary settlement) {
    ref
        .read(driverBalanceControllerProvider.notifier)
        .loadSettlementDetail(settlement.id);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        side: BorderSide(color: AppColors.border),
      ),
      builder: (_) => _SettlementDetailSheet(settlement: settlement),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(driverBalanceControllerProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Mi Balance'),
        actions: [
          IconButton(
            tooltip: 'Actualizar balance',
            icon: const Icon(Icons.refresh),
            onPressed: state.isLoading
                ? null
                : () =>
                    ref.read(driverBalanceControllerProvider.notifier).refresh(),
          ),
          IconButton(
            tooltip: 'Cerrar sesión',
            icon: const Icon(Icons.logout),
            onPressed: () =>
                ref.read(authControllerProvider.notifier).signOut(),
          ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          color: AppColors.primary,
          backgroundColor: AppColors.surface,
          onRefresh: () =>
              ref.read(driverBalanceControllerProvider.notifier).refresh(),
          child: _buildBody(state),
        ),
      ),
    );
  }

  Widget _buildBody(DriverBalanceState state) {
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
              'Cargando tu balance financiero...',
              style: AppTextStyles.bodyMuted,
            ),
          ),
        ],
      );
    }

    if (state.errorMessage != null && !state.hasLoadedOnce) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          OperationalBanner(
            title: 'No se pudo cargar el balance',
            message: state.errorMessage!,
            tone: StatusTone.destructive,
          ),
          const SizedBox(height: 14),
          PrimaryActionButton(
            label: 'Reintentar',
            icon: Icons.refresh,
            onPressed: () =>
                ref.read(driverBalanceControllerProvider.notifier).refresh(),
          ),
        ],
      );
    }

    final filtered = state.filteredSettlements;

    return ListView(
      controller: _scrollController,
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
      children: [
        if (state.errorMessage != null) ...[
          OperationalBanner(
            title: 'Error al actualizar',
            message: state.errorMessage!,
            tone: StatusTone.destructive,
          ),
          const SizedBox(height: 12),
        ],
        if (state.summary != null)
          _PendingSummaryCard(
            summary: state.summary!,
            onOpenTickets: () => context.push('/tickets'),
          ),
        const SizedBox(height: 20),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            const Text(
              'HISTORIAL DE LIQUIDACIONES',
              style: AppTextStyles.labelUppercase,
            ),
            if (state.settlements.isNotEmpty)
              Text(
                '${filtered.length} mostradas',
                style: AppTextStyles.bodyMuted,
              ),
          ],
        ),
        const SizedBox(height: 10),
        _SettlementFilterRow(
          selected: state.filter,
          onSelected: (f) =>
              ref.read(driverBalanceControllerProvider.notifier).setFilter(f),
        ),
        const SizedBox(height: 12),
        if (filtered.isEmpty)
          Card(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
              child: Column(
                children: [
                  Icon(
                    Icons.receipt_long_outlined,
                    size: 38,
                    color: AppColors.mutedForeground.withValues(alpha: 0.8),
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'Sin liquidaciones registradas',
                    style: AppTextStyles.cardTitle,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Tus cierres de liquidación aparecerán aquí cuando Central los genere.',
                    style: AppTextStyles.bodyMuted,
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          )
        else ...[
          for (final st in filtered) ...[
            _SettlementCard(
              settlement: st,
              onTap: () => _openSettlementDetail(st),
            ),
            const SizedBox(height: 10),
          ],
        ],
        if (state.paginationErrorMessage != null) ...[
          OperationalBanner(
            title: 'Error al cargar más liquidaciones',
            message: state.paginationErrorMessage!,
            tone: StatusTone.destructive,
          ),
          const SizedBox(height: 10),
          SecondaryActionButton(
            label: 'Reintentar',
            icon: Icons.refresh,
            onPressed: () =>
                ref.read(driverBalanceControllerProvider.notifier).loadMore(),
          ),
        ] else if (state.isLoadingMore) ...[
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Center(child: CircularProgressIndicator()),
          ),
        ] else if (state.hasMore) ...[
          SecondaryActionButton(
            label: 'Cargar más liquidaciones',
            icon: Icons.expand_more,
            onPressed: () =>
                ref.read(driverBalanceControllerProvider.notifier).loadMore(),
          ),
        ],
      ],
    );
  }
}

class _PendingSummaryCard extends StatelessWidget {
  const _PendingSummaryCard({
    required this.summary,
    required this.onOpenTickets,
  });

  final DriverCashSummary summary;
  final VoidCallback onOpenTickets;

  @override
  Widget build(BuildContext context) {
    final (headline, toneColor, badgeTone) = switch (summary.resultType) {
      BalanceResultType.motojatPaga => (
          'MotoJAT te paga',
          AppColors.success,
          StatusTone.success,
        ),
      BalanceResultType.motoqueroRinde => (
          'Debes rendir',
          AppColors.warning,
          StatusTone.warning,
        ),
      BalanceResultType.conciliado => (
          'Caja al día',
          AppColors.info,
          StatusTone.info,
        ),
    };

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Expanded(
                  child: Text(
                    'BALANCE PENDIENTE DE LIQUIDAR',
                    style: AppTextStyles.labelUppercase,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 8),
                StatusBadge(
                  label:
                      '${summary.totalRides} ${summary.totalRides == 1 ? 'CARRERA' : 'CARRERAS'}',
                  tone: badgeTone,
                ),
              ],
            ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: AppColors.background,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: toneColor.withValues(alpha: 0.45),
                ),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          headline,
                          style: AppTextStyles.cardTitle.copyWith(
                            color: toneColor,
                          ),
                        ),
                        const SizedBox(height: 2),
                        const Text(
                          'Saldo neto calculado en backend (80/20)',
                          style: AppTextStyles.bodyMuted,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    'Bs. ${summary.resultAmount.toStringAsFixed(2)}',
                    style: AppTextStyles.displayTitle.copyWith(
                      fontSize: 22,
                      color: toneColor,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            _MetricRow(
              label: 'Total generado (Bruto)',
              value: 'Bs. ${summary.grossAmount.toStringAsFixed(2)}',
              bold: true,
            ),
            const SizedBox(height: 6),
            _MetricRow(
              label: 'Tu participación (80%)',
              value: 'Bs. ${summary.driverShare80.toStringAsFixed(2)}',
              valueColor: AppColors.successText,
            ),
            const SizedBox(height: 6),
            _MetricRow(
              label: 'Comisión MotoJAT (20%)',
              value: 'Bs. ${summary.centralShare20.toStringAsFixed(2)}',
            ),
            const SizedBox(height: 10),
            const Divider(),
            const SizedBox(height: 10),
            _MetricRow(
              label: 'Efectivo cobrado',
              value: 'Bs. ${summary.cashAmount.toStringAsFixed(2)}',
            ),
            const SizedBox(height: 6),
            _MetricRow(
              label: 'QR cobrado',
              value: 'Bs. ${summary.qrAmount.toStringAsFixed(2)}',
            ),
            const SizedBox(height: 6),
            _MetricRow(
              label: 'Tickets pendientes',
              value: 'Bs. ${summary.ticketPendingAmount.toStringAsFixed(2)}',
              valueColor: AppColors.infoText,
            ),
            const SizedBox(height: 14),
            SecondaryActionButton(
              label: 'Mis Tickets',
              icon: Icons.confirmation_number_outlined,
              onPressed: onOpenTickets,
            ),
          ],
        ),
      ),
    );
  }
}

class _MetricRow extends StatelessWidget {
  const _MetricRow({
    required this.label,
    required this.value,
    this.bold = false,
    this.valueColor,
  });

  final String label;
  final String value;
  final bool bold;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Expanded(
          child: Text(
            label,
            style: bold ? AppTextStyles.bodyMedium : AppTextStyles.bodyMuted,
          ),
        ),
        Text(
          value,
          style: (bold ? AppTextStyles.bodyMedium : AppTextStyles.body).copyWith(
            fontWeight: bold ? FontWeight.w700 : FontWeight.w600,
            color: valueColor ?? AppColors.foreground,
          ),
        ),
      ],
    );
  }
}

class _SettlementFilterRow extends StatelessWidget {
  const _SettlementFilterRow({
    required this.selected,
    required this.onSelected,
  });

  final SettlementFilter selected;
  final ValueChanged<SettlementFilter> onSelected;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: SettlementFilter.values.map((f) {
        final isSelected = f == selected;
        return Padding(
          padding: const EdgeInsets.only(right: 8),
          child: ChoiceChip(
            label: Text(f.label),
            selected: isSelected,
            onSelected: (_) => onSelected(f),
            selectedColor: AppColors.primary,
            checkmarkColor: AppColors.primaryForeground,
            backgroundColor: AppColors.surface,
            side: BorderSide(
              color: isSelected ? AppColors.primary : AppColors.border,
            ),
            labelStyle: AppTextStyles.bodyMuted.copyWith(
              fontSize: 13,
              fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
              color: isSelected
                  ? AppColors.primaryForeground
                  : AppColors.secondaryForeground,
            ),
          ),
        );
      }).toList(growable: false),
    );
  }
}

StatusBadge _settlementBadge(DriverSettlementSummary st) {
  if (st.isVoided) {
    return const StatusBadge(label: 'ANULADO', tone: StatusTone.destructive);
  }
  if (st.isDraft) {
    return const StatusBadge(label: 'BORRADOR', tone: StatusTone.info);
  }
  if (st.paymentStatus == 'not_applicable' ||
      st.resultType == BalanceResultType.conciliado) {
    return const StatusBadge(label: 'CONCILIADO', tone: StatusTone.info);
  }
  if (st.paymentStatus == 'paid') {
    return const StatusBadge(label: 'PAGADO', tone: StatusTone.success);
  }
  if (st.paymentStatus == 'rendition_received') {
    return const StatusBadge(
      label: 'RENDICIÓN RECIBIDA',
      tone: StatusTone.success,
    );
  }
  if (st.paymentStatus == 'pending_rendition') {
    return const StatusBadge(
      label: 'RENDICIÓN PENDIENTE',
      tone: StatusTone.destructive,
    );
  }
  return const StatusBadge(
    label: 'PENDIENTE DE PAGO',
    tone: StatusTone.warning,
  );
}

class _SettlementCard extends StatelessWidget {
  const _SettlementCard({
    required this.settlement,
    required this.onTap,
  });

  final DriverSettlementSummary settlement;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final dateText = HistoryDateRange.formatLaPazDateTime(
      settlement.createdAt ?? settlement.cutoffAt,
    );
    final netAbs = settlement.finalNetBalance.abs().toStringAsFixed(2);
    final netLabel = switch (settlement.resultType) {
      BalanceResultType.motojatPaga => 'MotoJAT paga: Bs. $netAbs',
      BalanceResultType.motoqueroRinde => 'Rinde: Bs. $netAbs',
      BalanceResultType.conciliado => 'Conciliado: Bs. 0.00',
    };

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
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      dateText,
                      style: AppTextStyles.cardTitle,
                    ),
                  ),
                  const SizedBox(width: 8),
                  _settlementBadge(settlement),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                '${settlement.totalRides} ${settlement.totalRides == 1 ? 'carrera' : 'carreras'} • Bruto: Bs. ${settlement.grossAmount.toStringAsFixed(2)}',
                style: AppTextStyles.bodyMuted,
              ),
              if (settlement.renditionReference != null &&
                  settlement.renditionReference!.trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  'Ref.: ${settlement.renditionReference}',
                  style: AppTextStyles.bodyMuted,
                ),
              ],
              if (settlement.isVoided &&
                  settlement.voidReason != null &&
                  settlement.voidReason!.trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  'Motivo anulación: ${settlement.voidReason}',
                  style: AppTextStyles.bodyMuted.copyWith(
                    color: AppColors.destructiveText,
                  ),
                ),
              ],
              const SizedBox(height: 10),
              const Divider(),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      netLabel,
                      style: AppTextStyles.bodyMedium.copyWith(
                        color: AppColors.primary,
                        fontWeight: FontWeight.w700,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const SizedBox(width: 8),
                  const Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text('Ver detalle', style: AppTextStyles.bodyMuted),
                      SizedBox(width: 2),
                      Icon(
                        Icons.chevron_right,
                        size: 18,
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

class _SettlementDetailSheet extends ConsumerWidget {
  const _SettlementDetailSheet({required this.settlement});

  final DriverSettlementSummary settlement;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(driverBalanceControllerProvider);
    final items = state.itemsCache[settlement.id];
    final isLoading = state.loadingDetailId == settlement.id;
    final error = state.detailErrorMessage;

    return DraggableScrollableSheet(
      initialChildSize: 0.72,
      minChildSize: 0.45,
      maxChildSize: 0.92,
      expand: false,
      builder: (context, scrollController) {
        return Column(
          children: [
            const SizedBox(height: 10),
            Container(
              width: 40,
              height: 4,
              decoration: BoxDecoration(
                color: AppColors.border,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
              child: Row(
                children: [
                  const Expanded(
                    child: Text(
                      'Detalle de Liquidación',
                      style: AppTextStyles.sectionTitle,
                    ),
                  ),
                  _settlementBadge(settlement),
                  IconButton(
                    icon: const Icon(Icons.close),
                    onPressed: () => Navigator.of(context).pop(),
                  ),
                ],
              ),
            ),
            const Divider(),
            Expanded(
              child: ListView(
                controller: scrollController,
                padding: const EdgeInsets.all(16),
                children: [
                  Card(
                    color: AppColors.background,
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        children: [
                          _MetricRow(
                            label: 'Bruto',
                            value: 'Bs. ${settlement.grossAmount.toStringAsFixed(2)}',
                          ),
                          const SizedBox(height: 6),
                          _MetricRow(
                            label: 'Tu participación (80%)',
                            value:
                                'Bs. ${settlement.driverBaseShare.toStringAsFixed(2)}',
                            valueColor: AppColors.successText,
                          ),
                          const SizedBox(height: 6),
                          _MetricRow(
                            label: 'Efectivo / QR',
                            value:
                                'Bs. ${settlement.cashCollected.toStringAsFixed(2)} / Bs. ${settlement.qrCollected.toStringAsFixed(2)}',
                          ),
                          const SizedBox(height: 6),
                          _MetricRow(
                            label: 'Tickets incluidos',
                            value:
                                'Bs. ${settlement.ticketCollected.toStringAsFixed(2)}',
                          ),
                          if (settlement.bonusAmount > 0) ...[
                            const SizedBox(height: 6),
                            _MetricRow(
                              label: 'Bono',
                              value:
                                  '+ Bs. ${settlement.bonusAmount.toStringAsFixed(2)}',
                              valueColor: AppColors.successText,
                            ),
                          ],
                          if (settlement.discountAmount > 0) ...[
                            const SizedBox(height: 6),
                            _MetricRow(
                              label: settlement.discountReason != null
                                  ? 'Descuento (${settlement.discountReason})'
                                  : 'Descuento',
                              value:
                                  '- Bs. ${settlement.discountAmount.toStringAsFixed(2)}',
                              valueColor: AppColors.destructiveText,
                            ),
                          ],
                          const SizedBox(height: 8),
                          const Divider(),
                          const SizedBox(height: 8),
                          _MetricRow(
                            label: 'Saldo neto final',
                            value:
                                'Bs. ${settlement.finalNetBalance.abs().toStringAsFixed(2)}',
                            bold: true,
                            valueColor: AppColors.primary,
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'CARRERAS INCLUIDAS',
                    style: AppTextStyles.labelUppercase,
                  ),
                  const SizedBox(height: 10),
                  if (isLoading)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 24),
                      child: Center(child: CircularProgressIndicator()),
                    )
                  else if (error != null && items == null) ...[
                    OperationalBanner(
                      title: 'No se pudo cargar el detalle',
                      message: error,
                      tone: StatusTone.destructive,
                    ),
                    const SizedBox(height: 10),
                    SecondaryActionButton(
                      label: 'Reintentar',
                      icon: Icons.refresh,
                      onPressed: () => ref
                          .read(driverBalanceControllerProvider.notifier)
                          .loadSettlementDetail(
                            settlement.id,
                            forceReload: true,
                          ),
                    ),
                  ] else if (items == null || items.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 20),
                      child: Center(
                        child: Text(
                          'Sin carreras detalladas en esta liquidación.',
                          style: AppTextStyles.bodyMuted,
                        ),
                      ),
                    )
                  else
                    for (final item in items) ...[
                      Card(
                        color: AppColors.background,
                        child: Padding(
                          padding: const EdgeInsets.all(12),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      item.rideCode ?? item.rideId,
                                      style: AppTextStyles.monoCode,
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      '${item.paymentMethodSnapshot} • Bruto: Bs. ${item.fareAmountSnapshot.toStringAsFixed(2)}',
                                      style: AppTextStyles.bodyMuted,
                                    ),
                                    if (item.isVoided)
                                      Text(
                                        'Ítem anulado',
                                        style: AppTextStyles.bodyMuted.copyWith(
                                          color: AppColors.destructiveText,
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                              Text(
                                'Bs. ${item.driverShareSnapshot.toStringAsFixed(2)}',
                                style: AppTextStyles.cardTitle.copyWith(
                                  color: AppColors.successText,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 8),
                    ],
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}
