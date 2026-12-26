import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../application/corporate_active_rides_sync_controller.dart';
import '../application/corporate_rides_controller.dart';
import '../domain/corporate_ride_models.dart';

class CorporateRidesListScreen extends ConsumerStatefulWidget {
  const CorporateRidesListScreen({super.key});

  @override
  ConsumerState<CorporateRidesListScreen> createState() =>
      _CorporateRidesListScreenState();
}

class _CorporateRidesListScreenState
    extends ConsumerState<CorporateRidesListScreen> {
  static const _filters = [
    ('all', 'Todas'),
    ('active', 'Activas'),
    ('completed', 'Completadas'),
    ('cancelled', 'Canceladas'),
  ];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(ref.read(corporateRidesProvider.notifier).refresh());
    });
  }

  @override
  Widget build(BuildContext context) {
    final ridesState = ref.watch(corporateRidesProvider);
    final syncState = ref.watch(corporateActiveRidesSyncProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        title: const Text('Mis carreras', style: AppTextStyles.sectionTitle),
        actions: [
          if (syncState.isPollingActive)
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: Chip(
                label: Text(
                  syncState.isSyncing ? 'Sincronizando' : 'En vivo',
                  style: AppTextStyles.bodyMuted.copyWith(
                    fontSize: 12,
                    color: AppColors.successText,
                  ),
                ),
                backgroundColor: AppColors.success.withValues(alpha: 0.15),
                side: BorderSide(
                  color: AppColors.success.withValues(alpha: 0.4),
                ),
              ),
            ),
        ],
      ),
      body: Column(
        children: [
          Container(
            color: AppColors.surface,
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: _filters.map((entry) {
                  final (key, label) = entry;
                  final selected = ridesState.statusFilter == key;
                  return Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(label),
                      selected: selected,
                      selectedColor: AppColors.primary.withValues(alpha: 0.2),
                      onSelected: (_) => ref
                          .read(corporateRidesProvider.notifier)
                          .setStatusFilter(key),
                    ),
                  );
                }).toList(),
              ),
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () =>
                  ref.read(corporateRidesProvider.notifier).refresh(),
              child: _buildBody(context, ridesState),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBody(BuildContext context, CorporateRidesState state) {
    if (state.isLoading && state.rides.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }

    if (state.errorMessage != null && state.rides.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(24),
        children: [
          Text(
            state.errorMessage!,
            style: AppTextStyles.body.copyWith(color: AppColors.destructiveText),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 12),
          Center(
            child: ElevatedButton(
              onPressed: () =>
                  ref.read(corporateRidesProvider.notifier).refresh(),
              child: const Text('Reintentar'),
            ),
          ),
        ],
      );
    }

    if (state.rides.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(32),
        children: [
          const Icon(
            Icons.local_shipping_outlined,
            size: 48,
            color: AppColors.mutedForeground,
          ),
          const SizedBox(height: 12),
          Text(
            'Aún no tienes carreras en esta categoría.',
            style: AppTextStyles.body.copyWith(
              color: AppColors.mutedForeground,
            ),
            textAlign: TextAlign.center,
          ),
        ],
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.all(16),
      itemCount: state.rides.length + (state.hasMore ? 1 : 0),
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (context, index) {
        if (index >= state.rides.length) {
          return Center(
            child: state.isLoadingMore
                ? const Padding(
                    padding: EdgeInsets.all(12),
                    child: CircularProgressIndicator(),
                  )
                : OutlinedButton(
                    onPressed: () =>
                        ref.read(corporateRidesProvider.notifier).loadMore(),
                    child: const Text('Cargar más'),
                  ),
          );
        }
        final ride = state.rides[index];
        return _CorporateRideCard(
          ride: ride,
          onTap: () => context.push('/company/rides/${ride.id}'),
        );
      },
    );
  }
}

class _CorporateRideCard extends StatelessWidget {
  const _CorporateRideCard({
    required this.ride,
    required this.onTap,
  });

  final CorporateRide ride;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final isQuoted = ride.effectiveFareStatus == 'quoted' ||
        (ride.activeQuote?.isPending ?? false);
    final isPendingQuote =
        ride.effectiveFareStatus == 'pending_confirmation';

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: isQuoted ? AppColors.primary : AppColors.border,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Text(
                  ride.rideCode,
                  style: AppTextStyles.cardTitle.copyWith(
                    fontFamily: AppTextStyles.monoFamily,
                  ),
                ),
                const Spacer(),
                _StatusPill(status: ride.status),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              'Origen: ${ride.pickupAddress}',
              style: AppTextStyles.bodyMuted.copyWith(
                fontSize: 12,
                color: AppColors.secondaryForeground,
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 2),
            Text(
              'Destino: ${ride.destinationAddress}',
              style: AppTextStyles.bodyMedium,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                if (isQuoted)
                  Text(
                    'Cotización lista: Bs. ${(ride.activeQuote?.proposedFare ?? ride.totalFare).toStringAsFixed(2)}',
                    style: AppTextStyles.bodyMedium.copyWith(
                      color: AppColors.primary,
                      fontWeight: FontWeight.w700,
                    ),
                  )
                else if (isPendingQuote)
                  Text(
                    'Esperando cotización de Central',
                    style: AppTextStyles.bodyMuted.copyWith(
                      fontSize: 12,
                      color: AppColors.warningText,
                    ),
                  )
                else
                  Text(
                    'Bs. ${ride.totalFare.toStringAsFixed(2)} · ${ride.paymentMethod}',
                    style: AppTextStyles.bodyMedium.copyWith(
                      fontFamily: AppTextStyles.monoFamily,
                      color: AppColors.foreground,
                    ),
                  ),
                const Spacer(),
                if (ride.driver != null)
                  Text(
                    'Móvil ${ride.driver!.movilNumber}',
                    style: AppTextStyles.bodyMuted.copyWith(
                      fontSize: 12,
                      color: AppColors.infoText,
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.status});

  final String status;

  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (status) {
      'pending' => ('Pendiente', AppColors.warning),
      'assigned' => ('Asignada', AppColors.info),
      'picked_up' || 'in_progress' => ('En curso', AppColors.onTheWay),
      'completed' => ('Completada', AppColors.success),
      'cancelled' || 'rejected' => ('Cancelada', AppColors.destructive),
      _ => (status, AppColors.neutral),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.16),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: 0.45)),
      ),
      child: Text(
        label,
        style: AppTextStyles.bodyMuted.copyWith(
          fontSize: 12,
          color: color,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}
