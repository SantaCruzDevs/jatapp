import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';
import '../../rides/application/driver_rides_controller.dart';
import '../../rides/data/ride_realtime_service.dart';
import '../../rides/data/supabase_ride_repository.dart';
import '../application/driver_availability_controller.dart';

/// Pantalla principal autenticada del conductor (`D-056` / `FASE 03 BLOQUE 4`).
/// Muestra la cola activa de carreras en modo estrictamente de solo lectura,
/// sincronizada mediante Supabase Realtime y resincronización automática.
class DriverHomeScreen extends ConsumerWidget {
  const DriverHomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authState = ref.watch(authControllerProvider);
    final env = ref.watch(envConfigProvider);
    final ridesState = ref.watch(driverRidesControllerProvider);
    final availabilityState = ref.watch(driverAvailabilityControllerProvider);
    final profile = authState.session?.profile;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: AppColors.background,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: AppColors.primary.withValues(alpha: 0.6),
                ),
              ),
              child: const Icon(
                Icons.two_wheeler_rounded,
                size: 18,
                color: AppColors.primary,
              ),
            ),
            const SizedBox(width: 10),
            const Text('JATapp Mobile'),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Actualizar carreras',
            icon: const Icon(Icons.refresh),
            onPressed: () => ref
                .read(driverRidesControllerProvider.notifier)
                .syncNow(reason: 'manual'),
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
          onRefresh: () => ref
              .read(driverRidesControllerProvider.notifier)
              .syncNow(reason: 'pull_to_refresh'),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 46,
                            height: 46,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: AppColors.primary,
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: Text(
                              profile?.movilNumber != null
                                  ? '#${profile!.movilNumber}'
                                  : 'M',
                              style: AppTextStyles.monoCode.copyWith(
                                color: AppColors.primaryForeground,
                                fontSize: 15,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  profile?.fullName ?? 'Motoquero',
                                  style: AppTextStyles.cardTitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                const SizedBox(height: 6),
                                Wrap(
                                  spacing: 6,
                                  runSpacing: 6,
                                  children: [
                                    StatusBadge.forDriverStatus(
                                      availabilityState.status,
                                    ),
                                    if (!env.isProduction)
                                      StatusBadge(
                                        label:
                                            env.environment.name.toUpperCase(),
                                        tone: StatusTone.warning,
                                        compact: true,
                                      ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      const Divider(),
                      const SizedBox(height: 10),
                      Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                const Text(
                                  'DISPONIBILIDAD',
                                  style: AppTextStyles.labelUppercase,
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  availabilityState.isUpdating
                                      ? 'Actualizando estado...'
                                      : availabilityState.isAvailable
                                          ? 'Disponible para recibir carreras'
                                          : availabilityState.isOffline
                                              ? 'No estás recibiendo carreras'
                                              : availabilityState.isBusy
                                                  ? 'Tienes una carrera asignada o en curso'
                                                  : 'Cuenta dada de baja',
                                  style: AppTextStyles.bodyMuted.copyWith(
                                    color: availabilityState.isAvailable
                                        ? AppColors.successText
                                        : availabilityState.isBusy
                                            ? AppColors.onTheWayText
                                            : AppColors.mutedForeground,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          if (availabilityState.isUpdating) ...[
                            const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                            const SizedBox(width: 10),
                          ],
                          Switch(
                            key: const Key('driver_availability_switch'),
                            value: availabilityState.isAvailable,
                            activeThumbColor: AppColors.background,
                            activeTrackColor: AppColors.success,
                            inactiveThumbColor: AppColors.mutedForeground,
                            inactiveTrackColor: AppColors.background,
                            onChanged: (!availabilityState.canToggle ||
                                    availabilityState.isUpdating)
                                ? null
                                : (_) => ref
                                    .read(
                                      driverAvailabilityControllerProvider
                                          .notifier,
                                    )
                                    .toggleAvailability(),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              if (availabilityState.errorMessage != null) ...[
                const SizedBox(height: 10),
                OperationalBanner(
                  title: 'No se pudo actualizar disponibilidad',
                  message: availabilityState.errorMessage!,
                  tone: StatusTone.destructive,
                  actionLabel: availabilityState.isUpdating ? null : 'Reintentar',
                  onAction: availabilityState.isUpdating
                      ? null
                      : () => ref
                          .read(driverAvailabilityControllerProvider.notifier)
                          .retryLastChange(),
                ),
              ],
              const SizedBox(height: 10),
              _RealtimeStatusBanner(
                status: ridesState.connectionStatus,
                isSyncing: ridesState.isSyncing,
              ),
              if (ridesState.errorMessage != null) ...[
                const SizedBox(height: 10),
                OperationalBanner(
                  message: ridesState.errorMessage!,
                  tone: StatusTone.destructive,
                  actionLabel: 'Reintentar',
                  onAction: () => ref
                      .read(driverRidesControllerProvider.notifier)
                      .syncNow(reason: 'retry'),
                ),
              ],
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'Mis Carreras Asignadas',
                    style: AppTextStyles.sectionTitle,
                  ),
                  if (ridesState.rides.isNotEmpty)
                    StatusBadge(
                      label: '${ridesState.rides.length}',
                      tone: StatusTone.info,
                      compact: true,
                    ),
                ],
              ),
              const SizedBox(height: 10),
              if (ridesState.isInitialLoading && ridesState.rides.isEmpty)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 40),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (ridesState.rides.isEmpty)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(20),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              Icons.inbox_outlined,
                              color: AppColors.mutedForeground,
                              size: 20,
                            ),
                            SizedBox(width: 8),
                            Text(
                              'Sin carreras asignadas',
                              style: AppTextStyles.cardTitle,
                            ),
                          ],
                        ),
                        SizedBox(height: 8),
                        Text(
                          'Las carreras asignadas por la Central aparecerán aquí automáticamente.',
                          style: AppTextStyles.bodyMuted,
                        ),
                      ],
                    ),
                  ),
                )
              else
                ...ridesState.rides.map(
                  (ride) => _RideSummaryCard(
                    ride: ride,
                    onTap: () => context.go('/rides/${ride.id}'),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RealtimeStatusBanner extends StatelessWidget {
  const _RealtimeStatusBanner({
    required this.status,
    required this.isSyncing,
  });

  final RideRealtimeConnectionStatus status;
  final bool isSyncing;

  @override
  Widget build(BuildContext context) {
    final (label, color) = switch (status) {
      RideRealtimeConnectionStatus.subscribed => ('En vivo', AppColors.success),
      RideRealtimeConnectionStatus.connecting => (
          'Conectando en vivo...',
          AppColors.warning,
        ),
      RideRealtimeConnectionStatus.reconnecting => (
          'Reconectando...',
          AppColors.warning,
        ),
      RideRealtimeConnectionStatus.disconnected ||
      RideRealtimeConnectionStatus.error =>
        ('Sin conexión en vivo (respaldo activo)', AppColors.mutedForeground),
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(color: color, shape: BoxShape.circle),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              label,
              style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
            ),
          ),
          if (isSyncing)
            const SizedBox(
              width: 14,
              height: 14,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
        ],
      ),
    );
  }
}

