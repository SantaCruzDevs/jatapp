import '../../auth/domain/driver_session.dart';
import 'corporate_ride_models.dart';

class CorporateContextPayload {
  const CorporateContextPayload({
    required this.profile,
    int? destinationCount,
    int? favoriteDriverCount,
    this.destinations = const [],
    this.favoriteDrivers = const [],
  })  : _destinationCount = destinationCount,
        _favoriteDriverCount = favoriteDriverCount;

  final CorporateProfileInfo profile;
  final int? _destinationCount;
  final int? _favoriteDriverCount;
  final List<CorporateDestination> destinations;
  final List<CorporateFavoriteDriver> favoriteDrivers;

  int get destinationCount => _destinationCount ?? destinations.length;
  int get favoriteDriverCount => _favoriteDriverCount ?? favoriteDrivers.length;

  List<CorporateFavoriteDriver> get eligibleFavoriteDrivers =>
      favoriteDrivers.where((d) => d.isEligibleNow).toList(growable: false);

  factory CorporateContextPayload.fromJson(
    Map<String, dynamic> json, {
    required bool mustChangePassword,
    DateTime? tokenValidAfter,
  }) {
    final company = json['company'] as Map<String, dynamic>? ?? const {};
    final userProfile =
        json['userProfile'] as Map<String, dynamic>? ?? const {};

    final corporateRole =
        CorporateRole.tryParse(json['corporateRole'] as String?);
    if (corporateRole == null) {
      throw const FormatException(
        'Rol corporativo no autorizado o desconocido en respuesta BFF.',
      );
    }

    final companyId = (company['id'] as String? ?? '').trim();
    final rootCompanyId = (json['rootCompanyId'] as String? ?? '').trim();
    final businessName = (company['business_name'] as String? ?? '').trim();
    final tradeName = (company['trade_name'] as String? ?? '').trim();
    final companyName = tradeName.isNotEmpty ? tradeName : businessName;
    final profileId = (userProfile['id'] as String? ?? '').trim();
    final fullName =
        (userProfile['full_name'] as String? ?? '').trim().isNotEmpty
            ? (userProfile['full_name'] as String).trim()
            : 'Usuario Corporativo';
    final role = (userProfile['role'] as String? ?? 'CLIENT_USER').trim();

    if (companyId.isEmpty || rootCompanyId.isEmpty || profileId.isEmpty) {
      throw const FormatException(
        'Contexto corporativo incompleto recibido desde el servidor.',
      );
    }

    final rawDestinations = json['destinations'] as List<dynamic>? ?? const [];
    final rawFavoriteDrivers =
        json['favoriteDrivers'] as List<dynamic>? ?? const [];

    final parsedDestinations = rawDestinations
        .whereType<Map<String, dynamic>>()
        .map(CorporateDestination.fromJson)
        .where((d) => d.id.isNotEmpty)
        .toList(growable: false);

    final parsedFavoriteDrivers = rawFavoriteDrivers
        .whereType<Map<String, dynamic>>()
        .map(CorporateFavoriteDriver.fromJson)
        .where((d) => d.driverId.isNotEmpty)
        .toList(growable: false);

    return CorporateContextPayload(
      profile: CorporateProfileInfo(
        profileId: profileId,
        fullName: fullName,
        phone: (userProfile['phone'] as String?)?.trim(),
        role: role,
        isActive: true,
        mustChangePassword: mustChangePassword,
        companyId: companyId,
        rootCompanyId: rootCompanyId,
        companyName: companyName,
        businessName: businessName,
        nit: (company['nit'] as String?)?.trim(),
        corporateRole: corporateRole,
        ticketAllowed: json['ticketAllowed'] == true,
        favoriteDriversEnabled: json['favoriteDriversEnabled'] == true,
        contractWarning: (json['contractWarning'] as String?)?.trim(),
        tokenValidAfter: tokenValidAfter,
      ),
      destinationCount: parsedDestinations.isNotEmpty
          ? parsedDestinations.length
          : rawDestinations.length,
      favoriteDriverCount: parsedFavoriteDrivers.isNotEmpty
          ? parsedFavoriteDrivers.length
          : rawFavoriteDrivers.length,
      destinations: parsedDestinations,
      favoriteDrivers: parsedFavoriteDrivers,
    );
  }
}

class InvitationAcceptanceResult {
  const InvitationAcceptanceResult({
    required this.success,
    this.corporateRole,
  });

  final bool success;
  final CorporateRole? corporateRole;
}
