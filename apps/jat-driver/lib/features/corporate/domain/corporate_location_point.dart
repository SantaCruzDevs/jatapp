/// Abstracción de punto geográfico/dirección para solicitudes corporativas.
///
/// Permite operar hoy con selección manual o tarifario contractual y
/// conectarse en el futuro con un selector de mapa sin cambiar el contrato UI/BFF.
abstract interface class CorporateLocationPoint {
  String get label;
  String get address;
  double? get latitude;
  double? get longitude;
  String? get destinationId;
  bool get isContractual;
}

class ManualCorporateLocationPoint implements CorporateLocationPoint {
  const ManualCorporateLocationPoint({
    required this.address,
    String? label,
    this.latitude,
    this.longitude,
    this.destinationId,
    this.isContractual = false,
  }) : _label = label;

  final String? _label;

  @override
  final String address;

  @override
  final double? latitude;

  @override
  final double? longitude;

  @override
  final String? destinationId;

  @override
  final bool isContractual;

  @override
  String get label {
    final trimmed = _label?.trim();
    if (trimmed != null && trimmed.isNotEmpty) return trimmed;
    return address;
  }
}