class _RideSummaryCard extends StatelessWidget {
  const _RideSummaryCard({
    required this.ride,
    required this.onTap,
  });

  final DriverRideSummary ride;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final isInProgress = ride.status.toLowerCase() == 'ontheway';
    final codeText = (ride.rideCode != null && ride.rideCode!.isNotEmpty)
        ? ride.rideCode!
        : 'CARRERA';

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
          side: BorderSide(
            color: isInProgress ? AppColors.primary : AppColors.border,
            width: isInProgress ? 2 : 1,
          ),
        ),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(16),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(codeText, style: AppTextStyles.monoCode),
                    const SizedBox(width: 8),
                    StatusBadge.forRideStatus(ride.status),
                    const Spacer(),
                    const Icon(
                      Icons.chevron_right,
                      color: AppColors.mutedForeground,
                    ),
                  ],
                ),
                if (ride.surchargeStatus != null) ...[
                  const SizedBox(height: 8),
                  StatusBadge.forSurchargeStatus(ride.surchargeStatus!),
                ],
                const SizedBox(height: 12),
                _AddressLine(
                  dotColor: AppColors.success,
                  label: 'Origen',
                  address: ride.pickupAddress,
                ),
                const SizedBox(height: 8),
                _AddressLine(
                  dotColor: AppColors.destructive,
                  label: 'Destino',
                  address: ride.destinationAddress,
                ),
                if (ride.paymentMethod != null || ride.totalFare != null) ...[
                  const SizedBox(height: 12),
                  const Divider(),
                  const SizedBox(height: 10),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        ride.paymentMethod ?? 'Pago por definir',
                        style: AppTextStyles.bodyMuted,
                      ),
                      if (ride.totalFare != null)
                        Text(
                          'Bs. ${ride.totalFare!.toStringAsFixed(2)}',
                          style: AppTextStyles.monoFareCompact,
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _AddressLine extends StatelessWidget {
  const _AddressLine({
    required this.dotColor,
    required this.label,
    required this.address,
  });

  final Color dotColor;
  final String label;
  final String address;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text.rich(
            TextSpan(
              style: AppTextStyles.body,
              children: [
                TextSpan(
                  text: '$label: ',
                  style: AppTextStyles.bodyMuted.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                TextSpan(text: address),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
