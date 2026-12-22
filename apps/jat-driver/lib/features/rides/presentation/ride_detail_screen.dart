import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/fare_highlight_box.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../notifications/application/notification_controller.dart';
import '../application/driver_rides_controller.dart';
import '../application/ride_action_controller.dart';
import '../data/supabase_ride_repository.dart';

/// Vista puente mínima autorizada para `FASE 03 BLOQUE 3` y adaptada al
/// Design System oficial en `FASE 03 BLOQUE 5 ETAPA 1`.
/// Consulta `public.rides` en Supabase (RLS `rides_select_policy` como fuente
/// de verdad) y no confía en el payload FCM como autorización ni dato final.
class RideDetailScreen extends ConsumerStatefulWidget {
  const RideDetailScreen({super.key, required this.rideId});

  final String rideId;

  @override
  ConsumerState<RideDetailScreen> createState() => _RideDetailScreenState();
}

class _RideDetailScreenState extends ConsumerState<RideDetailScreen> {
  static const List<String> _surchargeCategories = ['Espera', 'Ruta', 'Peso'];

  late Future<DriverRideSummary?> _rideFuture;
  final _surchargeFormKey = GlobalKey<FormState>();
  final _surchargeAmountController = TextEditingController();
  final _surchargeReasonController = TextEditingController();
  String _selectedCategory = _surchargeCategories.first;
  bool _isCheckingTicket = false;

