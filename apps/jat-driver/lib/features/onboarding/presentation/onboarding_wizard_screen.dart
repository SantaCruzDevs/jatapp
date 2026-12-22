import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_text_styles.dart';
import '../../../core/widgets/action_buttons.dart';
import '../../../core/widgets/operational_banner.dart';
import '../../../core/widgets/status_badge.dart';
import '../../auth/application/auth_controller.dart';
import '../application/onboarding_controller.dart';
import '../domain/onboarding_models.dart';
import 'onboarding_status_screen.dart';

class OnboardingHostScreen extends ConsumerStatefulWidget {
  const OnboardingHostScreen({super.key});

  @override
  ConsumerState<OnboardingHostScreen> createState() =>
      _OnboardingHostScreenState();
}

class _OnboardingHostScreenState extends ConsumerState<OnboardingHostScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      ref.read(onboardingControllerProvider.notifier).loadStatus();
    });
  }

  @override
  Widget build(BuildContext context) {
    final obState = ref.watch(onboardingControllerProvider);
    final req = obState.status?.currentRequest;

    if (obState.loading && obState.status == null) {
      return Scaffold(
        backgroundColor: AppColors.background,
        body: const Center(child: CircularProgressIndicator()),
      );
    }

    if (req != null &&
        !obState.creatingRetryDraft &&
        (req.status == OnboardingRequestStatus.pending ||
            req.status == OnboardingRequestStatus.inReview ||
            req.status == OnboardingRequestStatus.rejected ||
            req.status == OnboardingRequestStatus.approved)) {
      return OnboardingStatusScreen(request: req);
    }

    return OnboardingWizardScreen(initialRequest: req);
  }
}

class OnboardingWizardScreen extends ConsumerStatefulWidget {
  const OnboardingWizardScreen({
    super.key,
    this.initialRequest,
  });

  final DriverRegistrationRequest? initialRequest;

  @override
  ConsumerState<OnboardingWizardScreen> createState() =>
      _OnboardingWizardScreenState();
}

