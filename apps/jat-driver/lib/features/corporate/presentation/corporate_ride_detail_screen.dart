import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../application/corporate_rides_controller.dart';
import '../domain/corporate_ride_models.dart';

class CorporateRideDetailScreen extends ConsumerStatefulWidget {
  const CorporateRideDetailScreen({
    super.key,
    required this.rideId,
  });

  final String rideId;

  @override
  ConsumerState<CorporateRideDetailScreen> createState() =>
      _CorporateRideDetailScreenState();
}

class _CorporateRideDetailScreenState
    extends ConsumerState<CorporateRideDetailScreen> {
  Timer? _countdownTimer;
  DateTime _now = DateTime.now().toUtc();

  @override
  void initState() {
    super.initState();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) {
        setState(() => _now = DateTime.now().toUtc());
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(
        ref.read(corporateRidesProvider.notifier).fetchRideDetail(widget.rideId),
      );
    });
  }

  @override
  void dispose() {
    _countdownTimer?.cancel();
    super.dispose();
  }

  Future<void> _confirmReject(CorporateRide ride, CorporateRideQuote quote) async {
    final reasonController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surfaceElevated,
        title: const Text('Rechazar cotización'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'Al rechazar esta cotización, la carrera será cancelada y se liberará cualquier reserva de motoquero.',
            ),
            const SizedBox(height: 12),
            TextField(
              controller: reasonController,
              decoration: const InputDecoration(
                labelText: 'Motivo (opcional)',
                hintText: 'Ej. Tarifa fuera de presupuesto',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Volver'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.destructive,
              foregroundColor: AppColors.foreground,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Confirmar rechazo'),
          ),
        ],
      ),
    );
    final reason = reasonController.text.trim();
    reasonController.dispose();

    if (confirmed != true || !mounted) return;
    await ref.read(corporateRidesProvider.notifier).respondToQuote(
          rideId: ride.id,
          quoteId: quote.id,
          decision: 'REJECT',
          reason: reason.isEmpty ? null : reason,
        );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(corporateRidesProvider);
    final ride = state.selectedRide?.id == widget.rideId
        ? state.selectedRide
        : null;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        title: Text(
          ride?.rideCode ?? 'Detalle de carrera',
          style: AppTextStyles.sectionTitle,
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh, color: AppColors.foreground),
            onPressed: () => ref
                .read(corporateRidesProvider.notifier)
                .fetchRideDetail(widget.rideId),
          ),
        ],
      ),
      body: _buildBody(context, state, ride),
    );
  }

  Widget _buildBody(
    BuildContext context,
    CorporateRidesState state,
    CorporateRide? ride,
  ) {
    if (state.isDetailLoading && ride == null) {
      return const Center(child: CircularProgressIndicator());
    }
    if (state.detailError != null && ride == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                state.detailError!,
                style: AppTextStyles.body.copyWith(
                  color: AppColors.destructiveText,
                ),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 12),
              ElevatedButton(
                onPressed: () => ref
                    .read(corporateRidesProvider.notifier)
                    .fetchRideDetail(widget.rideId),
                child: const Text('Reintentar'),
              ),
            ],
          ),
        ),
      );
    }
    if (ride == null) {
      return const Center(child: Text('Carrera no encontrada.'));
    }

    return RefreshIndicator(
      onRefresh: () => ref
          .read(corporateRidesProvider.notifier)
          .fetchRideDetail(widget.rideId),
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (state.quoteActionNotice != null) ...[
            _NoticeBox(
              text: state.quoteActionNotice!,
              color: AppColors.success,
            ),
            const SizedBox(height: 12),
          ],
          if (state.quoteActionError != null) ...[
            _NoticeBox(
              text: state.quoteActionError!,
              color: AppColors.destructive,
            ),
            const SizedBox(height: 12),
          ],
          _QuotationSection(
            ride: ride,
            now: _now,
            isResponding: state.isRespondingQuote,
            onAccept: (quote) =>
                ref.read(corporateRidesProvider.notifier).respondToQuote(
                      rideId: ride.id,
                      quoteId: quote.id,
                      decision: 'ACCEPT',
                    ),
            onReject: (quote) => _confirmReject(ride, quote),
          ),
          if (ride.activeReservation != null) ...[
            const SizedBox(height: 12),
            _ReservationCard(
              reservation: ride.activeReservation!,
              now: _now,
            ),
          ],
          const SizedBox(height: 12),
          _SectionCard(
            title: 'Ruta y envío',
            children: [
              _DetailRow('Estado', ride.status),
              _DetailRow('Estado tarifa', ride.effectiveFareStatus),
              _DetailRow('Origen', ride.pickupAddress),
              _DetailRow('Destino', ride.destinationAddress),
              if (ride.cargoDescription != null)
                _DetailRow('Carga', ride.cargoDescription!),
              if (ride.recipientName != null)
                _DetailRow('Destinatario', ride.recipientName!),
              if (ride.observations != null)
                _DetailRow('Observaciones', ride.observations!),
              _DetailRow('Pago', ride.paymentMethod),
              _DetailRow(
                'Tarifa total',
                ride.effectiveFareStatus == 'confirmed'
                    ? 'Bs. ${ride.totalFare.toStringAsFixed(2)}'
                    : 'Por confirmar',
              ),
              if (ride.cancellationReason != null)
                _DetailRow('Motivo cancelación', ride.cancellationReason!),
            ],
          ),
          if (ride.driver != null) ...[
            const SizedBox(height: 12),
            _SectionCard(
              title: 'Motoquero asignado',
              children: [
                _DetailRow('Nombre', ride.driver!.fullName),
                _DetailRow('Móvil', ride.driver!.movilNumber),
                if (ride.driver!.vehicleType != null)
                  _DetailRow('Vehículo', ride.driver!.vehicleType!),
                if (ride.driver!.vehiclePlate != null)
                  _DetailRow('Placa', ride.driver!.vehiclePlate!),
                if (ride.driver!.phone != null)
                  _DetailRow('Teléfono', ride.driver!.phone!),
              ],
            ),
          ],
          if (ride.hasDigitalTicket) ...[
            const SizedBox(height: 16),
            ElevatedButton.icon(
              onPressed: () =>
                  context.push('/company/rides/${ride.id}/ticket'),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.primary,
                foregroundColor: AppColors.primaryForeground,
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              icon: const Icon(Icons.receipt_long),
              label: const Text('Ver comprobante digital'),
            ),
          ],
        ],
      ),
    );
  }
}

