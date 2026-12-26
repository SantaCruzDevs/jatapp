double? _asDouble(dynamic value) {
  if (value == null) return null;
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value.trim());
  return null;
}

int _asInt(dynamic value, [int fallback = 0]) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value.trim()) ?? fallback;
  return fallback;
}

DateTime? _asDateTime(dynamic value) {
  if (value is! String) return null;
  final trimmed = value.trim();
  if (trimmed.isEmpty) return null;
  return DateTime.tryParse(trimmed)?.toUtc();
}

String _asTrimmedString(dynamic value, [String fallback = '']) {
  if (value is String) {
    final trimmed = value.trim();
    return trimmed.isNotEmpty ? trimmed : fallback;
  }
  return fallback;
}

String? _asNullableString(dynamic value) {
  if (value is! String) return null;
  final trimmed = value.trim();
  return trimmed.isNotEmpty ? trimmed : null;
}

class CorporateDestination {
  const CorporateDestination({
    required this.id,
    required this.label,
    required this.originAddress,
    required this.destinationAddress,
    required this.baseFare,
    this.tariffSource,
  });

  final String id;
  final String label;
  final String originAddress;
  final String destinationAddress;
  final double baseFare;
  final String? tariffSource;

  factory CorporateDestination.fromJson(Map<String, dynamic> json) {
    return CorporateDestination(
      id: _asTrimmedString(json['id']),
      label: _asTrimmedString(json['label'], 'Destino contractual'),
      originAddress: _asTrimmedString(json['origin_address']),
      destinationAddress: _asTrimmedString(json['destination_address']),
      baseFare: _asDouble(json['base_fare']) ?? 0,
      tariffSource: _asNullableString(json['tariff_source']),
    );
  }
}

class CorporateFavoriteDriver {
  const CorporateFavoriteDriver({
    required this.driverId,
    required this.isEligibleNow,
    required this.movilNumber,
    required this.fullName,
    this.vehicleType,
    this.vehiclePlate,
    this.status,
  });

  final String driverId;
  final bool isEligibleNow;
  final String movilNumber;
  final String fullName;
  final String? vehicleType;
  final String? vehiclePlate;
  final String? status;

  factory CorporateFavoriteDriver.fromJson(Map<String, dynamic> json) {
    final driver = json['driver'] as Map<String, dynamic>? ?? const {};
    final profile = driver['profile'] as Map<String, dynamic>? ?? const {};
    final driverId = _asTrimmedString(
      json['driver_id'],
      _asTrimmedString(driver['id']),
    );
    return CorporateFavoriteDriver(
      driverId: driverId,
      isEligibleNow: json['is_eligible_now'] == true,
      movilNumber: _asTrimmedString(driver['movil_number'], 'N/A'),
      fullName: _asTrimmedString(profile['full_name'], 'Motoquero favorito'),
      vehicleType: _asNullableString(driver['vehicle_type']),
      vehiclePlate: _asNullableString(driver['vehicle_plate']),
      status: _asNullableString(driver['status']),
    );
  }
}

class CorporateRideQuote {
  const CorporateRideQuote({
    required this.id,
    required this.quoteSource,
    required this.proposedFare,
    required this.quoteStatus,
    this.expiresAt,
    this.createdAt,
    this.respondedAt,
    this.isExpired = false,
  });

  final String id;
  final String quoteSource;
  final double proposedFare;
  final String quoteStatus;
  final DateTime? expiresAt;
  final DateTime? createdAt;
  final DateTime? respondedAt;
  final bool isExpired;

  bool get isPending =>
      (quoteStatus == 'PENDING_RESPONSE' || quoteStatus == 'PENDING') &&
      !isExpired;

  factory CorporateRideQuote.fromJson(Map<String, dynamic> json) {
    return CorporateRideQuote(
      id: _asTrimmedString(json['id']),
      quoteSource: _asTrimmedString(json['quote_source'], 'CENTRAL_MANUAL'),
      proposedFare: _asDouble(json['proposed_fare']) ?? 0,
      quoteStatus: _asTrimmedString(json['quote_status'], 'PENDING_RESPONSE'),
      expiresAt: _asDateTime(json['expires_at']),
      createdAt: _asDateTime(json['created_at']),
      respondedAt: _asDateTime(json['responded_at']),
      isExpired: json['is_expired'] == true,
    );
  }
}

