enum BalanceResultType {
  motojatPaga,
  motoqueroRinde,
  conciliado;

  static BalanceResultType fromRaw(String? raw) {
    switch ((raw ?? '').toLowerCase().trim()) {
      case 'motojat_paga':
        return BalanceResultType.motojatPaga;
      case 'motoquero_rinde':
        return BalanceResultType.motoqueroRinde;
      default:
        return BalanceResultType.conciliado;
    }
  }
}

enum SettlementFilter {
  all('Todas'),
  closed('Cerradas'),
  voided('Anuladas');

  const SettlementFilter(this.label);
  final String label;
}

/// Resumen financiero calculado exclusivamente por PostgreSQL (`get_driver_cash_summary`).
class DriverCashSummary {
  const DriverCashSummary({
    required this.period,
    required this.onlyPending,
    required this.totalRides,
    required this.grossAmount,
    required this.driverShare80,
    required this.centralShare20,
    required this.cashAmount,
    required this.qrAmount,
    required this.ticketAmount,
    required this.ticketPendingAmount,
    required this.ticketSettledAmount,
    required this.netBalance,
    required this.resultType,
    required this.resultAmount,
  });

  final String period;
  final bool onlyPending;
  final int totalRides;
  final double grossAmount;
  final double driverShare80;
  final double centralShare20;
  final double cashAmount;
  final double qrAmount;
  final double ticketAmount;
  final double ticketPendingAmount;
  final double ticketSettledAmount;
  final double netBalance;
  final BalanceResultType resultType;
  final double resultAmount;

  factory DriverCashSummary.fromRpc(Map<String, dynamic> map) {
    double toDouble(dynamic v) => v is num ? v.toDouble() : 0.0;
    int toInt(dynamic v) => v is num ? v.toInt() : 0;
    return DriverCashSummary(
      period: (map['period'] as String?) ?? 'all',
      onlyPending: map['only_pending'] == true,
      totalRides: toInt(map['total_rides']),
      grossAmount: toDouble(map['gross_amount']),
      driverShare80: toDouble(map['driver_share_80']),
      centralShare20: toDouble(map['central_share_20']),
      cashAmount: toDouble(map['cash_amount']),
      qrAmount: toDouble(map['qr_amount']),
      ticketAmount: toDouble(map['ticket_amount']),
      ticketPendingAmount: toDouble(map['ticket_pending_amount']),
      ticketSettledAmount: toDouble(map['ticket_settled_amount']),
      netBalance: toDouble(map['net_balance']),
      resultType: BalanceResultType.fromRaw(map['result_type'] as String?),
      resultAmount: toDouble(map['result_amount']),
    );
  }
}

class DriverSettlementSummary {
  const DriverSettlementSummary({
    required this.id,
    required this.driverId,
    required this.totalRides,
    required this.grossAmount,
    required this.driverBaseShare,
    required this.cashCollected,
    required this.qrCollected,
    required this.ticketCollected,
    required this.bonusAmount,
    required this.discountAmount,
    required this.finalNetBalance,
    required this.resultType,
    required this.settlementStatus,
    required this.paymentStatus,
    this.periodStart,
    this.periodEnd,
    this.cutoffAt,
    this.discountReason,
    this.paidAt,
    this.renditionReference,
    this.renditionReceivedAt,
    this.voidReason,
    this.voidedAt,
    this.createdAt,
  });

  final String id;
  final String driverId;
  final int totalRides;
  final double grossAmount;
  final double driverBaseShare;
  final double cashCollected;
  final double qrCollected;
  final double ticketCollected;
  final double bonusAmount;
  final double discountAmount;
  final double finalNetBalance;
  final BalanceResultType resultType;
  final String settlementStatus;
  final String paymentStatus;
  final String? periodStart;
  final String? periodEnd;
  final String? cutoffAt;
  final String? discountReason;
  final String? paidAt;
  final String? renditionReference;
  final String? renditionReceivedAt;
  final String? voidReason;
  final String? voidedAt;
  final String? createdAt;

  bool get isVoided => settlementStatus == 'voided';
  bool get isDraft => settlementStatus == 'draft';