  @override
  void dispose() {
    _surchargeAmountController.dispose();
    _surchargeReasonController.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    final log = ref.read(fcmLoggerProvider);
    log(
      'Resultado de navegación: RideDetailScreen montado para ride_id=${widget.rideId}.',
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ref.read(notificationControllerProvider.notifier).consumePendingRideId();
      }
    });
    _rideFuture = ref
        .read(rideDetailRepositoryProvider)
        .fetchAssignedRideById(widget.rideId);
  }

  @override
  void didUpdateWidget(covariant RideDetailScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.rideId != widget.rideId) {
      _reload();
    }
  }

  void _reload() {
    setState(() {
      _rideFuture = ref
          .read(rideDetailRepositoryProvider)
          .fetchAssignedRideById(widget.rideId);
    });
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<DateTime?>(
      driverRidesControllerProvider.select((s) => s.lastSyncedAt),
      (prev, next) {
        if (next != null && next != prev && mounted) {
          _reload();
        }
      },
    );
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Detalle de Carrera'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/home');
            }
          },
        ),
        actions: [
          IconButton(
            tooltip: 'Actualizar desde backend',
            icon: const Icon(Icons.refresh),
            onPressed: _reload,
          ),
        ],
      ),
      body: SafeArea(
        child: FutureBuilder<DriverRideSummary?>(
          future: _rideFuture,
          builder: (context, snapshot) {
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const OperationalBanner(
                      title: 'Error de conexión',
                      message: 'No se pudo consultar la carrera en el backend.',
                      tone: StatusTone.destructive,
                    ),
                    const SizedBox(height: 16),
                    PrimaryActionButton(
                      label: 'Reintentar',
                      icon: Icons.refresh,
                      onPressed: _reload,
                    ),
                  ],
                ),
              );
            }

            final ride = snapshot.data;
            if (ride == null) {
              return Padding(
                padding: const EdgeInsets.all(20),
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const OperationalBanner(
                          title: 'Carrera no encontrada o no asignada a tu cuenta.',
                          message:
                              'El acceso está protegido por políticas de seguridad del backend.',
                          tone: StatusTone.warning,
                          icon: Icons.lock_outline,
                        ),
                        const SizedBox(height: 20),
                        SecondaryActionButton(
                          label: 'Volver al inicio',
                          icon: Icons.arrow_back,
                          onPressed: () => context.go('/home'),
                        ),
                      ],
                    ),
                  ),
                ),
              );
            }

            final isInProgress = ride.status.toLowerCase() == 'ontheway';
            final actionState = ref.watch(rideActionControllerProvider);
            final isStartingThisRide =
                actionState.isSubmitting && actionState.activeRideId == ride.id;
            final codeText =
                (ride.rideCode != null && ride.rideCode!.isNotEmpty)
                    ? ride.rideCode!
                    : ride.id;

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Card(
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(16),
                    side: BorderSide(
                      color:
                          isInProgress ? AppColors.primary : AppColors.border,
                      width: isInProgress ? 2 : 1,
                    ),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(18),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Expanded(
                              child: Text(
                                codeText,
                                style: AppTextStyles.monoCode,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            const SizedBox(width: 8),
                            StatusBadge.forRideStatus(ride.status),
                          ],
                        ),
                        if (ride.surchargeStatus != null) ...[
                          const SizedBox(height: 12),
                          StatusBadge.forSurchargeStatus(ride.surchargeStatus!),
                          const SizedBox(height: 8),
                          OperationalBanner(
                            title: 'Estado de ajuste de tarifa',
                            message: _surchargeBannerMessage(ride),
                            tone: _surchargeTone(ride.surchargeStatus!),
                          ),
                        ],
                        const SizedBox(height: 16),
                        FareHighlightBox(
                          totalFare: ride.totalFare,
                          paymentMethod: ride.paymentMethod ?? 'Por definir',
                          highlighted: isInProgress,
                        ),
                        const SizedBox(height: 18),
                        _DetailRouteRow(
                          dotColor: AppColors.success,
                          label: 'ORIGEN / RECOJO',
                          value: ride.pickupAddress,
                        ),
                        const SizedBox(height: 14),
                        _DetailRouteRow(
                          dotColor: AppColors.destructive,
                          label: 'DESTINO / ENTREGA',
                          value: ride.destinationAddress,
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                if (actionState.errorMessage != null &&
                    actionState.activeRideId == ride.id) ...[
                  OperationalBanner(
                    title: 'No se pudo completar la acción',
                    message: actionState.errorMessage!,
                    tone: StatusTone.destructive,
                  ),
                  const SizedBox(height: 12),
                ],
                _buildRideStateSection(
                  ride: ride,
                  isStartingThisRide: isStartingThisRide,
                  isAnyActionSubmitting: actionState.isSubmitting,
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _buildRideStateSection({
    required DriverRideSummary ride,
    required bool isStartingThisRide,
    required bool isAnyActionSubmitting,
  }) {
    switch (ride.status.toLowerCase()) {
      case 'assigned':
        return PrimaryActionButton(
          key: const Key('start_ride_button'),
          label: 'INICIAR CARRERA',
          icon: Icons.play_arrow_rounded,
          isLoading: isStartingThisRide,
          onPressed: isAnyActionSubmitting
              ? null
              : () => ref
                  .read(rideActionControllerProvider.notifier)
                  .startRide(ride.id),
        );
      case 'ontheway':
        final isPendingSurcharge =
            ride.surchargeStatus?.toLowerCase() == 'pending';
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (isPendingSurcharge)
              const OperationalBanner(
                title: 'Cierre bloqueado por recargo pendiente',
                message:
                    'Hay un recargo pendiente de aprobación por Central. No podrás finalizar la carrera hasta su resolución.',
                tone: StatusTone.warning,
              )
            else ...[
              PrimaryActionButton(
                key: const Key('complete_ride_button'),
                label: 'FINALIZAR CARRERA',
                icon: Icons.check_circle_outline,
                backgroundColor: AppColors.success,
                foregroundColor: AppColors.primaryForeground,
                isLoading: _isCheckingTicket,
                onPressed: (isAnyActionSubmitting || _isCheckingTicket)
                    ? null
                    : () => _openCompleteSheet(ride),
              ),
              if (ride.surchargeStatus == null) ...[
                const SizedBox(height: 16),
                _buildSurchargeRequestCard(
                  ride: ride,
                  isSubmitting: isAnyActionSubmitting || _isCheckingTicket,
                ),
              ],
            ],
          ],
        );
      case 'completed':
        return const OperationalBanner(
          title: 'Carrera completada',
          message: 'Esta carrera ha finalizado.',
          tone: StatusTone.success,
        );
      case 'cancelled':
        return const OperationalBanner(
          title: 'Carrera cancelada',
          message: 'Esta carrera fue cancelada.',
          tone: StatusTone.destructive,
        );
      default:
        return const SizedBox.shrink();
    }
  }

  Widget _buildSurchargeRequestCard({
    required DriverRideSummary ride,
    required bool isSubmitting,
  }) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Form(
          key: _surchargeFormKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Row(
                children: [
                  Icon(Icons.attach_money_rounded,
                      color: AppColors.warningText, size: 20),
                  SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      'SOLICITAR AJUSTE DE TARIFA',
                      style: AppTextStyles.sectionTitle,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              const Text(
                'Selecciona categoría, monto en Bs. y motivo para aprobación de Central.',
                style: AppTextStyles.bodyMuted,
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: _surchargeCategories.map((category) {
                  final selected = _selectedCategory == category;
                  return ChoiceChip(
                    key: Key('surcharge_category_$category'),
                    label: Text(category),
                    selected: selected,
                    selectedColor: AppColors.warning.withValues(alpha: 0.22),
                    side: BorderSide(
                      color: selected ? AppColors.warning : AppColors.border,
                    ),
                    labelStyle: AppTextStyles.badge.copyWith(
                      color: selected
                          ? AppColors.warningText
                          : AppColors.secondaryForeground,
                    ),
                    onSelected: isSubmitting
                        ? null
                        : (_) => setState(() => _selectedCategory = category),
                  );
                }).toList(growable: false),
              ),
              const SizedBox(height: 14),
              TextFormField(
                key: const Key('surcharge_amount_field'),
                controller: _surchargeAmountController,
                enabled: !isSubmitting,
                keyboardType:
                    const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(
                  labelText: 'Monto Sobrecargo (Bs.)',
                  hintText: 'Ej. 10.00',
                  prefixIcon: Icon(Icons.payments_outlined),
                ),
                validator: (v) {
                  final raw = (v ?? '').trim().replaceAll(',', '.');
                  final parsed = double.tryParse(raw);
                  if (parsed == null || parsed <= 0) {
                    return 'El monto debe ser mayor a 0.';
                  }
                  if (parsed > 5000) {
                    return 'El monto máximo permitido es Bs. 5,000.00.';
                  }
                  return null;
                },
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('surcharge_reason_field'),
                controller: _surchargeReasonController,
                enabled: !isSubmitting,
                maxLines: 2,
                decoration: const InputDecoration(
                  labelText: 'Motivo del Ajuste',
                  hintText: 'Ej. Tiempo de espera 20 min en recepción...',
                  prefixIcon: Icon(Icons.edit_note_rounded),
                ),
                validator: (v) {
                  if ((v ?? '').trim().isEmpty) {
                    return 'Debe especificar un motivo válido.';
                  }
                  return null;
                },
              ),
              const SizedBox(height: 16),
              PrimaryActionButton(
                key: const Key('request_surcharge_button'),
                label: 'SOLICITAR RECARGO',
                icon: Icons.send_rounded,
                backgroundColor: AppColors.warning,
                foregroundColor: AppColors.primaryForeground,
                isLoading: isSubmitting,
                onPressed: () => _submitSurcharge(ride.id),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _submitSurcharge(String rideId) async {
    if (!(_surchargeFormKey.currentState?.validate() ?? false)) return;
    final amount = double.parse(
      _surchargeAmountController.text.trim().replaceAll(',', '.'),
    );
    final reasonText = _surchargeReasonController.text.trim();
    final formattedReason = '[$_selectedCategory] $reasonText';

    final ok = await ref
        .read(rideActionControllerProvider.notifier)
        .requestSurcharge(
          rideId: rideId,
          amount: amount,
          reason: formattedReason,
        );
    if (!mounted || !ok) return;

    _surchargeAmountController.clear();
    _surchargeReasonController.clear();
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Solicitud de recargo enviada a Central.'),
      ),
    );
  }

  Future<void> _openCompleteSheet(DriverRideSummary ride) async {
    if (_isCheckingTicket) return;
    ref.read(rideActionControllerProvider.notifier).clearError();
    setState(() => _isCheckingTicket = true);

    final isTicketEligible = await ref
        .read(rideActionControllerProvider.notifier)
        .checkTicketEligible(ride.id);

    if (!mounted) return;
    setState(() => _isCheckingTicket = false);

    final initialMethod =
        (ride.paymentMethod == 'Ticket' && !isTicketEligible)
            ? 'Efectivo'
            : (RideActionController.validPaymentMethods
                    .contains(ride.paymentMethod)
                ? ride.paymentMethod!
                : 'Efectivo');

    final completed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        side: BorderSide(color: AppColors.border),
      ),
      builder: (ctx) => _CompleteRideSheet(
        ride: ride,
        isTicketEligible: isTicketEligible,
        initialPaymentMethod: initialMethod,
      ),
    );

    if (!mounted || completed != true) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Carrera finalizada exitosamente.'),
      ),
    );
  }

  static StatusTone _surchargeTone(String status) {
    switch (status.toLowerCase()) {
      case 'pending':
        return StatusTone.warning;
      case 'approved':
        return StatusTone.success;
      case 'rejected':
        return StatusTone.destructive;
      default:
        return StatusTone.neutral;
    }
  }

  static String _surchargeBannerMessage(DriverRideSummary ride) {
    final amountText = ride.surchargeAmount != null
        ? ' (Bs. ${ride.surchargeAmount!.toStringAsFixed(2)})'
        : '';
    final reasonText = (ride.surchargeReason != null &&
            ride.surchargeReason!.trim().isNotEmpty)
        ? '\nMotivo: ${ride.surchargeReason!.trim()}'
        : '';
    switch ((ride.surchargeStatus ?? '').toLowerCase()) {
      case 'pending':
        return 'Ajuste pendiente de aprobación por Central$amountText.$reasonText';
      case 'approved':
        return 'Ajuste aprobado por Central$amountText. Incorporado a la tarifa.$reasonText';
      case 'rejected':
        return 'Ajuste rechazado por Central$amountText. Se mantiene la tarifa inicial.$reasonText';
      default:
        return 'Estado: ${ride.surchargeStatus ?? '-'}';
    }
  }
}