class CorporateDriverReservation {
  const CorporateDriverReservation({
    required this.id,
    required this.driverId,
    required this.status,
    this.reservationExpiresAt,
    this.isExpired = false,
  });

  final String id;
  final String driverId;
  final String status;
  final DateTime? reservationExpiresAt;
  final bool isExpired;

  bool get isActive => status == 'ACTIVE' && !isExpired;

  factory CorporateDriverReservation.fromJson(Map<String, dynamic> json) {
    return CorporateDriverReservation(
      id: _asTrimmedString(json['id']),
      driverId: _asTrimmedString(json['driver_id']),
      status: _asTrimmedString(json['status']),
      reservationExpiresAt: _asDateTime(json['reservation_expires_at']),
      isExpired: json['is_expired'] == true,
    );
  }
}

class CorporateAssignedDriver {
  const CorporateAssignedDriver({
    required this.id,
    required this.movilNumber,
    required this.fullName,
    this.vehicleType,
    this.vehiclePlate,
    this.phone,
  });

  final String id;
  final String movilNumber;
  final String fullName;
  final String? vehicleType;
  final String? vehiclePlate;
  final String? phone;

  factory CorporateAssignedDriver.fromJson(Map<String, dynamic> json) {
    final profile = json['profile'] as Map<String, dynamic>? ?? const {};
    return CorporateAssignedDriver(
      id: _asTrimmedString(json['id']),
      movilNumber: _asTrimmedString(json['movil_number'], 'N/A'),
      fullName: _asTrimmedString(
        profile['full_name'],
        _asTrimmedString(json['full_name'], 'Motoquero asignado'),
      ),
      vehicleType: _asNullableString(json['vehicle_type']),
      vehiclePlate: _asNullableString(json['vehicle_plate']),
      phone: _asNullableString(profile['phone']) ??
          _asNullableString(json['phone']),
    );
  }
}

class CorporateDigitalTicket {
  const CorporateDigitalTicket({
    required this.id,
    required this.ticketNumber,
    required this.rideId,
    required this.rideCode,
    required this.companyName,
    required this.pickupAddress,
    required this.destinationAddress,
    required this.fareAmount,
    required this.paymentMethod,
    this.companyNit,
    this.requesterName,
    this.driverMovilNumber,
    this.driverName,
    this.issuedAt,
    this.completedAt,
    this.verificationCode,
  });

  final String id;
  final String ticketNumber;
  final String rideId;
  final String rideCode;
  final String companyName;
  final String? companyNit;
  final String? requesterName;
  final String pickupAddress;
  final String destinationAddress;
  final String? driverMovilNumber;
  final String? driverName;
  final double fareAmount;
  final String paymentMethod;
  final DateTime? issuedAt;
  final DateTime? completedAt;
  final String? verificationCode;

  factory CorporateDigitalTicket.fromJson(Map<String, dynamic> json) {
    final company = json['company'] as Map<String, dynamic>? ?? const {};
    final ride = json['ride'] as Map<String, dynamic>? ?? const {};
    final driver = json['driver'] as Map<String, dynamic>? ?? const {};
    return CorporateDigitalTicket(
      id: _asTrimmedString(json['id']),
      ticketNumber: _asTrimmedString(
        json['ticket_number'],
        _asTrimmedString(json['code'], 'TKT'),
      ),
      rideId: _asTrimmedString(json['ride_id'], _asTrimmedString(ride['id'])),
      rideCode: _asTrimmedString(
        json['ride_code'],
        _asTrimmedString(ride['ride_code'], '-'),
      ),
      companyName: _asTrimmedString(
        json['company_name'],
        _asTrimmedString(company['trade_name'],
            _asTrimmedString(company['business_name'], 'Empresa')),
      ),
      companyNit: _asNullableString(json['company_nit']) ??
          _asNullableString(company['nit']),
      requesterName: _asNullableString(json['requester_name']) ??
          _asNullableString(json['recipient_name']),
      pickupAddress: _asTrimmedString(
        json['pickup_address'],
        _asTrimmedString(ride['pickup_address'], '-'),
      ),
      destinationAddress: _asTrimmedString(
        json['destination_address'],
        _asTrimmedString(ride['destination_address'], '-'),
      ),
      driverMovilNumber: _asNullableString(json['driver_movil_number']) ??
          _asNullableString(driver['movil_number']),
      driverName: _asNullableString(json['driver_name']) ??
          _asNullableString(driver['full_name']),
      fareAmount: _asDouble(json['fare_amount']) ??
          _asDouble(json['total_fare']) ??
          _asDouble(ride['total_fare']) ??
          0,
      paymentMethod: _asTrimmedString(
        json['payment_method'],
        _asTrimmedString(ride['payment_method'], 'Ticket'),
      ),
      issuedAt: _asDateTime(json['issued_at']) ?? _asDateTime(json['created_at']),
      completedAt: _asDateTime(json['completed_at']),
      verificationCode: _asNullableString(json['verification_code']),
    );
  }
}

