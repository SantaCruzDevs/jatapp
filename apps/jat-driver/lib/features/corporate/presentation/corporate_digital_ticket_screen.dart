import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../auth/application/auth_controller.dart';
import '../data/corporate_bff_service.dart';
import '../domain/corporate_ride_models.dart';

class CorporateDigitalTicketScreen extends ConsumerStatefulWidget {
  const CorporateDigitalTicketScreen({
    super.key,
    required this.rideId,
  });

  final String rideId;

  @override
  ConsumerState<CorporateDigitalTicketScreen> createState() =>
      _CorporateDigitalTicketScreenState();
}

class _CorporateDigitalTicketScreenState
    extends ConsumerState<CorporateDigitalTicketScreen> {
  CorporateDigitalTicket? _ticket;
  String? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final session = ref.read(authControllerProvider).corporateSession;
    if (session == null) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final ticket = await ref
          .read(corporateBffServiceProvider)
          .fetchDigitalTicket(
            accessToken: session.tokens.accessToken,
            rideId: widget.rideId,
          );
      if (!mounted) return;
      setState(() {
        _ticket = ticket;
        _loading = false;
      });
    } on CorporateBffException catch (e) {
      if (e.isAuthInvalid || e.isForbidden) {
        await ref.read(authControllerProvider.notifier).signOut(
              reason: e.message,
            );
        return;
      }
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'No se pudo cargar el comprobante digital.';
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        title: const Text('Comprobante digital', style: AppTextStyles.sectionTitle),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          _error!,
                          style: AppTextStyles.body.copyWith(
                            color: AppColors.destructiveText,
                          ),
                          textAlign: TextAlign.center,
                        ),
                        const SizedBox(height: 12),
                        ElevatedButton(
                          onPressed: _load,
                          child: const Text('Reintentar'),
                        ),
                      ],
                    ),
                  ),
                )
              : _buildTicketCard(_ticket!),
    );
  }

  Widget _buildTicketCard(CorporateDigitalTicket ticket) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: AppColors.primary.withValues(alpha: 0.5)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.receipt_long, color: AppColors.primary, size: 28),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Ticket ${ticket.ticketNumber}',
                        style: AppTextStyles.headline.copyWith(
                          fontFamily: AppTextStyles.monoFamily,
                        ),
                      ),
                      Text(
                        'Carrera ${ticket.rideCode}',
                        style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const Divider(height: 24, color: AppColors.border),
            _TicketRow('Empresa', ticket.companyName),
            if (ticket.companyNit != null)
              _TicketRow('NIT', ticket.companyNit!),
            if (ticket.requesterName != null)
              _TicketRow('Solicitante', ticket.requesterName!),
            _TicketRow('Origen', ticket.pickupAddress),
            _TicketRow('Destino', ticket.destinationAddress),
            if (ticket.driverMovilNumber != null)
              _TicketRow('Móvil', ticket.driverMovilNumber!),
            if (ticket.driverName != null)
              _TicketRow('Motoquero', ticket.driverName!),
            _TicketRow('Método de pago', ticket.paymentMethod),
            const Divider(height: 24, color: AppColors.border),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Importe total', style: AppTextStyles.cardTitle),
                Text(
                  'Bs. ${ticket.fareAmount.toStringAsFixed(2)}',
                  style: AppTextStyles.headline.copyWith(
                    fontFamily: AppTextStyles.monoFamily,
                    color: AppColors.primary,
                  ),
                ),
              ],
            ),
            if (ticket.verificationCode != null) ...[
              const SizedBox(height: 12),
              Text(
                'Código de verificación: ${ticket.verificationCode}',
                style: AppTextStyles.bodyMuted.copyWith(
                  fontSize: 12,
                  fontFamily: AppTextStyles.monoFamily,
                ),
                textAlign: TextAlign.center,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _TicketRow extends StatelessWidget {
  const _TicketRow(this.label, this.value);

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 120,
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
