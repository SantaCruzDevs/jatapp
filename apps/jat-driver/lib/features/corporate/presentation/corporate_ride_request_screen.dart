import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/domain/driver_session.dart';
import '../application/corporate_context_controller.dart';
import '../application/corporate_request_controller.dart';
import '../domain/corporate_location_point.dart';
import '../domain/corporate_ride_models.dart';

class CorporateRideRequestScreen extends ConsumerStatefulWidget {
  const CorporateRideRequestScreen({super.key});

  @override
  ConsumerState<CorporateRideRequestScreen> createState() =>
      _CorporateRideRequestScreenState();
}

class _CorporateRideRequestScreenState
    extends ConsumerState<CorporateRideRequestScreen> {
  final _formKey = GlobalKey<FormState>();
  final _pickupController = TextEditingController();
  final _destinationController = TextEditingController();
  final _cargoController = TextEditingController();
  final _recipientController = TextEditingController();
  final _observationsController = TextEditingController();

  bool _useContractual = true;
  String? _selectedDestinationId;
  String _paymentMethod = 'Efectivo';
  String? _selectedFavoriteDriverId;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(corporateContextProvider.notifier).loadIfNeeded();
    });
  }

  @override
  void dispose() {
    _pickupController.dispose();
    _destinationController.dispose();
    _cargoController.dispose();
    _recipientController.dispose();
    _observationsController.dispose();
    super.dispose();
  }

  void _applyContractualDestination(CorporateDestination dest) {
    setState(() {
      _selectedDestinationId = dest.id;
      _pickupController.text = dest.originAddress;
      _destinationController.text = dest.destinationAddress;
    });
  }

  Future<void> _submit(CorporateProfileInfo profile) async {
    if (!_formKey.currentState!.validate()) return;

    final pickupPoint = ManualCorporateLocationPoint(
      address: _pickupController.text.trim(),
      destinationId: _useContractual ? _selectedDestinationId : null,
      isContractual: _useContractual && _selectedDestinationId != null,
    );
    final destinationPoint = ManualCorporateLocationPoint(
      address: _destinationController.text.trim(),
      destinationId: _useContractual ? _selectedDestinationId : null,
      isContractual: _useContractual && _selectedDestinationId != null,
    );

    final effectivePayment =
        (!profile.ticketAllowed && _paymentMethod == 'Ticket')
            ? 'Efectivo'
            : _paymentMethod;

    final input = CreateCorporateRideInput(
      pickupAddress: pickupPoint.address,
      destinationAddress: destinationPoint.address,
      cargoDescription: _cargoController.text.trim(),
      recipientName: _recipientController.text.trim(),
      observations: _observationsController.text.trim(),
      paymentMethod: effectivePayment,
      destinationId: _useContractual ? _selectedDestinationId : null,
      preferredDriverId:
          profile.favoriteDriversEnabled ? _selectedFavoriteDriverId : null,
    );

    final result =
        await ref.read(corporateRequestProvider.notifier).submitRide(input);
    if (!mounted || result == null) return;

    _cargoController.clear();
    _recipientController.clear();
    _observationsController.clear();
    setState(() {
      _selectedFavoriteDriverId = null;
    });

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(result.message),
        backgroundColor: AppColors.success,
      ),
    );
    context.push('/company/rides/${result.ride.id}');
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(authControllerProvider).corporateSession;
    if (session == null) {
      return const Scaffold(
        backgroundColor: AppColors.background,
        body: Center(child: CircularProgressIndicator()),
      );
    }

    final contextState = ref.watch(corporateContextProvider);
    final requestState = ref.watch(corporateRequestProvider);
    final payload = contextState.payload;
    final profile = payload?.profile ?? session.profile;
    final destinations = payload?.destinations ?? const <CorporateDestination>[];
    final eligibleFavorites =
        payload?.eligibleFavoriteDrivers ?? const <CorporateFavoriteDriver>[];

    final hasDestinations = destinations.isNotEmpty;
    final effectiveUseContractual = _useContractual && hasDestinations;
    CorporateDestination? selectedDestination;
    if (effectiveUseContractual && _selectedDestinationId != null) {
      for (final d in destinations) {
        if (d.id == _selectedDestinationId) {
          selectedDestination = d;
          break;
        }
      }
    }

    final paymentOptions = <String>[
      'Efectivo',
      'QR',
      if (profile.ticketAllowed) 'Ticket',
    ];
    if (!paymentOptions.contains(_paymentMethod)) {
      _paymentMethod = 'Efectivo';
    }

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Solicitar carrera',
              style: AppTextStyles.sectionTitle,
            ),
            Text(
              '${profile.companyName} · ${profile.corporateRole == CorporateRole.primaryAdmin ? 'Administrador principal' : 'Solicitante'}',
              style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Actualizar contexto',
            icon: contextState.isLoading
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.refresh, color: AppColors.foreground),
            onPressed: contextState.isLoading
                ? null
                : () => ref.read(corporateContextProvider.notifier).refresh(),
          ),
        ],
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (profile.contractWarning != null &&
                    profile.contractWarning!.isNotEmpty) ...[
                  _InfoBanner(
                    icon: Icons.warning_amber_rounded,
                    color: AppColors.warning,
                    text: profile.contractWarning!,
                  ),
                  const SizedBox(height: 12),
                ],
                if (contextState.errorMessage != null) ...[
                  _InfoBanner(
                    icon: Icons.error_outline,
                    color: AppColors.destructive,
                    text: contextState.errorMessage!,
                  ),
                  const SizedBox(height: 12),
                ],
                if (requestState.errorMessage != null) ...[
                  _InfoBanner(
                    icon: Icons.error_outline,
                    color: AppColors.destructive,
                    text: requestState.errorMessage!,
                  ),
                  const SizedBox(height: 12),
                ],

                // Tipo de destino (Tarifario contractual vs Destino libre)
                if (hasDestinations) ...[
                  Text('Tipo de ruta', style: AppTextStyles.bodyMedium),
                  const SizedBox(height: 8),
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment<bool>(
                        value: true,
                        label: Text('Tarifario contractual'),
                        icon: Icon(Icons.receipt_long_outlined),
                      ),
                      ButtonSegment<bool>(
                        value: false,
                        label: Text('Destino libre'),
                        icon: Icon(Icons.edit_location_alt_outlined),
                      ),
                    ],
                    selected: {_useContractual},
                    onSelectionChanged: (selection) {
                      setState(() {
                        _useContractual = selection.first;
                        if (!_useContractual) {
                          _selectedDestinationId = null;
                        }
                      });
                    },
                  ),
                  const SizedBox(height: 16),
                ],

                if (effectiveUseContractual) ...[
                  DropdownButtonFormField<String>(
                    initialValue: _selectedDestinationId,
                    decoration: _inputDecoration(
                      label: 'Destino contractual',
                      hint: 'Selecciona una ruta del tarifario',
                    ),
                    dropdownColor: AppColors.surfaceElevated,
                    items: destinations
                        .map(
                          (d) => DropdownMenuItem<String>(
                            value: d.id,
                            child: Text(
                              '${d.label} — Bs. ${d.baseFare.toStringAsFixed(2)}',
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value == null) return;
                      final match =
                          destinations.firstWhere((d) => d.id == value);
                      _applyContractualDestination(match);
                    },
                    validator: (value) {
                      if (effectiveUseContractual &&
                          (value == null || value.isEmpty)) {
                        return 'Selecciona un destino contractual o cambia a Destino libre.';
                      }
                      return null;
                    },
                  ),
                  const SizedBox(height: 12),
                  if (selectedDestination != null)
                    _FarePreviewCard(
                      title: 'Tarifa contractual',
                      fareText:
                          'Bs. ${selectedDestination.baseFare.toStringAsFixed(2)}',
                      subtitle: selectedDestination.label,
                      isContractual: true,
                    ),
                  const SizedBox(height: 12),
                ] else ...[
                  const _FarePreviewCard(
                    title: 'Destino fuera de tarifario',
                    fareText: 'Por cotizar',
                    subtitle:
                        'Central cotizará la tarifa y podrás aceptarla o rechazarla antes del despacho.',
                    isContractual: false,
                  ),
                  const SizedBox(height: 12),
                ],

                TextFormField(
                  controller: _pickupController,
                  decoration: _inputDecoration(
                    label: 'Dirección de recogida',
                    hint: 'Ej. Av. Banzer Km 5, Edificio Corporativo',
                  ),
                  validator: (v) => (v == null || v.trim().length < 3)
                      ? 'Ingresa una dirección de recogida válida.'
                      : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _destinationController,
                  decoration: _inputDecoration(
                    label: 'Dirección de destino',
                    hint: 'Ej. Calle Libertad #240, Zona Central',
                  ),
                  validator: (v) => (v == null || v.trim().length < 3)
                      ? 'Ingresa una dirección de destino válida.'
                      : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _cargoController,
                  decoration: _inputDecoration(
                    label: 'Descripción de carga / paquete',
                    hint: 'Ej. Sobre cerrado con documentación',
                  ),
                  validator: (v) => (v == null || v.trim().isEmpty)
                      ? 'Describe brevemente la carga o envío.'
                      : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _recipientController,
                  decoration: _inputDecoration(
                    label: 'Nombre del destinatario',
                    hint: 'Ej. María López',
                  ),
                  validator: (v) => (v == null || v.trim().isEmpty)
                      ? 'Ingresa el nombre del destinatario.'
                      : null,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _observationsController,
                  maxLines: 2,
                  decoration: _inputDecoration(
                    label: 'Observaciones obligatorias',
                    hint: 'Indicaciones de entrega para el motoquero',
                  ),
                  validator: (v) => (v == null || v.trim().isEmpty)
                      ? 'Ingresa las observaciones o instrucciones de entrega.'
                      : null,
                ),
                const SizedBox(height: 16),

                // Método de pago
                Text('Método de pago', style: AppTextStyles.bodyMedium),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  children: paymentOptions.map((method) {
                    final selected = _paymentMethod == method;
                    return ChoiceChip(
                      label: Text(method),
                      selected: selected,
                      selectedColor: AppColors.primary.withValues(alpha: 0.2),
                      onSelected: (_) {
                        setState(() => _paymentMethod = method);
                      },
                    );
                  }).toList(),
                ),
                if (!profile.ticketAllowed) ...[
                  const SizedBox(height: 6),
                  Text(
                    'Pago con Ticket no habilitado para esta empresa.',
                    style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
                  ),
                ],
                const SizedBox(height: 16),

                // Motoquero favorito (3F)
                if (profile.favoriteDriversEnabled) ...[
                  Text(
                    'Motoquero favorito (opcional)',
                    style: AppTextStyles.bodyMedium,
                  ),
                  const SizedBox(height: 8),
                  if (eligibleFavorites.isEmpty)
                    _InfoBanner(
                      icon: Icons.two_wheeler,
                      color: AppColors.neutral,
                      text:
                          'No hay motoqueros favoritos disponibles en este momento.',
                    )
                  else ...[
                    DropdownButtonFormField<String?>(
                      initialValue: _selectedFavoriteDriverId,
                      decoration: _inputDecoration(
                        label: 'Seleccionar motoquero favorito',
                        hint: 'Asignación automática si está disponible',
                      ),
                      dropdownColor: AppColors.surfaceElevated,
                      items: [
                        const DropdownMenuItem<String?>(
                          value: null,
                          child: Text('Sin preferencia (despacho estándar)'),
                        ),
                        ...eligibleFavorites.map(
                          (d) => DropdownMenuItem<String?>(
                            value: d.driverId,
                            child: Text(
                              'Móvil ${d.movilNumber} — ${d.fullName}',
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ),
                      ],
                      onChanged: (value) {
                        setState(() => _selectedFavoriteDriverId = value);
                      },
                    ),
                    if (_selectedFavoriteDriverId != null &&
                        !effectiveUseContractual) ...[
                      const SizedBox(height: 8),
                      const _InfoBanner(
                        icon: Icons.timer_outlined,
                        color: AppColors.info,
                        text:
                            'Reserva temporal de 10 minutos: el motoquero quedará reservado mientras Central cotiza y tú confirmas la tarifa.',
                      ),
                    ],
                  ],
                  const SizedBox(height: 20),
                ],

                ElevatedButton.icon(
                  onPressed: requestState.isSubmitting
                      ? null
                      : () => _submit(profile),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    foregroundColor: AppColors.primaryForeground,
                    padding: const EdgeInsets.symmetric(vertical: 15),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  icon: requestState.isSubmitting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppColors.primaryForeground,
                          ),
                        )
                      : const Icon(Icons.send_rounded),
                  label: Text(
                    requestState.isSubmitting
                        ? 'Enviando solicitud...'
                        : 'Solicitar carrera',
                    style: AppTextStyles.bodyMedium.copyWith(
                      color: AppColors.primaryForeground,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  InputDecoration _inputDecoration({
    required String label,
    required String hint,
  }) {
    return InputDecoration(
      labelText: label,
      hintText: hint,
      filled: true,
      fillColor: AppColors.surface,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: AppColors.border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: const BorderSide(color: AppColors.border),
      ),
    );
  }
}

class _FarePreviewCard extends StatelessWidget {
  const _FarePreviewCard({
    required this.title,
    required this.fareText,
    required this.subtitle,
    required this.isContractual,
  });

  final String title;
  final String fareText;
  final String subtitle;
  final bool isContractual;

  @override
  Widget build(BuildContext context) {
    final accent = isContractual ? AppColors.success : AppColors.warning;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: accent.withValues(alpha: 0.4)),
      ),
      child: Row(
        children: [
          Icon(
            isContractual ? Icons.verified_outlined : Icons.request_quote_outlined,
            color: accent,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTextStyles.bodyMedium),
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  style: AppTextStyles.bodyMuted.copyWith(fontSize: 12),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Text(
            fareText,
            style: AppTextStyles.sectionTitle.copyWith(color: accent),
          ),
        ],
      ),
    );
  }
}

class _InfoBanner extends StatelessWidget {
  const _InfoBanner({
    required this.icon,
    required this.color,
    required this.text,
  });

  final IconData icon;
  final Color color;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: color, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              text,
              style: AppTextStyles.bodyMuted.copyWith(
                fontSize: 12,
                color: AppColors.foreground,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