class _OnboardingWizardScreenState
    extends ConsumerState<OnboardingWizardScreen> {
  final _picker = ImagePicker();
  final _step1Key = GlobalKey<FormState>();
  final _step2Key = GlobalKey<FormState>();
  final _step3Key = GlobalKey<FormState>();

  int _step = 0; // 0..4 (5 pasos)
  bool _hydrated = false;

  // Paso 1: Datos personales
  final _fullNameCtrl = TextEditingController();
  final _ciCtrl = TextEditingController();
  final _birthDateCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  String? _bloodType;

  // Paso 2: Motocicleta
  final _brandCtrl = TextEditingController();
  final _modelCtrl = TextEditingController();
  final _ccCtrl = TextEditingController();
  final _plateCtrl = TextEditingController();

  // Paso 3: Contacto de emergencia
  final _emergNameCtrl = TextEditingController();
  final _emergPhoneCtrl = TextEditingController();
  final _emergRelationCtrl = TextEditingController();

  // Paso 4: Previews locales en memoria
  Uint8List? _driverPhotoPreview;
  Uint8List? _motoPhotoPreview;

  @override
  void initState() {
    super.initState();
    _hydrateFromRequest(widget.initialRequest);
  }

  @override
  void didUpdateWidget(covariant OnboardingWizardScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!_hydrated && widget.initialRequest != null) {
      _hydrateFromRequest(widget.initialRequest);
    }
  }

  void _hydrateFromRequest(DriverRegistrationRequest? r) {
    if (r == null) return;
    _hydrated = true;
    _fullNameCtrl.text = r.fullName ?? '';
    _ciCtrl.text = r.nationalId ?? '';
    _birthDateCtrl.text = r.birthDate ?? '';
    _phoneCtrl.text = r.phone ?? '';
    _bloodType = kBloodTypes.contains(r.bloodType) ? r.bloodType : null;
    _brandCtrl.text = r.motoBrand ?? '';
    _modelCtrl.text = r.motoModel ?? '';
    _ccCtrl.text = r.motoDisplacementCc?.toString() ?? '';
    _plateCtrl.text = r.motoPlate ?? '';
    _emergNameCtrl.text = r.emergencyContactName ?? '';
    _emergPhoneCtrl.text = r.emergencyContactPhone ?? '';
    _emergRelationCtrl.text = r.emergencyContactRelation ?? '';
  }

  @override
  void dispose() {
    _fullNameCtrl.dispose();
    _ciCtrl.dispose();
    _birthDateCtrl.dispose();
    _phoneCtrl.dispose();
    _brandCtrl.dispose();
    _modelCtrl.dispose();
    _ccCtrl.dispose();
    _plateCtrl.dispose();
    _emergNameCtrl.dispose();
    _emergPhoneCtrl.dispose();
    _emergRelationCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _buildDraftPayload() {
    return {
      if (_fullNameCtrl.text.trim().isNotEmpty)
        'full_name': _fullNameCtrl.text.trim(),
      if (_ciCtrl.text.trim().isNotEmpty) 'national_id': _ciCtrl.text.trim(),
      if (_birthDateCtrl.text.trim().isNotEmpty)
        'birth_date': _birthDateCtrl.text.trim(),
      if (_phoneCtrl.text.trim().isNotEmpty) 'phone': _phoneCtrl.text.trim(),
      if (_bloodType != null) 'blood_type': _bloodType,
      if (_brandCtrl.text.trim().isNotEmpty)
        'moto_brand': _brandCtrl.text.trim(),
      if (_modelCtrl.text.trim().isNotEmpty)
        'moto_model': _modelCtrl.text.trim(),
      if (int.tryParse(_ccCtrl.text.trim()) != null)
        'moto_displacement_cc': int.parse(_ccCtrl.text.trim()),
      if (_plateCtrl.text.trim().isNotEmpty)
        'moto_plate': _plateCtrl.text.trim().toUpperCase(),
      if (_emergNameCtrl.text.trim().isNotEmpty)
        'emergency_contact_name': _emergNameCtrl.text.trim(),
      if (_emergPhoneCtrl.text.trim().isNotEmpty)
        'emergency_contact_phone': _emergPhoneCtrl.text.trim(),
      if (_emergRelationCtrl.text.trim().isNotEmpty)
        'emergency_contact_relation': _emergRelationCtrl.text.trim(),
    };
  }

  Future<void> _pickAndUploadPhoto(String kind, ImageSource source) async {
    final file = await _picker.pickImage(
      source: source,
      maxWidth: 1600,
      maxHeight: 1600,
      imageQuality: 85,
    );
    if (file == null) return;

    final bytes = await file.readAsBytes();
    final mime = OnboardingValidator.inferMimeFromPath(file.path) ??
        OnboardingValidator.inferMimeFromPath(file.name) ??
        'image/jpeg';

    final ok = await ref.read(onboardingControllerProvider.notifier).uploadPhoto(
          kind: kind,
          bytes: bytes,
          contentType: mime,
        );

    if (ok && mounted) {
      setState(() {
        if (kind == 'driver_photo') {
          _driverPhotoPreview = bytes;
        } else {
          _motoPhotoPreview = bytes;
        }
      });
    }
  }

  Future<void> _nextStep() async {
    if (_step == 0 && !(_step1Key.currentState?.validate() ?? false)) return;
    if (_step == 1 && !(_step2Key.currentState?.validate() ?? false)) return;
    if (_step == 2 && !(_step3Key.currentState?.validate() ?? false)) return;

    final ctrl = ref.read(onboardingControllerProvider.notifier);
    if (_step < 3) {
      final saved = await ctrl.saveDraft(_buildDraftPayload());
      if (!saved || !mounted) return;
    }

    if (_step == 3) {
      final req = ref.read(onboardingControllerProvider).status?.currentRequest;
      final hasDriver = (req?.hasDriverPhoto ?? false) || _driverPhotoPreview != null;
      final hasMoto = (req?.hasMotoPhoto ?? false) || _motoPhotoPreview != null;
      if (!hasDriver || !hasMoto) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Debe cargar ambas fotografías antes de continuar.'),
          ),
        );
        return;
      }
    }

    if (mounted && _step < 4) {
      setState(() => _step += 1);
    }
  }

  Future<void> _confirmAndSubmit() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Confirmar envío'),
        content: const Text(
          'Una vez enviada la solicitud, no podrá modificar los datos ni las fotografías mientras esté en revisión. ¿Desea enviarla ahora?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Enviar solicitud'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    final ctrl = ref.read(onboardingControllerProvider.notifier);
    final saved = await ctrl.saveDraft(_buildDraftPayload());
    if (!saved || !mounted) return;
    await ctrl.submit();
  }

  @override
  Widget build(BuildContext context) {
    final obState = ref.watch(onboardingControllerProvider);
    final req = obState.status?.currentRequest;
    final hasDriverPhoto =
        (req?.hasDriverPhoto ?? false) || _driverPhotoPreview != null;
    final hasMotoPhoto =
        (req?.hasMotoPhoto ?? false) || _motoPhotoPreview != null;

    const stepTitles = [
      '1. Información Personal',
      '2. Motocicleta',
      '3. Contacto de Emergencia',
      '4. Fotografías Obligatorias',
      '5. Revisión y Envío',
    ];

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        title: const Text('Registro de Motoquero'),
        actions: [
          TextButton.icon(
            onPressed: obState.saving
                ? null
                : () => ref
                    .read(onboardingControllerProvider.notifier)
                    .saveDraft(_buildDraftPayload()),
            icon: const Icon(Icons.save_outlined, size: 18),
            label: const Text('Guardar'),
          ),
          IconButton(
            tooltip: 'Cerrar sesión',
            onPressed: () =>
                ref.read(authControllerProvider.notifier).signOut(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            // Barra de progreso
            Container(
              color: AppColors.surface,
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(stepTitles[_step], style: AppTextStyles.sectionTitle),
                      Text(
                        'Paso ${_step + 1} de 5',
                        style: AppTextStyles.bodyMuted,
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  LinearProgressIndicator(
                    value: (_step + 1) / 5,
                    minHeight: 6,
                    borderRadius: BorderRadius.circular(4),
                  ),
                ],
              ),
            ),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 520),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (obState.errorMessage != null) ...[
                          OperationalBanner(
                            message: obState.errorMessage!,
                            tone: StatusTone.destructive,
                          ),
                          const SizedBox(height: 12),
                        ],
                        if (obState.infoMessage != null) ...[
                          OperationalBanner(
                            message: obState.infoMessage!,
                            tone: StatusTone.success,
                          ),
                          const SizedBox(height: 12),
                        ],
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(20),
                            child: switch (_step) {
                              0 => _buildStep1(),
                              1 => _buildStep2(),
                              2 => _buildStep3(),
                              3 => _buildStep4(obState, hasDriverPhoto, hasMotoPhoto),
                              _ => _buildStep5(hasDriverPhoto, hasMotoPhoto),
                            },
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            // Barra inferior de navegación de pasos
            Container(
              color: AppColors.surface,
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  if (_step > 0)
                    Expanded(
                      child: OutlinedButton(
                        onPressed: (obState.saving || obState.submitting)
                            ? null
                            : () => setState(() => _step -= 1),
                        child: const Text('Anterior'),
                      ),
                    ),
                  if (_step > 0) const SizedBox(width: 12),
                  Expanded(
                    flex: 2,
                    child: _step < 4
                        ? PrimaryActionButton(
                            label: 'Continuar',
                            isLoading: obState.saving,
                            onPressed: _nextStep,
                          )
                        : PrimaryActionButton(
                            label: 'Enviar Solicitud',
                            isLoading: obState.submitting || obState.saving,
                            onPressed: _confirmAndSubmit,
                          ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildStep1() {
    return Form(
      key: _step1Key,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _fullNameCtrl,
            decoration: const InputDecoration(labelText: 'Nombre completo *'),
            validator: OnboardingValidator.validateFullName,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _ciCtrl,
            decoration: const InputDecoration(
              labelText: 'Cédula de Identidad (CI) *',
            ),
            validator: OnboardingValidator.validateNationalId,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _birthDateCtrl,
            decoration: const InputDecoration(
              labelText: 'Fecha de nacimiento (YYYY-MM-DD) *',
              hintText: '1995-08-20',
            ),
            validator: OnboardingValidator.validateBirthDate,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _phoneCtrl,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(labelText: 'Teléfono personal *'),
            validator: OnboardingValidator.validatePhone,
          ),
          const SizedBox(height: 14),
          DropdownButtonFormField<String>(
            initialValue: _bloodType,
            decoration: const InputDecoration(labelText: 'Grupo sanguíneo *'),
            items: kBloodTypes
                .map((b) => DropdownMenuItem(value: b, child: Text(b)))
                .toList(),
            onChanged: (v) => setState(() => _bloodType = v),
            validator: OnboardingValidator.validateBloodType,
          ),
        ],
      ),
    );
  }

  Widget _buildStep2() {
    return Form(
      key: _step2Key,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _brandCtrl,
            decoration: const InputDecoration(labelText: 'Marca de motocicleta *'),
            validator: OnboardingValidator.validateMotoBrand,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _modelCtrl,
            decoration: const InputDecoration(labelText: 'Modelo *'),
            validator: OnboardingValidator.validateMotoModel,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _ccCtrl,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'Cilindrada (cc) *'),
            validator: OnboardingValidator.validateDisplacementCc,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _plateCtrl,
            textCapitalization: TextCapitalization.characters,
            decoration: const InputDecoration(labelText: 'Placa *'),
            validator: OnboardingValidator.validateMotoPlate,
          ),
        ],
      ),
    );
  }

  Widget _buildStep3() {
    return Form(
      key: _step3Key,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextFormField(
            controller: _emergNameCtrl,
            decoration: const InputDecoration(
              labelText: 'Nombre del contacto de emergencia *',
            ),
            validator: OnboardingValidator.validateEmergencyName,
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _emergPhoneCtrl,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(
              labelText: 'Teléfono de emergencia *',
            ),
            validator: (v) =>
                OnboardingValidator.validateEmergencyPhone(v, _phoneCtrl.text),
          ),
          const SizedBox(height: 14),
          TextFormField(
            controller: _emergRelationCtrl,
            decoration: const InputDecoration(
              labelText: 'Parentesco * (ej. Madre, Padre, Cónyuge)',
            ),
            validator: OnboardingValidator.validateEmergencyRelation,
          ),
        ],
      ),
    );
  }

  Widget _buildStep4(
    OnboardingState obState,
    bool hasDriverPhoto,
    bool hasMotoPhoto,
  ) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text(
          'Formatos permitidos: JPEG, PNG o WEBP (máximo 5 MB cada imagen).',
          style: AppTextStyles.bodyMuted,
        ),
        const SizedBox(height: 16),
        _PhotoUploadCard(
          title: 'Fotografía del Conductor',
          uploaded: hasDriverPhoto,
          uploading: obState.uploadingDriverPhoto,
          previewBytes: _driverPhotoPreview,
          onCamera: () => _pickAndUploadPhoto('driver_photo', ImageSource.camera),
          onGallery: () => _pickAndUploadPhoto('driver_photo', ImageSource.gallery),
        ),
        const SizedBox(height: 16),
        _PhotoUploadCard(
          title: 'Fotografía de la Motocicleta',
          uploaded: hasMotoPhoto,
          uploading: obState.uploadingMotoPhoto,
          previewBytes: _motoPhotoPreview,
          onCamera: () => _pickAndUploadPhoto('moto_photo', ImageSource.camera),
          onGallery: () => _pickAndUploadPhoto('moto_photo', ImageSource.gallery),
        ),
      ],
    );
  }

  Widget _buildStep5(bool hasDriverPhoto, bool hasMotoPhoto) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('Resumen de Postulación', style: AppTextStyles.sectionTitle),
        const SizedBox(height: 12),
        _SummaryRow('Nombre', _fullNameCtrl.text.trim()),
        _SummaryRow('CI', _ciCtrl.text.trim()),
        _SummaryRow('Nacimiento', _birthDateCtrl.text.trim()),
        _SummaryRow('Teléfono', _phoneCtrl.text.trim()),
        _SummaryRow('Tipo de sangre', _bloodType ?? '—'),
        const Divider(height: 24),
        _SummaryRow(
          'Motocicleta',
          '${_brandCtrl.text.trim()} ${_modelCtrl.text.trim()} (${_ccCtrl.text.trim()} cc)',
        ),
        _SummaryRow('Placa', _plateCtrl.text.trim().toUpperCase()),
        const Divider(height: 24),
        _SummaryRow('Emergencia', _emergNameCtrl.text.trim()),
        _SummaryRow('Tel. Emergencia', _emergPhoneCtrl.text.trim()),
        _SummaryRow('Parentesco', _emergRelationCtrl.text.trim()),
        const Divider(height: 24),
        _SummaryRow(
          'Foto Conductor',
          hasDriverPhoto ? 'Cargada correctamente' : 'Faltante',
        ),
        _SummaryRow(
          'Foto Motocicleta',
          hasMotoPhoto ? 'Cargada correctamente' : 'Faltante',
        ),
      ],
    );
  }
}