class _DetailRouteRow extends StatelessWidget {
  const _DetailRouteRow({
    required this.dotColor,
    required this.label,
    required this.value,
  });

  final Color dotColor;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.background,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 5),
            child: Container(
              width: 10,
              height: 10,
              decoration: BoxDecoration(
                color: dotColor,
                shape: BoxShape.circle,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label, style: AppTextStyles.labelUppercase),
                const SizedBox(height: 4),
                Text(value, style: AppTextStyles.bodyMedium),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _CompleteRideSheet extends ConsumerStatefulWidget {
  const _CompleteRideSheet({
    required this.ride,
    required this.isTicketEligible,
    required this.initialPaymentMethod,
  });

  final DriverRideSummary ride;
  final bool isTicketEligible;
  final String initialPaymentMethod;

  @override
  ConsumerState<_CompleteRideSheet> createState() => _CompleteRideSheetState();
}

class _CompleteRideSheetState extends ConsumerState<_CompleteRideSheet> {
  late String _selectedMethod;

  @override
  void initState() {
    super.initState();
    _selectedMethod = widget.initialPaymentMethod;
  }

  Future<void> _confirm() async {
    final ok = await ref
        .read(rideActionControllerProvider.notifier)
        .completeRide(
          rideId: widget.ride.id,
          paymentMethod: _selectedMethod,
        );
    if (!mounted || !ok) return;
    Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final actionState = ref.watch(rideActionControllerProvider);
    final isSubmitting =
        actionState.isSubmitting && actionState.activeRideId == widget.ride.id;
    final ride = widget.ride;
    final codeText = (ride.rideCode != null && ride.rideCode!.isNotEmpty)
        ? ride.rideCode!
        : ride.id;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          20,
          20,
          20 + MediaQuery.of(context).viewInsets.bottom,
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'FINALIZAR CARRERA',
                    style: AppTextStyles.headline,
                  ),
                  IconButton(
                    icon: const Icon(Icons.close),
                    onPressed: isSubmitting
                        ? null
                        : () => Navigator.of(context).pop(false),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              const Text(
                'Confirma el importe final y selecciona el método de pago.',
                style: AppTextStyles.bodyMuted,
              ),
              const SizedBox(height: 14),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: AppColors.background,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(codeText, style: AppTextStyles.monoCode),
                    const SizedBox(height: 8),
                    Text(
                      'Origen: ${ride.pickupAddress}',
                      style: AppTextStyles.body,
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Destino: ${ride.destinationAddress}',
                      style: AppTextStyles.body,
                    ),
                    if (ride.initialFare != null ||
                        (ride.waitTimeCost != null && ride.waitTimeCost! > 0) ||
                        (ride.surchargeStatus == 'approved' &&
                            ride.surchargeAmount != null)) ...[
                      const SizedBox(height: 10),
                      const Divider(),
                      const SizedBox(height: 8),
                      if (ride.initialFare != null)
                        _BreakdownRow(
                          label: 'Tarifa base',
                          amount: ride.initialFare!,
                        ),
                      if (ride.waitTimeCost != null && ride.waitTimeCost! > 0)
                        _BreakdownRow(
                          label: 'Tiempo de espera',
                          amount: ride.waitTimeCost!,
                        ),
                      if (ride.surchargeStatus == 'approved' &&
                          ride.surchargeAmount != null)
                        _BreakdownRow(
                          label: 'Sobrecargo aprobado',
                          amount: ride.surchargeAmount!,
                          color: AppColors.successText,
                        ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 12),
              FareHighlightBox(
                label: 'TOTAL A COBRAR',
                totalFare: ride.totalFare,
                highlighted: true,
              ),
              const SizedBox(height: 16),
              const Text(
                'FORMA DE PAGO (OBLIGATORIO)',
                style: AppTextStyles.labelUppercase,
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: _PaymentOptionTile(
                      key: const Key('payment_option_Efectivo'),
                      label: 'Efectivo',
                      icon: Icons.payments_outlined,
                      selected: _selectedMethod == 'Efectivo',
                      enabled: !isSubmitting,
                      activeColor: AppColors.warning,
                      onTap: () => setState(() => _selectedMethod = 'Efectivo'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: _PaymentOptionTile(
                      key: const Key('payment_option_QR'),
                      label: 'Pago QR',
                      icon: Icons.qr_code_2_rounded,
                      selected: _selectedMethod == 'QR',
                      enabled: !isSubmitting,
                      activeColor: AppColors.info,
                      onTap: () => setState(() => _selectedMethod = 'QR'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: _PaymentOptionTile(
                      key: const Key('payment_option_Ticket'),
                      label: 'Ticket',
                      icon: Icons.receipt_long_outlined,
                      selected: _selectedMethod == 'Ticket',
                      enabled: !isSubmitting && widget.isTicketEligible,
                      activeColor: AppColors.onTheWay,
                      onTap: () => setState(() => _selectedMethod = 'Ticket'),
                    ),
                  ),
                ],
              ),
              if (!widget.isTicketEligible) ...[
                const SizedBox(height: 10),
                const Text(
                  'Ticket no disponible: el cliente no tiene contrato vigente con MotoJAT.',
                  style: AppTextStyles.bodyMuted,
                ),
              ],
              if (actionState.errorMessage != null &&
                  actionState.activeRideId == ride.id) ...[
                const SizedBox(height: 12),
                OperationalBanner(
                  title: 'No se pudo finalizar',
                  message: actionState.errorMessage!,
                  tone: StatusTone.destructive,
                ),
              ],
              const SizedBox(height: 18),
              PrimaryActionButton(
                key: const Key('confirm_complete_ride_button'),
                label: 'CONFIRMAR FINALIZACIÓN',
                icon: Icons.check_circle_outline,
                backgroundColor: AppColors.success,
                foregroundColor: AppColors.primaryForeground,
                isLoading: isSubmitting,
                onPressed: _confirm,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _BreakdownRow extends StatelessWidget {
  const _BreakdownRow({
    required this.label,
    required this.amount,
    this.color,
  });

  final String label;
  final double amount;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            label,
            style: AppTextStyles.bodyMuted.copyWith(color: color),
          ),
          Text(
            'Bs. ${amount.toStringAsFixed(2)}',
            style: AppTextStyles.monoCode.copyWith(
              color: color ?? AppColors.foreground,
              fontSize: 12,
            ),
          ),
        ],
      ),
    );
  }
}

class _PaymentOptionTile extends StatelessWidget {
  const _PaymentOptionTile({
    super.key,
    required this.label,
    required this.icon,
    required this.selected,
    required this.enabled,
    required this.activeColor,
    required this.onTap,
  });

  final String label;
  final IconData icon;
  final bool selected;
  final bool enabled;
  final Color activeColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final borderColor = !enabled
        ? AppColors.border.withValues(alpha: 0.4)
        : selected
            ? activeColor
            : AppColors.border;
    final bgColor = !enabled
        ? AppColors.background.withValues(alpha: 0.5)
        : selected
            ? activeColor.withValues(alpha: 0.2)
            : AppColors.background;
    final fgColor = !enabled
        ? AppColors.mutedForeground.withValues(alpha: 0.5)
        : selected
            ? AppColors.foreground
            : AppColors.secondaryForeground;

    return Material(
      color: bgColor,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: borderColor, width: selected ? 1.8 : 1),
      ),
      child: InkWell(
        onTap: enabled ? onTap : null,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 22, color: fgColor),
              const SizedBox(height: 6),
              Text(
                label,
                style: AppTextStyles.badge.copyWith(color: fgColor),
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