class CorporateRide {
  const CorporateRide({
    required this.id,
    required this.rideCode,
    required this.status,
    required this.fareStatus,
    required this.effectiveFareStatus,
    required this.pickupAddress,
    required this.destinationAddress,
    required this.paymentMethod,
    required this.initialFare,
    required this.totalFare,
    this.cargoDescription,
    this.recipientName,
    this.observations,
    this.isContractual = false,
    this.matchedDestinationLabel,
    this.createdAt,
    this.updatedAt,
    this.completedAt,
    this.cancelledAt,
    this.cancellationReason,
    this.activeQuote,
    this.activeReservation,
    this.driver,
    this.corporateTicket,
  });

  final String id;
  final String rideCode;
  final String status;
  final String fareStatus;
  final String effectiveFareStatus;
  final String pickupAddress;
  final String destinationAddress;
  final String? cargoDescription;
  final String? recipientName;
  final String? observations;
  final String paymentMethod;
  final double initialFare;
  final double totalFare;
  final bool isContractual;
  final String? matchedDestinationLabel;
  final DateTime? createdAt;
  final DateTime? updatedAt;
  final DateTime? completedAt;
  final DateTime? cancelledAt;
  final String? cancellationReason;
  final CorporateRideQuote? activeQuote;
  final CorporateDriverReservation? activeReservation;
  final CorporateAssignedDriver? driver;
  final Map<String, dynamic>? corporateTicket;

  bool get isActive =>
      status != 'completed' && status != 'cancelled' && status != 'rejected';

  bool get hasDigitalTicket =>
      corporateTicket != null ||
      (status == 'completed' && paymentMethod.toLowerCase() == 'ticket');

  factory CorporateRide.fromJson(Map<String, dynamic> json) {
    final activeQuoteMap = json['active_quote'] as Map<String, dynamic>?;
    final activeResMap = json['active_reservation'] as Map<String, dynamic>?;
    final driverMap = json['driver'] as Map<String, dynamic>?;
    final fareStatus = _asTrimmedString(json['fare_status'], 'confirmed');
    final effectiveFareStatus =
        _asTrimmedString(json['effective_fare_status'], fareStatus);

    return CorporateRide(
      id: _asTrimmedString(json['id']),
      rideCode: _asTrimmedString(json['ride_code'], 'SIN-CODIGO'),
      status: _asTrimmedString(json['status'], 'pending'),
      fareStatus: fareStatus,
      effectiveFareStatus: effectiveFareStatus,
      pickupAddress: _asTrimmedString(json['pickup_address'], '-'),
      destinationAddress: _asTrimmedString(json['destination_address'], '-'),
      cargoDescription: _asNullableString(json['cargo_description']),
      recipientName: _asNullableString(json['recipient_name']),
      observations: _asNullableString(json['observations']),
      paymentMethod: _asTrimmedString(json['payment_method'], 'Efectivo'),
      initialFare: _asDouble(json['initial_fare']) ?? 0,
      totalFare: _asDouble(json['total_fare']) ?? 0,
      isContractual: json['is_contractual'] == true,
      matchedDestinationLabel:
          _asNullableString(json['matched_destination_label']),
      createdAt: _asDateTime(json['created_at']),
      updatedAt: _asDateTime(json['updated_at']),
      completedAt: _asDateTime(json['completed_at']),
      cancelledAt: _asDateTime(json['cancelled_at']),
      cancellationReason: _asNullableString(json['cancellation_reason']),
      activeQuote: activeQuoteMap != null
          ? CorporateRideQuote.fromJson(activeQuoteMap)
          : null,
      activeReservation: activeResMap != null
          ? CorporateDriverReservation.fromJson(activeResMap)
          : null,
      driver: driverMap != null
          ? CorporateAssignedDriver.fromJson(driverMap)
          : null,
      corporateTicket: json['corporate_ticket'] as Map<String, dynamic>?,
    );
  }
}