class _PhotoUploadCard extends StatelessWidget {
  const _PhotoUploadCard({
    required this.title,
    required this.uploaded,
    required this.uploading,
    required this.previewBytes,
    required this.onCamera,
    required this.onGallery,
  });

  final String title;
  final bool uploaded;
  final bool uploading;
  final Uint8List? previewBytes;
  final VoidCallback onCamera;
  final VoidCallback onGallery;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.background,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: uploaded ? AppColors.success : AppColors.border,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(title, style: AppTextStyles.cardTitle),
              StatusBadge(
                label: uploading
                    ? 'SUBIENDO...'
                    : uploaded
                        ? 'CARGADA'
                        : 'PENDIENTE',
                tone: uploading
                    ? StatusTone.info
                    : uploaded
                        ? StatusTone.success
                        : StatusTone.warning,
                compact: true,
              ),
            ],
          ),
          if (previewBytes != null) ...[
            const SizedBox(height: 10),
            ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Image.memory(
                previewBytes!,
                height: 150,
                fit: BoxFit.cover,
              ),
            ),
          ],
          if (uploading) ...[
            const SizedBox(height: 10),
            const LinearProgressIndicator(),
          ],
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: uploading ? null : onCamera,
                  icon: const Icon(Icons.camera_alt_outlined, size: 18),
                  label: const Text('Cámara'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: uploading ? null : onGallery,
                  icon: const Icon(Icons.photo_library_outlined, size: 18),
                  label: const Text('Galería'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _SummaryRow extends StatelessWidget {
  const _SummaryRow(this.label, this.value);

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 120,
            child: Text(label, style: AppTextStyles.bodyMuted),
          ),
          Expanded(
            child: Text(
              value.isEmpty ? '—' : value,
              style: AppTextStyles.body,
            ),
          ),
        ],
      ),
    );
  }
}