class _QuotationSection extends StatelessWidget {
  const _QuotationSection({
    required this.ride,
    required this.now,
    required this.isResponding,
    required this.onAccept,
    required this.onReject,
  });

  final CorporateRide ride;
  final DateTime now;
  final bool isResponding;
  final void Function(CorporateRideQuote quote) onAccept;
  final void Function(CorporateRideQuote quote) onReject;

  @override
  Widget build(BuildContext context) {
    final quote = ride.activeQuote;
    if (quote == null) {
      if (ride.effectiveFareStatus == 'pending_confirmation') {
        return const _NoticeBox(
          text:
              'Solicitud en espera de cotización manual por parte de Central.',
          color: AppColors.warning,
        );
      }
      return const SizedBox.shrink();
    }

    final remaining = quote.expiresAt?.difference(now);
    final isExpired = quote.isExpired ||
        quote.quoteStatus == 'EXPIRED' ||
        (remaining != null && remaining <= Duration.zero);
    final canRespond = quote.isPending && !isExpired;

    String countdownText = '';
    if (remaining != null && remaining > Duration.zero) {
      final mins = remaining.inMinutes.toString().padLeft(2, '0');
      final secs = (remaining.inSeconds % 60).toString().padLeft(2, '0');
      countdownText = '$mins:$secs';
    }

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: canRespond ? AppColors.primary : AppColors.border,
          width: canRespond ? 1.5 : 1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.request_quote, color: AppColors.primary),
              const SizedBox(width: 8),
              const Text('Cotización de Central', style: AppTextStyles.cardTitle),
              const Spacer(),
              if (countdownText.isNotEmpty && canRespond)
                Text(
                  'Expira en $countdownText',
                  style: AppTextStyles.bodyMuted.copyWith(
                    fontSize: 12,
                    color: AppColors.warningText,
                    fontFamily: AppTextStyles.monoFamily,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            'Bs. ${quote.proposedFare.toStringAsFixed(2)}',
            style: AppTextStyles.displayTitle.copyWith(
              fontFamily: AppTextStyles.monoFamily,
              color: AppColors.primary,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            isExpired
                ? 'Esta cotización expiró.'
                : 'Estado: ${quote.quoteStatus}',
            style: AppTextStyles.bodyMuted.copyWith(
              fontSize: 12,
              color: isExpired
                  ? AppColors.destructiveText
                  : AppColors.secondaryForeground,
            ),
          ),
          if (canRespond) ...[
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: isResponding ? null : () => onReject(quote),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppColors.destructiveText,
                      side: const BorderSide(color: AppColors.destructive),
                    ),
                    child: const Text('Rechazar'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton(
                    onPressed: isResponding ? null : () => onAccept(quote),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.success,
                      foregroundColor: AppColors.primaryForeground,
                    ),
                    child: isResponding
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Aceptar cotización'),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _ReservationCard extends StatelessWidget {
  const _ReservationCard({
    required this.reservation,
    required this.now,
  });

  final CorporateDriverReservation reservation;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    final remaining = reservation.reservationExpiresAt?.difference(now);
    final expired = reservation.isExpired ||
        reservation.status == 'EXPIRED' ||
        (remaining != null && remaining <= Duration.zero);

    String statusLabel;
    if (reservation.status == 'CONVERTED') {
      statusLabel = 'Reserva convertida en asignación efectiva.';
    } else if (expired) {
      statusLabel =
          'La reserva temporal del motoquero favorito expiró. Central asignará otro móvil disponible.';
    } else if (reservation.status == 'ACTIVE') {
      final mins = remaining != null ? remaining.inMinutes : 0;
      final secs = remaining != null ? (remaining.inSeconds % 60) : 0;
      statusLabel =
          'Motoquero favorito reservado temporalmente (${mins.toString().padLeft(2, '0')}:${secs.toString().padLeft(2, '0')}).';
    } else {
      statusLabel = 'Estado de reserva: ${reservation.status}';
    }

    return _NoticeBox(
      text: statusLabel,
      color: expired ? AppColors.warning : AppColors.info,
    );
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({
    required this.title,
    required this.children,
  });

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: AppTextStyles.cardTitle),
          const SizedBox(height: 10),
          ...children,
        ],
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow(this.label, this.value);

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 118,
            child: Text(
              label,
              style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
            ),
          ),
          Expanded(
            child: Text(value, style: AppTextStyles.body),
          ),
        ],
      ),
    );
  }
}

class _NoticeBox extends StatelessWidget {
  const _NoticeBox({
    required this.text,
    required this.color,
  });

  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: color.withValues(alpha: 0.45)),
      ),
      child: Text(
        text,
        style: AppTextStyles.body.copyWith(color: AppColors.foreground),
      ),
    );
  }
}