class CorporateRidesPagination {
  const CorporateRidesPagination({
    required this.page,
    required this.pageSize,
    required this.totalCount,
    required this.unfilteredTotalCount,
    required this.totalPages,
  });

  final int page;
  final int pageSize;
  final int totalCount;
  final int unfilteredTotalCount;
  final int totalPages;

  factory CorporateRidesPagination.fromJson(Map<String, dynamic> json) {
    return CorporateRidesPagination(
      page: _asInt(json['page'], 1),
      pageSize: _asInt(json['pageSize'], 20),
      totalCount: _asInt(json['totalCount'], 0),
      unfilteredTotalCount: _asInt(json['unfilteredTotalCount'], 0),
      totalPages: _asInt(json['totalPages'], 1),
    );
  }
}

class CorporateRidesPageResult {
  const CorporateRidesPageResult({
    required this.rides,
    required this.pagination,
  });

  final List<CorporateRide> rides;
  final CorporateRidesPagination pagination;
}

class CreateCorporateRideInput {
  const CreateCorporateRideInput({
    required this.pickupAddress,
    required this.destinationAddress,
    required this.cargoDescription,
    required this.recipientName,
    required this.observations,
    required this.paymentMethod,
    this.destinationId,
    this.preferredDriverId,
  });

  final String pickupAddress;
  final String destinationAddress;
  final String cargoDescription;
  final String recipientName;
  final String observations;
  final String paymentMethod;
  final String? destinationId;
  final String? preferredDriverId;

  Map<String, dynamic> toJson() {
    return {
      'pickup_address': pickupAddress,
      'destination_address': destinationAddress,
      'cargo_description': cargoDescription,
      'recipient_name': recipientName,
      'observations': observations.trim(),
      'payment_method': paymentMethod,
      if (destinationId != null && destinationId!.isNotEmpty)
        'destination_id': destinationId,
      if (preferredDriverId != null && preferredDriverId!.isNotEmpty)
        'preferred_driver_id': preferredDriverId,
    };
  }
}

class FavoriteAssignmentOutcome {
  const FavoriteAssignmentOutcome({
    required this.success,
    required this.assigned,
    this.reserved = false,
    this.farePending = false,
    this.driverId,
    this.movilNumber,
    this.driverName,
    this.reservationExpiresAt,
    this.reason,
  });

  final bool success;
  final bool assigned;
  final bool reserved;
  final bool farePending;
  final String? driverId;
  final String? movilNumber;
  final String? driverName;
  final DateTime? reservationExpiresAt;
  final String? reason;

  factory FavoriteAssignmentOutcome.fromJson(Map<String, dynamic> json) {
    return FavoriteAssignmentOutcome(
      success: json['success'] == true,
      assigned: json['assigned'] == true,
      reserved: json['reserved'] == true,
      farePending: json['fare_pending'] == true,
      driverId: _asNullableString(json['driver_id']),
      movilNumber: _asNullableString(json['movil_number']),
      driverName: _asNullableString(json['driver_name']),
      reservationExpiresAt: _asDateTime(json['reservation_expires_at']),
      reason: _asNullableString(json['reason']),
    );
  }
}

class CreateCorporateRideResult {
  const CreateCorporateRideResult({
    required this.ride,
    required this.message,
    required this.fareStatus,
    required this.isContractual,
    this.matchedDestinationLabel,
    this.favoriteAssignment,
  });

  final CorporateRide ride;
  final String message;
  final String fareStatus;
  final bool isContractual;
  final String? matchedDestinationLabel;
  final FavoriteAssignmentOutcome? favoriteAssignment;