  factory DriverSettlementSummary.fromMap(Map<String, dynamic> map) {
    double toDouble(dynamic v) => v is num ? v.toDouble() : 0.0;
    int toInt(dynamic v) => v is num ? v.toInt() : 0;
    return DriverSettlementSummary(
      id: map['id'] as String,
      driverId: (map['driver_id'] as String?) ?? '',
      totalRides: toInt(map['total_rides']),
      grossAmount: toDouble(map['gross_amount']),
      driverBaseShare: toDouble(map['driver_base_share']),
      cashCollected: toDouble(map['cash_collected']),
      qrCollected: toDouble(map['qr_collected']),
      ticketCollected: toDouble(map['ticket_collected']),
      bonusAmount: toDouble(map['bonus_amount']),
      discountAmount: toDouble(map['discount_amount']),
      finalNetBalance: toDouble(map['final_net_balance']),
      resultType: BalanceResultType.fromRaw(map['result_type'] as String?),
      settlementStatus:
          (map['settlement_status'] as String?)?.toLowerCase() ?? 'unknown',
      paymentStatus:
          (map['payment_status'] as String?)?.toLowerCase() ?? 'pending_payment',
      periodStart: map['period_start'] as String?,
      periodEnd: map['period_end'] as String?,
      cutoffAt: map['cutoff_at'] as String?,
      discountReason: map['discount_reason'] as String?,
      paidAt: map['paid_at'] as String?,
      renditionReference: map['rendition_reference'] as String?,
      renditionReceivedAt: map['rendition_received_at'] as String?,
      voidReason: map['void_reason'] as String?,
      voidedAt: map['voided_at'] as String?,
      createdAt: map['created_at'] as String?,
    );
  }
}

class DriverSettlementItemDetail {
  const DriverSettlementItemDetail({
    required this.id,
    required this.settlementId,
    required this.rideId,
    required this.fareAmountSnapshot,
    required this.driverPctSnapshot,
    required this.driverShareSnapshot,
    required this.paymentMethodSnapshot,
    required this.isVoided,
    this.ticketId,
    this.rideCreatedAt,
    this.rideCode,
    this.pickupAddress,
    this.destinationAddress,
  });

  final String id;
  final String settlementId;
  final String rideId;
  final double fareAmountSnapshot;
  final double driverPctSnapshot;
  final double driverShareSnapshot;
  final String paymentMethodSnapshot;
  final bool isVoided;
  final String? ticketId;
  final String? rideCreatedAt;
  final String? rideCode;
  final String? pickupAddress;
  final String? destinationAddress;

  factory DriverSettlementItemDetail.fromMap(Map<String, dynamic> map) {
    double toDouble(dynamic v) => v is num ? v.toDouble() : 0.0;
    final rideRaw = map['ride'];
    final rideMap =
        rideRaw is Map ? Map<String, dynamic>.from(rideRaw) : null;
    return DriverSettlementItemDetail(
      id: map['id'] as String,
      settlementId: (map['settlement_id'] as String?) ?? '',
      rideId: (map['ride_id'] as String?) ?? '',
      fareAmountSnapshot: toDouble(map['fare_amount_snapshot']),
      driverPctSnapshot: toDouble(map['driver_pct_snapshot']),
      driverShareSnapshot: toDouble(map['driver_share_snapshot']),
      paymentMethodSnapshot:
          (map['payment_method_snapshot'] as String?) ?? '-',
      isVoided: map['is_voided'] == true,
      ticketId: map['ticket_id'] as String?,
      rideCreatedAt: map['ride_created_at'] as String?,
      rideCode: rideMap?['ride_code'] as String?,
      pickupAddress: rideMap?['pickup_address'] as String?,
      destinationAddress: rideMap?['destination_address'] as String?,
    );
  }
}

class DriverSettlementsCursor {
  const DriverSettlementsCursor({
    required this.createdAt,
    required this.id,
  });

  final String createdAt;
  final String id;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is DriverSettlementsCursor &&
          runtimeType == other.runtimeType &&
          createdAt == other.createdAt &&
          id == other.id;

  @override
  int get hashCode => Object.hash(createdAt, id);
}

class DriverSettlementsPage {
  const DriverSettlementsPage({
    required this.items,
    required this.hasMore,
    this.nextCursor,
  });

  final List<DriverSettlementSummary> items;
  final bool hasMore;
  final DriverSettlementsCursor? nextCursor;
}
