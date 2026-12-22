import '../../rides/data/supabase_ride_repository.dart';

enum TicketFilterTab {
  pending('Pendientes'),
  settled('Liquidados');

  const TicketFilterTab(this.label);
  final String label;
}

enum TicketSettlementStage {
  pendingSettlement,
  inSettlementPendingPayment,
  settledPaid,
  unknown,
}

class DriverSettlementRef {
  const DriverSettlementRef({
    required this.id,
    required this.settlementStatus,
    required this.paymentStatus,
    this.paidAt,
    this.renditionReference,
    this.renditionReceivedAt,
    this.cutoffAt,
  });

  final String id;
  final String settlementStatus;
  final String paymentStatus;
  final String? paidAt;
  final String? renditionReference;
  final String? renditionReceivedAt;
  final String? cutoffAt;

  factory DriverSettlementRef.fromMap(Map<String, dynamic> map) {
    return DriverSettlementRef(
      id: map['id'] as String,
      settlementStatus:
          (map['settlement_status'] as String?)?.toLowerCase() ?? 'unknown',
      paymentStatus:
          (map['payment_status'] as String?)?.toLowerCase() ?? 'unknown',
      paidAt: map['paid_at'] as String?,
      renditionReference: map['rendition_reference'] as String?,
      renditionReceivedAt: map['rendition_received_at'] as String?,
      cutoffAt: map['cutoff_at'] as String?,
    );
  }
}

class DriverTicketItem {
  const DriverTicketItem({
    required this.ride,
    required this.isSettled,
    this.settlementId,
    this.settlement,
  });

  final DriverRideSummary ride;
  final bool isSettled;
  final String? settlementId;
  final DriverSettlementRef? settlement;

  TicketSettlementStage get stage {
    if (!isSettled) {
      return TicketSettlementStage.pendingSettlement;
    }
    final ref = settlement;
    if (ref == null) {
      return TicketSettlementStage.unknown;
    }
    if (ref.settlementStatus == 'closed') {
      if (ref.paymentStatus == 'pending_payment' ||
          ref.paymentStatus == 'pending_rendition') {
        return TicketSettlementStage.inSettlementPendingPayment;
      }
      if (ref.paymentStatus == 'paid' ||
          ref.paymentStatus == 'rendition_received' ||
          ref.paymentStatus == 'not_applicable') {
        return TicketSettlementStage.settledPaid;
      }
    }
    return TicketSettlementStage.unknown;
  }

  String? get effectiveDateIso {
    final ref = settlement;
    if (ref == null) return null;
    if (ref.paidAt != null && ref.paidAt!.isNotEmpty) {
      return ref.paidAt;
    }
    if (ref.renditionReceivedAt != null &&
        ref.renditionReceivedAt!.isNotEmpty) {
      return ref.renditionReceivedAt;
    }
    return ref.cutoffAt;
  }

  String? get effectiveReference {
    final ref = settlement;
    if (ref == null) return null;
    if (ref.renditionReference != null &&
        ref.renditionReference!.trim().isNotEmpty) {
      return ref.renditionReference!.trim();
    }
    return null;
  }
}

class DriverTicketSummary {
  const DriverTicketSummary({
    required this.ticketPendingAmount,
    this.ticketSettledAmount = 0,
    this.ticketTotalAmount = 0,
  });

  final double ticketPendingAmount;
  final double ticketSettledAmount;
  final double ticketTotalAmount;

  factory DriverTicketSummary.fromRpc(Map<String, dynamic> map) {
    double toDouble(dynamic v) => v is num ? v.toDouble() : 0.0;
    return DriverTicketSummary(
      ticketPendingAmount: toDouble(map['ticket_pending_amount']),
      ticketSettledAmount: toDouble(map['ticket_settled_amount']),
      ticketTotalAmount: toDouble(map['ticket_amount']),
    );
  }
}

class DriverTicketsCursor {
  const DriverTicketsCursor({
    required this.createdAt,
    required this.id,
  });

  final String createdAt;
  final String id;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is DriverTicketsCursor &&
          runtimeType == other.runtimeType &&
          createdAt == other.createdAt &&
          id == other.id;

  @override
  int get hashCode => Object.hash(createdAt, id);
}

class DriverTicketsPage {
  const DriverTicketsPage({
    required this.items,
    required this.hasMore,
    this.nextCursor,
  });

  final List<DriverTicketItem> items;
  final bool hasMore;
  final DriverTicketsCursor? nextCursor;
}