  factory CreateCorporateRideResult.fromJson(Map<String, dynamic> json) {
    final rideMap = json['ride'] as Map<String, dynamic>? ?? const {};
    final favMap = json['favorite_assignment'] as Map<String, dynamic>?;
    return CreateCorporateRideResult(
      ride: CorporateRide.fromJson(rideMap),
      message: _asTrimmedString(json['message'], 'Carrera solicitada correctamente.'),
      fareStatus: _asTrimmedString(json['fare_status'], 'confirmed'),
      isContractual: json['is_contractual'] == true,
      matchedDestinationLabel:
          _asNullableString(json['matched_destination_label']),
      favoriteAssignment: favMap != null
          ? FavoriteAssignmentOutcome.fromJson(favMap)
          : null,
    );
  }
}

class QuoteResponseResult {
  const QuoteResponseResult({
    required this.success,
    required this.rideId,
    required this.quoteId,
    required this.decision,
    required this.fareStatus,
    required this.rideStatus,
    required this.initialFare,
    required this.totalFare,
    this.assignedOnAccept = false,
    this.driverId,
    this.movilNumber,
    this.reservationOutcome,
  });

  final bool success;
  final String rideId;
  final String quoteId;
  final String decision;
  final String fareStatus;
  final String rideStatus;
  final double initialFare;
  final double totalFare;
  final bool assignedOnAccept;
  final String? driverId;
  final String? movilNumber;
  final String? reservationOutcome;

  factory QuoteResponseResult.fromJson(Map<String, dynamic> json) {
    return QuoteResponseResult(
      success: json['success'] == true,
      rideId: _asTrimmedString(json['ride_id']),
      quoteId: _asTrimmedString(json['quote_id']),
      decision: _asTrimmedString(json['decision']),
      fareStatus: _asTrimmedString(json['fare_status']),
      rideStatus: _asTrimmedString(json['ride_status']),
      initialFare: _asDouble(json['initial_fare']) ?? 0,
      totalFare: _asDouble(json['total_fare']) ?? 0,
      assignedOnAccept: json['assigned_on_accept'] == true,
      driverId: _asNullableString(json['driver_id']),
      movilNumber: _asNullableString(json['movil_number']),
      reservationOutcome: _asNullableString(json['reservation_outcome']),
    );
  }
}

class CorporateActiveSyncRide {
  const CorporateActiveSyncRide({
    required this.id,
    required this.rideCode,
    required this.status,
    required this.fareStatus,
    required this.effectiveFareStatus,
    required this.initialFare,
    required this.totalFare,
    this.activeQuoteId,
    this.proposedFare,
    this.quoteExpiresAt,
    this.reservationStatus,
    this.reservationExpiresAt,
    this.driverMovilNumber,
    this.updatedAt,
  });

  final String id;
  final String rideCode;
  final String status;
  final String fareStatus;
  final String effectiveFareStatus;
  final double initialFare;
  final double totalFare;
  final String? activeQuoteId;
  final double? proposedFare;
  final DateTime? quoteExpiresAt;
  final String? reservationStatus;
  final DateTime? reservationExpiresAt;
  final String? driverMovilNumber;
  final DateTime? updatedAt;

  factory CorporateActiveSyncRide.fromJson(Map<String, dynamic> json) {
    final fareStatus = _asTrimmedString(json['fare_status'], 'confirmed');
    return CorporateActiveSyncRide(
      id: _asTrimmedString(json['id']),
      rideCode: _asTrimmedString(json['ride_code'], 'SIN-CODIGO'),
      status: _asTrimmedString(json['status'], 'pending'),
      fareStatus: fareStatus,
      effectiveFareStatus:
          _asTrimmedString(json['effective_fare_status'], fareStatus),
      initialFare: _asDouble(json['initial_fare']) ?? 0,
      totalFare: _asDouble(json['total_fare']) ?? 0,
      activeQuoteId: _asNullableString(json['active_quote_id']),
      proposedFare: _asDouble(json['proposed_fare']),
      quoteExpiresAt: _asDateTime(json['quote_expires_at']),
      reservationStatus: _asNullableString(json['reservation_status']),
      reservationExpiresAt: _asDateTime(json['reservation_expires_at']),
      driverMovilNumber: _asNullableString(json['driver_movil_number']),
      updatedAt: _asDateTime(json['updated_at']),
    );
  }
}

class CorporateActiveSyncResult {
  const CorporateActiveSyncResult({
    required this.notModified,
    this.etag,
    this.serverTime,
    this.rides = const [],
  });

  final bool notModified;
  final String? etag;
  final DateTime? serverTime;
  final List<CorporateActiveSyncRide> rides;
}
