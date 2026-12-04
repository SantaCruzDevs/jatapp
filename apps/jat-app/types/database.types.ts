export type UserRole = 'SUPERADMIN' | 'ADMIN' | 'SUPERVISOR' | 'OPERATOR' | 'DRIVER' | 'CLIENT_USER';
export type DriverStatus = 'available' | 'busy' | 'offline' | 'baja';
export type RideStatus = 'pending' | 'assigned' | 'ontheway' | 'completed' | 'cancelled';
export type RidePriority = 'low' | 'medium' | 'high' | 'urgent';
export type PaymentMethod = 'Efectivo' | 'QR' | 'Ticket';

export interface Profile {
  id: string;
  full_name: string;
  phone: string | null;
  role: UserRole;
  avatar_url: string | null;
  must_change_password?: boolean;
  is_active?: boolean;
  deactivated_at?: string | null;
  deactivated_by?: string | null;
  deactivation_reason?: string | null;
  reactivated_at?: string | null;
  reactivated_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Customer {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  company_id: string | null;
  user_id: string | null;
  area: string | null;
  position: string | null;
  ci: string | null;
  address: string | null;
  is_active: boolean;
  uses_ticket_contract: boolean;
  created_at: string;
  updated_at: string;
}

export type CompanyTaxMode = 'IVA_13' | 'EFECTIVA_14_94' | 'SIN_FACTURA';
export type LegalEntityType = 'UNVERIFIED' | 'JURIDICA' | 'NATURAL';
export type TaxVerificationStatus = 'UNVERIFIED' | 'PENDING' | 'VERIFIED';
export type ContractHolderType = 'MATRIX' | 'BRANCH' | 'INDEPENDENT';
export type ContractNitSource = 'OWN' | 'INHERITED' | 'NONE';

export interface Company {
  id: string;
  business_name: string;
  trade_name: string | null;
  nit: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  primary_contact_customer_id: string | null;
  status: 'active' | 'inactive' | 'suspended';
  uses_ticket_contract: boolean;
  tax_mode?: CompanyTaxMode;
  favorite_drivers_enabled?: boolean;
  reports_enabled?: boolean;
  parent_company_id?: string | null;
  legal_entity_type?: LegalEntityType;
  responsible_name?: string | null;
  legal_representative_name?: string | null;
  tax_verification_status?: TaxVerificationStatus;
  created_at: string;
  updated_at: string;
}

export type EffectiveContractSource = 'OWN' | 'INHERITED' | 'NONE';
export type EffectiveTariffSource = 'OWN' | 'INHERITED' | 'NONE';

export interface EffectiveCompanyContractResolution {
  ticket_allowed: boolean;
  block_reason: string | null;
  contract_id: string | null;
  contract_source: EffectiveContractSource;
  contract_number: string | null;
  contract_status: string;
  warning_level: 'NONE' | 'INFO' | 'WARNING' | 'CRITICAL';
  warning_code: string;
  warning_message: string;
}

export interface CompanyDestination {
  id: string;
  company_id: string;
  label: string;
  origin_address: string | null;
  destination_address: string;
  base_fare: number;
  is_active: boolean;
  tariff_source?: EffectiveTariffSource;
  created_at: string;
  updated_at: string;
}

export interface CompanyFavoriteDriver {
  id: string;
  company_id: string;
  driver_id: string;
  notes: string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  driver?: (Driver & { profile?: Profile | null }) | null;
}

export type CompanyContractStatus = 'draft' | 'active' | 'suspended' | 'expired' | 'replaced' | 'cancelled';

export interface CompanyContract {
  id: string;
  company_id: string;
  contract_number: string | null;
  start_date: string | null;
  end_date: string | null;
  pdf_file_path: string | null;
  status: CompanyContractStatus;
  notes: string | null;
  contract_holder_name?: string | null;
  contract_holder_type?: ContractHolderType | null;
  signer_full_name?: string | null;
  signer_document?: string | null;
  visible_name_snapshot?: string | null;
  nit_snapshot?: string | null;
  nit_source_snapshot?: ContractNitSource | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  driver?: (Driver & { profile?: Profile | null }) | null;
}

export interface CompanyUser {
  id: string;
  company_id: string;
  profile_id: string;
  created_at: string;
}

export interface UserPermission {
  id: string;
  profile_id: string;
  permission_key: string;
  granted_by: string | null;
  created_at: string;
}

export interface Driver {
  id: string;
  profile_id: string | null;
  movil_number: number;
  vehicle_type: string;
  vehicle_plate: string;
  zone: string;
  rating: number;
  status: DriverStatus;
  created_at: string;
  updated_at: string;
}

export type SurchargeStatus = 'pending' | 'approved' | 'rejected' | null;

export interface Ride {
  id: string;
  ride_code: string;
  requester_company: string;
  requester_person: string;
  customer_id?: string | null;
  company_id?: string | null;
  pickup_address: string;
  destination_address: string;
  initial_fare: number;
  wait_time_minutes: number;
  wait_time_cost: number;
  total_fare: number;
  status: RideStatus;
  priority: RidePriority;
  driver_id: string | null;
  payment_method: PaymentMethod | null;
  observations: string | null;
  cargo_description?: string | null;
  surcharge_amount?: number | null;
  surcharge_reason?: string | null;
  surcharge_status?: SurchargeStatus;
  created_by: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  cancellation_reason?: string | null;
  fare_status?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RideTimeline {
  id: string;
  ride_id: string;
  status_from: string | null;
  status_to: string;
  event_title: string;
  event_description: string | null;
  actor_id: string | null;
  created_at: string;
}

export type ReassignmentReasonCategory =
  | 'PINCHADURA'
  | 'ACCIDENTE'
  | 'FALLA_MECANICA'
  | 'INDISPONIBILIDAD_MOTOQUERO'
  | 'PROBLEMA_MOVIL'
  | 'OTRO';

export interface RideReassignment {
  id: string;
  ride_id: string;
  previous_driver_id: string | null;
  previous_movil_number: number | null;
  new_driver_id: string;
  new_movil_number: number;
  reason_category: ReassignmentReasonCategory;
  reason_detail: string | null;
  reassigned_by: string;
  created_at: string;
  // Joined fields for UI reports
  ride?: Ride | null;
  previous_driver?: Driver & { profile?: Profile | null } | null;
  new_driver?: Driver & { profile?: Profile | null } | null;
  reassigned_by_profile?: Profile | null;
}

export interface DriverSettlement {
  id: string;
  settlement_code?: string | null;
  driver_id: string;
  cutoff_at?: string;
  period_start: string;
  period_end: string;
  total_rides: number;
  gross_amount: number;
  driver_commission_pct?: number;
  central_commission_pct: number;
  central_commission_amount: number;
  driver_base_share?: number;
  cash_collected?: number;
  qr_collected?: number;
  ticket_collected?: number;
  gross_net_balance?: number;
  bonus_amount?: number;
  discount_amount?: number;
  discount_reason?: string | null;
  final_net_balance?: number;
  driver_payout_amount: number;
  result_type?: 'motojat_paga' | 'motoquero_rinde' | 'conciliado';
  status: 'draft' | 'completed' | 'closed' | 'voided';
  settlement_status?: 'draft' | 'closed' | 'voided';
  payment_status?: 'pending_payment' | 'paid' | 'pending_rendition' | 'rendition_received' | 'not_applicable';
  settled_by: string | null;
  paid_at?: string | null;
  paid_by?: string | null;
  voided_at?: string | null;
  voided_by?: string | null;
  void_reason?: string | null;
  rendition_reference?: string | null;
  rendition_received_amount?: number | null;
  rendition_received_at?: string | null;
  rendition_received_by?: string | null;
  idempotency_key?: string | null;
  request_fingerprint?: string | null;
  void_idempotency_key?: string | null;
  void_request_fingerprint?: string | null;
  rendition_idempotency_key?: string | null;
  rendition_request_fingerprint?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriverSettlementItem {
  id: string;
  settlement_id: string;
  ride_id: string;
  driver_id: string;
  ride_code: string;
  requester_person: string | null;
  requester_company: string | null;
  pickup_address: string | null;
  destination_address: string | null;
  payment_method: string;
  gross_fare: number;
  driver_commission_pct: number;
  driver_share_amount: number;
  central_commission_amount: number;
  fare_amount_snapshot?: number;
  driver_pct_snapshot?: number;
  driver_share_snapshot?: number;
  payment_method_snapshot?: string;
  ticket_id?: string | null;
  ride_created_at?: string | null;
  ride?: Ride | null;
  is_voided: boolean;
  created_at: string;
}

export interface CorporateTicket {
  id: string;
  ride_id: string;
  driver_id: string;
  amount: number;
  ticket_code: string;
  status: 'pending' | 'settled' | 'cancelled';
  settlement_id: string | null;
  created_at: string;
  updated_at: string;
}

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "annual_closing_sources": {
                  Row: {
                    "annual_closing_id": string,"created_at": string,"monthly_closing_code": string,"monthly_closing_id": string,"monthly_version_number": number,"period_month": number
                  }
                  ComputedFields: never
                  Insert: {
                    "annual_closing_id": string,"created_at"?: string,"monthly_closing_code": string,"monthly_closing_id": string,"monthly_version_number": number,"period_month": number
                  }
                  Update: {
                    "annual_closing_id"?: string,"created_at"?: string,"monthly_closing_code"?: string,"monthly_closing_id"?: string,"monthly_version_number"?: number,"period_month"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "annual_closing_sources_annual_closing_id_fkey"
      columns: ["annual_closing_id"]
isOneToOne: false
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "annual_closing_sources_monthly_closing_id_fkey"
      columns: ["monthly_closing_id"]
isOneToOne: false
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    }
                  ]
                },"companies": {
                  Row: {
                    "address": string | null,"business_name": string,"created_at": string,"email": string | null,"favorite_drivers_enabled": boolean,"id": string,"nit": string | null,"phone": string | null,"primary_contact_customer_id": string | null,"reports_enabled": boolean,"status": string | null,"tax_mode": string,"trade_name": string | null,"updated_at": string,"uses_ticket_contract": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"business_name": string,"created_at"?: string,"email"?: string | null,"favorite_drivers_enabled"?: boolean,"id"?: string,"nit"?: string | null,"phone"?: string | null,"primary_contact_customer_id"?: string | null,"reports_enabled"?: boolean,"status"?: string | null,"tax_mode"?: string,"trade_name"?: string | null,"updated_at"?: string,"uses_ticket_contract"?: boolean
                  }
                  Update: {
                    "address"?: string | null,"business_name"?: string,"created_at"?: string,"email"?: string | null,"favorite_drivers_enabled"?: boolean,"id"?: string,"nit"?: string | null,"phone"?: string | null,"primary_contact_customer_id"?: string | null,"reports_enabled"?: boolean,"status"?: string | null,"tax_mode"?: string,"trade_name"?: string | null,"updated_at"?: string,"uses_ticket_contract"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "fk_companies_primary_contact"
      columns: ["primary_contact_customer_id","id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["id","company_id"]
    }
                  ]
                },"company_adjustments": {
                  Row: {
                    "adjustment_status": string,"adjustment_type": string,"amount": number,"applied_at": string | null,"applied_by": string | null,"applied_settlement_id": string | null,"approved_by": string | null,"company_id": string,"created_at": string,"id": string,"reason": string,"ride_id": string | null,"voided_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "adjustment_status"?: string,"adjustment_type"?: string,"amount": number,"applied_at"?: string | null,"applied_by"?: string | null,"applied_settlement_id"?: string | null,"approved_by"?: string | null,"company_id": string,"created_at"?: string,"id"?: string,"reason": string,"ride_id"?: string | null,"voided_at"?: string | null
                  }
                  Update: {
                    "adjustment_status"?: string,"adjustment_type"?: string,"amount"?: number,"applied_at"?: string | null,"applied_by"?: string | null,"applied_settlement_id"?: string | null,"approved_by"?: string | null,"company_id"?: string,"created_at"?: string,"id"?: string,"reason"?: string,"ride_id"?: string | null,"voided_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_adjustments_applied_by_fkey"
      columns: ["applied_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_adjustments_applied_settlement_id_fkey"
      columns: ["applied_settlement_id"]
isOneToOne: false
      referencedRelation: "company_settlements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_adjustments_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_adjustments_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_adjustments_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: false
      referencedRelation: "rides"
      referencedColumns: ["id"]
    }
                  ]
                },"company_contracts": {
                  Row: {
                    "company_id": string,"contract_number": string | null,"created_at": string,"created_by": string | null,"end_date": string | null,"id": string,"notes": string | null,"pdf_file_path": string | null,"start_date": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"contract_number"?: string | null,"created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"id"?: string,"notes"?: string | null,"pdf_file_path"?: string | null,"start_date"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "company_id"?: string,"contract_number"?: string | null,"created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"id"?: string,"notes"?: string | null,"pdf_file_path"?: string | null,"start_date"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_contracts_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"company_credit_movements": {
                  Row: {
                    "amount": number,"balance_after": number,"company_id": string,"created_at": string,"created_by": string | null,"credit_type": string,"id": string,"payment_id": string | null,"reason": string,"settlement_id": string | null,"source_credit_movement_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"balance_after": number,"company_id": string,"created_at"?: string,"created_by"?: string | null,"credit_type": string,"id"?: string,"payment_id"?: string | null,"reason": string,"settlement_id"?: string | null,"source_credit_movement_id"?: string | null
                  }
                  Update: {
                    "amount"?: number,"balance_after"?: number,"company_id"?: string,"created_at"?: string,"created_by"?: string | null,"credit_type"?: string,"id"?: string,"payment_id"?: string | null,"reason"?: string,"settlement_id"?: string | null,"source_credit_movement_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_credit_movements_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_credit_movements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_credit_movements_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "company_payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_credit_movements_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "company_settlements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_credit_movements_source_credit_movement_id_fkey"
      columns: ["source_credit_movement_id"]
isOneToOne: false
      referencedRelation: "company_credit_movements"
      referencedColumns: ["id"]
    }
                  ]
                },"company_destinations": {
                  Row: {
                    "base_fare": number,"company_id": string,"created_at": string,"destination_address": string,"id": string,"is_active": boolean,"label": string,"origin_address": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "base_fare": number,"company_id": string,"created_at"?: string,"destination_address": string,"id"?: string,"is_active"?: boolean,"label": string,"origin_address"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "base_fare"?: number,"company_id"?: string,"created_at"?: string,"destination_address"?: string,"id"?: string,"is_active"?: boolean,"label"?: string,"origin_address"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_destinations_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"company_favorite_drivers": {
                  Row: {
                    "company_id": string,"created_at": string,"created_by": string | null,"driver_id": string,"id": string,"is_active": boolean,"notes": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"created_by"?: string | null,"driver_id": string,"id"?: string,"is_active"?: boolean,"notes"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"created_by"?: string | null,"driver_id"?: string,"id"?: string,"is_active"?: boolean,"notes"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_favorite_drivers_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_favorite_drivers_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_favorite_drivers_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    }
                  ]
                },"company_financial_events": {
                  Row: {
                    "actor_id": string | null,"company_id": string | null,"effective_at": string,"entity_id": string,"entity_type": string,"event_sequence": number,"event_type": string,"id": string,"is_baseline": boolean,"new_values": Json | null,"old_values": Json | null,"operation_tx_id": string,"reason": string | null,"recorded_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"company_id"?: string | null,"effective_at": string,"entity_id": string,"entity_type": string,"event_sequence"?: never,"event_type": string,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"reason"?: string | null,"recorded_at"?: string
                  }
                  Update: {
                    "actor_id"?: string | null,"company_id"?: string | null,"effective_at"?: string,"entity_id"?: string,"entity_type"?: string,"event_sequence"?: never,"event_type"?: string,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"reason"?: string | null,"recorded_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"company_payment_allocations": {
                  Row: {
                    "amount_applied": number,"created_at": string,"id": string,"payment_id": string,"ride_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_applied": number,"created_at"?: string,"id"?: string,"payment_id": string,"ride_id": string
                  }
                  Update: {
                    "amount_applied"?: number,"created_at"?: string,"id"?: string,"payment_id"?: string,"ride_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_payment_allocations_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "company_payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_payment_allocations_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: false
      referencedRelation: "rides"
      referencedColumns: ["id"]
    }
                  ]
                },"company_payments": {
                  Row: {
                    "amount": number,"applied_amount": number,"company_id": string,"created_at": string,"id": string,"idempotency_key": string | null,"notes": string | null,"overpayment_amount": number,"payment_date": string,"payment_method": string,"payment_status": string,"reference_number": string | null,"registered_by": string | null,"voided_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"applied_amount"?: number,"company_id": string,"created_at"?: string,"id"?: string,"idempotency_key"?: string | null,"notes"?: string | null,"overpayment_amount"?: number,"payment_date"?: string,"payment_method": string,"payment_status"?: string,"reference_number"?: string | null,"registered_by"?: string | null,"voided_at"?: string | null
                  }
                  Update: {
                    "amount"?: number,"applied_amount"?: number,"company_id"?: string,"created_at"?: string,"id"?: string,"idempotency_key"?: string | null,"notes"?: string | null,"overpayment_amount"?: number,"payment_date"?: string,"payment_method"?: string,"payment_status"?: string,"reference_number"?: string | null,"registered_by"?: string | null,"voided_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_payments_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_payments_registered_by_fkey"
      columns: ["registered_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"company_settlement_items": {
                  Row: {
                    "adjustments_snapshot": number,"created_at": string,"fare_snapshot": number,"final_item_charge": number,"id": string,"ride_created_at": string,"ride_id": string,"settlement_id": string,"ticket_code_snapshot": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "adjustments_snapshot"?: number,"created_at"?: string,"fare_snapshot"?: number,"final_item_charge"?: number,"id"?: string,"ride_created_at": string,"ride_id": string,"settlement_id": string,"ticket_code_snapshot"?: string | null
                  }
                  Update: {
                    "adjustments_snapshot"?: number,"created_at"?: string,"fare_snapshot"?: number,"final_item_charge"?: number,"id"?: string,"ride_created_at"?: string,"ride_id"?: string,"settlement_id"?: string,"ticket_code_snapshot"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_settlement_items_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: true
      referencedRelation: "rides"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_settlement_items_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "company_settlements"
      referencedColumns: ["id"]
    }
                  ]
                },"company_settlements": {
                  Row: {
                    "closed_at": string | null,"company_id": string,"created_at": string,"created_by": string | null,"cutoff_at": string,"final_accumulated_balance": number,"id": string,"notes": string | null,"period_end": string,"period_net_charge": number,"period_start": string,"previous_accumulated_balance": number,"settlement_code": string,"settlement_status": string,"subtotal_base": number,"tax_amount": number,"tax_mode": string,"tax_rate_pct": number,"total_adjustments_snapshot": number,"total_charges_snapshot": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"company_id": string,"created_at"?: string,"created_by"?: string | null,"cutoff_at"?: string,"final_accumulated_balance"?: number,"id"?: string,"notes"?: string | null,"period_end": string,"period_net_charge"?: number,"period_start": string,"previous_accumulated_balance"?: number,"settlement_code": string,"settlement_status"?: string,"subtotal_base"?: number,"tax_amount"?: number,"tax_mode"?: string,"tax_rate_pct"?: number,"total_adjustments_snapshot"?: number,"total_charges_snapshot"?: number,"updated_at"?: string
                  }
                  Update: {
                    "closed_at"?: string | null,"company_id"?: string,"created_at"?: string,"created_by"?: string | null,"cutoff_at"?: string,"final_accumulated_balance"?: number,"id"?: string,"notes"?: string | null,"period_end"?: string,"period_net_charge"?: number,"period_start"?: string,"previous_accumulated_balance"?: number,"settlement_code"?: string,"settlement_status"?: string,"subtotal_base"?: number,"tax_amount"?: number,"tax_mode"?: string,"tax_rate_pct"?: number,"total_adjustments_snapshot"?: number,"total_charges_snapshot"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_settlements_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_settlements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"company_tax_mode_history": {
                  Row: {
                    "changed_by": string | null,"company_id": string,"event_sequence": number,"id": string,"is_baseline": boolean,"reason": string | null,"recorded_at": string,"tax_mode": string,"valid_from": string,"valid_to": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "changed_by"?: string | null,"company_id": string,"event_sequence"?: never,"id"?: string,"is_baseline"?: boolean,"reason"?: string | null,"recorded_at"?: string,"tax_mode": string,"valid_from": string,"valid_to"?: string | null
                  }
                  Update: {
                    "changed_by"?: string | null,"company_id"?: string,"event_sequence"?: never,"id"?: string,"is_baseline"?: boolean,"reason"?: string | null,"recorded_at"?: string,"tax_mode"?: string,"valid_from"?: string,"valid_to"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_tax_mode_history_changed_by_fkey"
      columns: ["changed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_tax_mode_history_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"company_users": {
                  Row: {
                    "company_id": string,"created_at": string,"id": string,"profile_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"id"?: string,"profile_id": string
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"id"?: string,"profile_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_users_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "company_users_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"corporate_tickets": {
                  Row: {
                    "amount": number,"created_at": string,"driver_id": string,"id": string,"ride_id": string,"settlement_id": string | null,"status": string | null,"ticket_code": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"created_at"?: string,"driver_id": string,"id"?: string,"ride_id": string,"settlement_id"?: string | null,"status"?: string | null,"ticket_code": string,"updated_at"?: string
                  }
                  Update: {
                    "amount"?: number,"created_at"?: string,"driver_id"?: string,"id"?: string,"ride_id"?: string,"settlement_id"?: string | null,"status"?: string | null,"ticket_code"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "corporate_tickets_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "corporate_tickets_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: true
      referencedRelation: "rides"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "corporate_tickets_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "driver_settlements"
      referencedColumns: ["id"]
    }
                  ]
                },"customer_link_tokens": {
                  Row: {
                    "created_at": string,"customer_id": string,"expires_at": string,"id": string,"token_hash": string,"used_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"customer_id": string,"expires_at": string,"id"?: string,"token_hash": string,"used_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"customer_id"?: string,"expires_at"?: string,"id"?: string,"token_hash"?: string,"used_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_link_tokens_customer_id_fkey"
      columns: ["customer_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["id"]
    }
                  ]
                },"customers": {
                  Row: {
                    "address": string | null,"area": string | null,"ci": string | null,"company_id": string | null,"created_at": string,"email": string | null,"full_name": string,"id": string,"is_active": boolean,"phone": string,"phone_normalized": string | null,"position": string | null,"updated_at": string,"user_id": string | null,"uses_ticket_contract": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"area"?: string | null,"ci"?: string | null,"company_id"?: string | null,"created_at"?: string,"email"?: string | null,"full_name": string,"id"?: string,"is_active"?: boolean,"phone": string,"phone_normalized"?: never,"position"?: string | null,"updated_at"?: string,"user_id"?: string | null,"uses_ticket_contract"?: boolean
                  }
                  Update: {
                    "address"?: string | null,"area"?: string | null,"ci"?: string | null,"company_id"?: string | null,"created_at"?: string,"email"?: string | null,"full_name"?: string,"id"?: string,"is_active"?: boolean,"phone"?: string,"phone_normalized"?: never,"position"?: string | null,"updated_at"?: string,"user_id"?: string | null,"uses_ticket_contract"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "customers_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"driver_obligation_events": {
                  Row: {
                    "actor_id": string | null,"driver_id": string,"effective_at": string,"event_sequence": number,"event_type": string,"id": string,"is_baseline": boolean,"new_values": Json | null,"old_values": Json | null,"operation_tx_id": string,"reason": string | null,"recorded_at": string,"settlement_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"driver_id": string,"effective_at": string,"event_sequence"?: never,"event_type": string,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"reason"?: string | null,"recorded_at"?: string,"settlement_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"driver_id"?: string,"effective_at"?: string,"event_sequence"?: never,"event_type"?: string,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"reason"?: string | null,"recorded_at"?: string,"settlement_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"driver_settlement_items": {
                  Row: {
                    "created_at": string,"driver_pct_snapshot": number,"driver_share_snapshot": number,"fare_amount_snapshot": number,"id": string,"is_voided": boolean,"payment_method_snapshot": string,"ride_created_at": string,"ride_id": string,"settlement_id": string,"ticket_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"driver_pct_snapshot": number,"driver_share_snapshot": number,"fare_amount_snapshot": number,"id"?: string,"is_voided"?: boolean,"payment_method_snapshot": string,"ride_created_at": string,"ride_id": string,"settlement_id": string,"ticket_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"driver_pct_snapshot"?: number,"driver_share_snapshot"?: number,"fare_amount_snapshot"?: number,"id"?: string,"is_voided"?: boolean,"payment_method_snapshot"?: string,"ride_created_at"?: string,"ride_id"?: string,"settlement_id"?: string,"ticket_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "driver_settlement_items_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: false
      referencedRelation: "rides"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlement_items_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "driver_settlements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlement_items_ticket_id_fkey"
      columns: ["ticket_id"]
isOneToOne: false
      referencedRelation: "corporate_tickets"
      referencedColumns: ["id"]
    }
                  ]
                },"driver_settlements": {
                  Row: {
                    "bonus_amount": number,"cash_collected": number,"central_commission_amount": number,"central_commission_pct": number,"created_at": string,"created_by": string | null,"cutoff_at": string,"discount_amount": number,"discount_reason": string | null,"driver_base_share": number,"driver_commission_pct": number,"driver_id": string,"driver_payout_amount": number,"final_net_balance": number,"gross_amount": number,"id": string,"idempotency_key": string | null,"paid_at": string | null,"paid_by": string | null,"payment_status": string | null,"period_end": string,"period_start": string,"qr_collected": number,"rendition_idempotency_key": string | null,"rendition_received_amount": number | null,"rendition_received_at": string | null,"rendition_received_by": string | null,"rendition_reference": string | null,"rendition_request_fingerprint": string | null,"request_fingerprint": string | null,"result_type": string | null,"settled_by": string | null,"settlement_status": string | null,"status": string | null,"ticket_collected": number,"total_rides": number,"updated_at": string,"void_idempotency_key": string | null,"void_reason": string | null,"void_request_fingerprint": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bonus_amount"?: number,"cash_collected"?: number,"central_commission_amount"?: number,"central_commission_pct"?: number,"created_at"?: string,"created_by"?: string | null,"cutoff_at"?: string,"discount_amount"?: number,"discount_reason"?: string | null,"driver_base_share"?: number,"driver_commission_pct"?: number,"driver_id": string,"driver_payout_amount"?: number,"final_net_balance"?: number,"gross_amount"?: number,"id"?: string,"idempotency_key"?: string | null,"paid_at"?: string | null,"paid_by"?: string | null,"payment_status"?: string | null,"period_end": string,"period_start": string,"qr_collected"?: number,"rendition_idempotency_key"?: string | null,"rendition_received_amount"?: number | null,"rendition_received_at"?: string | null,"rendition_received_by"?: string | null,"rendition_reference"?: string | null,"rendition_request_fingerprint"?: string | null,"request_fingerprint"?: string | null,"result_type"?: string | null,"settled_by"?: string | null,"settlement_status"?: string | null,"status"?: string | null,"ticket_collected"?: number,"total_rides"?: number,"updated_at"?: string,"void_idempotency_key"?: string | null,"void_reason"?: string | null,"void_request_fingerprint"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "bonus_amount"?: number,"cash_collected"?: number,"central_commission_amount"?: number,"central_commission_pct"?: number,"created_at"?: string,"created_by"?: string | null,"cutoff_at"?: string,"discount_amount"?: number,"discount_reason"?: string | null,"driver_base_share"?: number,"driver_commission_pct"?: number,"driver_id"?: string,"driver_payout_amount"?: number,"final_net_balance"?: number,"gross_amount"?: number,"id"?: string,"idempotency_key"?: string | null,"paid_at"?: string | null,"paid_by"?: string | null,"payment_status"?: string | null,"period_end"?: string,"period_start"?: string,"qr_collected"?: number,"rendition_idempotency_key"?: string | null,"rendition_received_amount"?: number | null,"rendition_received_at"?: string | null,"rendition_received_by"?: string | null,"rendition_reference"?: string | null,"rendition_request_fingerprint"?: string | null,"request_fingerprint"?: string | null,"result_type"?: string | null,"settled_by"?: string | null,"settlement_status"?: string | null,"status"?: string | null,"ticket_collected"?: number,"total_rides"?: number,"updated_at"?: string,"void_idempotency_key"?: string | null,"void_reason"?: string | null,"void_request_fingerprint"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "driver_settlements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlements_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlements_paid_by_fkey"
      columns: ["paid_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlements_rendition_received_by_fkey"
      columns: ["rendition_received_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlements_settled_by_fkey"
      columns: ["settled_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "driver_settlements_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"drivers": {
                  Row: {
                    "created_at": string,"id": string,"movil_number": number,"profile_id": string | null,"rating": number | null,"status": string | null,"updated_at": string,"vehicle_plate": string,"vehicle_type": string,"zone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"movil_number": number,"profile_id"?: string | null,"rating"?: number | null,"status"?: string | null,"updated_at"?: string,"vehicle_plate": string,"vehicle_type": string,"zone": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"movil_number"?: number,"profile_id"?: string | null,"rating"?: number | null,"status"?: string | null,"updated_at"?: string,"vehicle_plate"?: string,"vehicle_type"?: string,"zone"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "drivers_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"global_closing_idempotency_log": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"idempotency_key": string,"operation_name": string,"response_payload": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"idempotency_key": string,"operation_name": string,"response_payload": NonNullable<Json>
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"idempotency_key"?: string,"operation_name"?: string,"response_payload"?: NonNullable<Json>
                  }
                  Relationships: [
                    
                  ]
                },"period_closing_audit_log": {
                  Row: {
                    "action": string,"actor_id": string | null,"closing_id": string,"event_sequence": number,"id": string,"metadata": NonNullable<Json>,"reason": string | null,"recorded_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"closing_id": string,"event_sequence"?: never,"id"?: string,"metadata"?: NonNullable<Json>,"reason"?: string | null,"recorded_at"?: string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"closing_id"?: string,"event_sequence"?: never,"id"?: string,"metadata"?: NonNullable<Json>,"reason"?: string | null,"recorded_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "period_closing_audit_log_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closing_audit_log_closing_id_fkey"
      columns: ["closing_id"]
isOneToOne: false
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    }
                  ]
                },"period_closing_driver_balances": {
                  Row: {
                    "closing_id": string,"closing_payable": number,"closing_receivable": number,"created_at": string,"driver_id": string,"id": string,"opening_payable": number,"opening_receivable": number,"period_bonuses": number,"period_cash_retained": number,"period_discounts": number,"period_driver_share_80": number,"period_qr_retained": number,"period_renditions_received": number,"period_reserve_advances": number,"period_reserve_recoveries": number,"period_reserve_recoveries_direct": number,"period_settlements_paid": number,"period_void_adjustments": number
                  }
                  ComputedFields: never
                  Insert: {
                    "closing_id": string,"closing_payable"?: number,"closing_receivable"?: number,"created_at"?: string,"driver_id": string,"id"?: string,"opening_payable"?: number,"opening_receivable"?: number,"period_bonuses"?: number,"period_cash_retained"?: number,"period_discounts"?: number,"period_driver_share_80"?: number,"period_qr_retained"?: number,"period_renditions_received"?: number,"period_reserve_advances"?: number,"period_reserve_recoveries"?: number,"period_reserve_recoveries_direct"?: number,"period_settlements_paid"?: number,"period_void_adjustments"?: number
                  }
                  Update: {
                    "closing_id"?: string,"closing_payable"?: number,"closing_receivable"?: number,"created_at"?: string,"driver_id"?: string,"id"?: string,"opening_payable"?: number,"opening_receivable"?: number,"period_bonuses"?: number,"period_cash_retained"?: number,"period_discounts"?: number,"period_driver_share_80"?: number,"period_qr_retained"?: number,"period_renditions_received"?: number,"period_reserve_advances"?: number,"period_reserve_recoveries"?: number,"period_reserve_recoveries_direct"?: number,"period_settlements_paid"?: number,"period_void_adjustments"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "period_closing_driver_balances_closing_id_fkey"
      columns: ["closing_id"]
isOneToOne: false
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closing_driver_balances_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    }
                  ]
                },"period_closing_snapshots": {
                  Row: {
                    "cash_facturacion": number,"central_commission_20": number,"closing_drivers_payable": number,"closing_drivers_receivable": number,"closing_id": string,"closing_receivables": number,"closing_reserve_balance": number | null,"created_at": string,"cutoff_mvcc_snapshot": string,"driver_payout_80": number,"gross_facturacion": number,"opening_drivers_payable": number,"opening_drivers_receivable": number,"opening_receivables": number,"opening_reserve_balance": number | null,"paid_settlements_amount": number,"period_corporate_adjustments": number,"period_corporate_payments": number,"qr_facturacion": number,"renditions_received_amount": number,"reserve_advances": number | null,"reserve_contributions": number | null,"reserve_fund_integration_status": string,"reserve_recoveries": number | null,"snapshot_payload": NonNullable<Json>,"snapshot_sha256": string,"ticket_facturacion": number,"void_reversals_amount": number
                  }
                  ComputedFields: never
                  Insert: {
                    "cash_facturacion"?: number,"central_commission_20"?: number,"closing_drivers_payable"?: number,"closing_drivers_receivable"?: number,"closing_id": string,"closing_receivables"?: number,"closing_reserve_balance"?: number | null,"created_at"?: string,"cutoff_mvcc_snapshot": string,"driver_payout_80"?: number,"gross_facturacion"?: number,"opening_drivers_payable"?: number,"opening_drivers_receivable"?: number,"opening_receivables"?: number,"opening_reserve_balance"?: number | null,"paid_settlements_amount"?: number,"period_corporate_adjustments"?: number,"period_corporate_payments"?: number,"qr_facturacion"?: number,"renditions_received_amount"?: number,"reserve_advances"?: number | null,"reserve_contributions"?: number | null,"reserve_fund_integration_status"?: string,"reserve_recoveries"?: number | null,"snapshot_payload"?: NonNullable<Json>,"snapshot_sha256": string,"ticket_facturacion"?: number,"void_reversals_amount"?: number
                  }
                  Update: {
                    "cash_facturacion"?: number,"central_commission_20"?: number,"closing_drivers_payable"?: number,"closing_drivers_receivable"?: number,"closing_id"?: string,"closing_receivables"?: number,"closing_reserve_balance"?: number | null,"created_at"?: string,"cutoff_mvcc_snapshot"?: string,"driver_payout_80"?: number,"gross_facturacion"?: number,"opening_drivers_payable"?: number,"opening_drivers_receivable"?: number,"opening_receivables"?: number,"opening_reserve_balance"?: number | null,"paid_settlements_amount"?: number,"period_corporate_adjustments"?: number,"period_corporate_payments"?: number,"qr_facturacion"?: number,"renditions_received_amount"?: number,"reserve_advances"?: number | null,"reserve_contributions"?: number | null,"reserve_fund_integration_status"?: string,"reserve_recoveries"?: number | null,"snapshot_payload"?: NonNullable<Json>,"snapshot_sha256"?: string,"ticket_facturacion"?: number,"void_reversals_amount"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "period_closing_snapshots_closing_id_fkey"
      columns: ["closing_id"]
isOneToOne: true
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    }
                  ]
                },"period_closings": {
                  Row: {
                    "audit_payload": NonNullable<Json>,"candidate_driver_balances": Json | null,"candidate_snapshot": Json | null,"candidate_snapshot_sha256": string | null,"candidate_source_keys": (string)[] | null,"closed_at": string,"closed_by": string | null,"closing_code": string,"closing_type": string,"created_at": string,"cutoff_mvcc_snapshot": string | null,"cutoff_recorded_at": string,"executed_at": string | null,"executed_by": string | null,"has_unknown_void_dates": boolean,"id": string,"invalidated_at": string | null,"invalidated_by": string | null,"invalidation_reason": string | null,"net_operating_result": number,"period_end": string,"period_key": string,"period_month": number | null,"period_start": string,"period_year": number,"prepared_at": string | null,"prepared_by": string | null,"preview_payload": NonNullable<Json>,"previous_version_id": string | null,"reconciliation_passed": boolean,"reconciliation_report": NonNullable<Json>,"reopen_reason": string | null,"reopened_at": string | null,"reopened_by": string | null,"reserve_fund_integration_status": string,"source_month_version_keys": (string)[] | null,"status": string,"total_adjustments": number,"total_billing": number,"total_cash": number,"total_company_payments": number,"total_driver_settlements": number,"total_qr": number,"total_ticket": number,"validated_at": string | null,"validated_by": string | null,"version_number": number
                  }
                  ComputedFields: never
                  Insert: {
                    "audit_payload"?: NonNullable<Json>,"candidate_driver_balances"?: Json | null,"candidate_snapshot"?: Json | null,"candidate_snapshot_sha256"?: string | null,"candidate_source_keys"?: (string)[] | null,"closed_at"?: string,"closed_by"?: string | null,"closing_code": string,"closing_type"?: string,"created_at"?: string,"cutoff_mvcc_snapshot"?: string | null,"cutoff_recorded_at"?: string,"executed_at"?: string | null,"executed_by"?: string | null,"has_unknown_void_dates"?: boolean,"id"?: string,"invalidated_at"?: string | null,"invalidated_by"?: string | null,"invalidation_reason"?: string | null,"net_operating_result"?: number,"period_end": string,"period_key": string,"period_month"?: number | null,"period_start": string,"period_year": number,"prepared_at"?: string | null,"prepared_by"?: string | null,"preview_payload"?: NonNullable<Json>,"previous_version_id"?: string | null,"reconciliation_passed"?: boolean,"reconciliation_report"?: NonNullable<Json>,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"reserve_fund_integration_status"?: string,"source_month_version_keys"?: (string)[] | null,"status"?: string,"total_adjustments"?: number,"total_billing"?: number,"total_cash"?: number,"total_company_payments"?: number,"total_driver_settlements"?: number,"total_qr"?: number,"total_ticket"?: number,"validated_at"?: string | null,"validated_by"?: string | null,"version_number"?: number
                  }
                  Update: {
                    "audit_payload"?: NonNullable<Json>,"candidate_driver_balances"?: Json | null,"candidate_snapshot"?: Json | null,"candidate_snapshot_sha256"?: string | null,"candidate_source_keys"?: (string)[] | null,"closed_at"?: string,"closed_by"?: string | null,"closing_code"?: string,"closing_type"?: string,"created_at"?: string,"cutoff_mvcc_snapshot"?: string | null,"cutoff_recorded_at"?: string,"executed_at"?: string | null,"executed_by"?: string | null,"has_unknown_void_dates"?: boolean,"id"?: string,"invalidated_at"?: string | null,"invalidated_by"?: string | null,"invalidation_reason"?: string | null,"net_operating_result"?: number,"period_end"?: string,"period_key"?: string,"period_month"?: number | null,"period_start"?: string,"period_year"?: number,"prepared_at"?: string | null,"prepared_by"?: string | null,"preview_payload"?: NonNullable<Json>,"previous_version_id"?: string | null,"reconciliation_passed"?: boolean,"reconciliation_report"?: NonNullable<Json>,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"reserve_fund_integration_status"?: string,"source_month_version_keys"?: (string)[] | null,"status"?: string,"total_adjustments"?: number,"total_billing"?: number,"total_cash"?: number,"total_company_payments"?: number,"total_driver_settlements"?: number,"total_qr"?: number,"total_ticket"?: number,"validated_at"?: string | null,"validated_by"?: string | null,"version_number"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "period_closings_closed_by_fkey"
      columns: ["closed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_executed_by_fkey"
      columns: ["executed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_invalidated_by_fkey"
      columns: ["invalidated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_prepared_by_fkey"
      columns: ["prepared_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_previous_version_id_fkey"
      columns: ["previous_version_id"]
isOneToOne: false
      referencedRelation: "period_closings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_reopened_by_fkey"
      columns: ["reopened_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "period_closings_validated_by_fkey"
      columns: ["validated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "avatar_url": string | null,"created_at": string,"full_name": string,"id": string,"must_change_password": boolean,"password_changed_at": string | null,"phone": string | null,"role": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_url"?: string | null,"created_at"?: string,"full_name": string,"id": string,"must_change_password"?: boolean,"password_changed_at"?: string | null,"phone"?: string | null,"role"?: string,"updated_at"?: string
                  }
                  Update: {
                    "avatar_url"?: string | null,"created_at"?: string,"full_name"?: string,"id"?: string,"must_change_password"?: boolean,"password_changed_at"?: string | null,"phone"?: string | null,"role"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"reserve_fund_movements": {
                  Row: {
                    "actor_id": string,"amount": number,"driver_id": string | null,"effective_at": string,"event_sequence": number,"id": string,"idempotency_key": string | null,"movement_type": string,"operation_tx_id": string,"reason": string,"recorded_at": string,"reference_code": string,"settlement_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"amount": number,"driver_id"?: string | null,"effective_at": string,"event_sequence"?: never,"id"?: string,"idempotency_key"?: string | null,"movement_type": string,"operation_tx_id"?: string,"reason": string,"recorded_at"?: string,"reference_code": string,"settlement_id"?: string | null
                  }
                  Update: {
                    "actor_id"?: string,"amount"?: number,"driver_id"?: string | null,"effective_at"?: string,"event_sequence"?: never,"id"?: string,"idempotency_key"?: string | null,"movement_type"?: string,"operation_tx_id"?: string,"reason"?: string,"recorded_at"?: string,"reference_code"?: string,"settlement_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "reserve_fund_movements_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reserve_fund_movements_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reserve_fund_movements_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "driver_settlements"
      referencedColumns: ["id"]
    }
                  ]
                },"ride_financial_events": {
                  Row: {
                    "actor_id": string | null,"effective_at": string,"event_sequence": number,"id": string,"is_baseline": boolean,"new_values": Json | null,"old_values": Json | null,"operation_tx_id": string,"operation_type": string,"reason": string | null,"recorded_at": string,"ride_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"effective_at": string,"event_sequence"?: never,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"operation_type": string,"reason"?: string | null,"recorded_at"?: string,"ride_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"effective_at"?: string,"event_sequence"?: never,"id"?: string,"is_baseline"?: boolean,"new_values"?: Json | null,"old_values"?: Json | null,"operation_tx_id"?: string,"operation_type"?: string,"reason"?: string | null,"recorded_at"?: string,"ride_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"ride_reassignments": {
                  Row: {
                    "created_at": string,"id": string,"new_driver_id": string,"new_movil_number": number,"previous_driver_id": string | null,"previous_movil_number": number | null,"reason_category": string,"reason_detail": string | null,"reassigned_by": string,"ride_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"new_driver_id": string,"new_movil_number": number,"previous_driver_id"?: string | null,"previous_movil_number"?: number | null,"reason_category": string,"reason_detail"?: string | null,"reassigned_by": string,"ride_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"new_driver_id"?: string,"new_movil_number"?: number,"previous_driver_id"?: string | null,"previous_movil_number"?: number | null,"reason_category"?: string,"reason_detail"?: string | null,"reassigned_by"?: string,"ride_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ride_reassignments_new_driver_id_fkey"
      columns: ["new_driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ride_reassignments_previous_driver_id_fkey"
      columns: ["previous_driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ride_reassignments_reassigned_by_fkey"
      columns: ["reassigned_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ride_reassignments_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: false
      referencedRelation: "rides"
      referencedColumns: ["id"]
    }
                  ]
                },"ride_timeline": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"event_description": string | null,"event_title": string,"id": string,"ride_id": string,"status_from": string | null,"status_to": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"event_description"?: string | null,"event_title": string,"id"?: string,"ride_id": string,"status_from"?: string | null,"status_to": string
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"event_description"?: string | null,"event_title"?: string,"id"?: string,"ride_id"?: string,"status_from"?: string | null,"status_to"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ride_timeline_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ride_timeline_ride_id_fkey"
      columns: ["ride_id"]
isOneToOne: false
      referencedRelation: "rides"
      referencedColumns: ["id"]
    }
                  ]
                },"rides": {
                  Row: {
                    "cancellation_reason": string | null,"cancelled_at": string | null,"cancelled_by": string | null,"cargo_description": string | null,"company_id": string | null,"created_at": string,"created_by": string | null,"customer_id": string | null,"destination_address": string,"driver_id": string | null,"effective_tax_mode": string | null,"fare_confirmed_at": string | null,"fare_confirmed_by": string | null,"fare_status": string,"id": string,"initial_fare": number,"is_settled": boolean,"observations": string | null,"payment_method": string | null,"pickup_address": string,"priority": string | null,"requester_company": string,"requester_person": string,"ride_code": string,"settlement_id": string | null,"status": string | null,"surcharge_amount": number | null,"surcharge_reason": string | null,"surcharge_status": string | null,"total_fare": number,"updated_at": string,"wait_time_cost": number | null,"wait_time_minutes": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cancellation_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"cargo_description"?: string | null,"company_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"customer_id"?: string | null,"destination_address": string,"driver_id"?: string | null,"effective_tax_mode"?: string | null,"fare_confirmed_at"?: string | null,"fare_confirmed_by"?: string | null,"fare_status"?: string,"id"?: string,"initial_fare"?: number,"is_settled"?: boolean,"observations"?: string | null,"payment_method"?: string | null,"pickup_address": string,"priority"?: string | null,"requester_company": string,"requester_person": string,"ride_code"?: string,"settlement_id"?: string | null,"status"?: string | null,"surcharge_amount"?: number | null,"surcharge_reason"?: string | null,"surcharge_status"?: string | null,"total_fare"?: number,"updated_at"?: string,"wait_time_cost"?: number | null,"wait_time_minutes"?: number | null
                  }
                  Update: {
                    "cancellation_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"cargo_description"?: string | null,"company_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"customer_id"?: string | null,"destination_address"?: string,"driver_id"?: string | null,"effective_tax_mode"?: string | null,"fare_confirmed_at"?: string | null,"fare_confirmed_by"?: string | null,"fare_status"?: string,"id"?: string,"initial_fare"?: number,"is_settled"?: boolean,"observations"?: string | null,"payment_method"?: string | null,"pickup_address"?: string,"priority"?: string | null,"requester_company"?: string,"requester_person"?: string,"ride_code"?: string,"settlement_id"?: string | null,"status"?: string | null,"surcharge_amount"?: number | null,"surcharge_reason"?: string | null,"surcharge_status"?: string | null,"total_fare"?: number,"updated_at"?: string,"wait_time_cost"?: number | null,"wait_time_minutes"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "rides_cancelled_by_fkey"
      columns: ["cancelled_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_customer_id_fkey"
      columns: ["customer_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_driver_id_fkey"
      columns: ["driver_id"]
isOneToOne: false
      referencedRelation: "drivers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_fare_confirmed_by_fkey"
      columns: ["fare_confirmed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rides_settlement_id_fkey"
      columns: ["settlement_id"]
isOneToOne: false
      referencedRelation: "driver_settlements"
      referencedColumns: ["id"]
    }
                  ]
                },"system_backups": {
                  Row: {
                    "backup_code": string,"backup_type": string,"created_at": string,"created_by": string | null,"file_size_bytes": number,"id": string,"is_permanent": boolean,"manifest_json": Json | null,"sha256_checksum": string | null,"status": string,"storage_path": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "backup_code": string,"backup_type": string,"created_at"?: string,"created_by"?: string | null,"file_size_bytes"?: number,"id"?: string,"is_permanent"?: boolean,"manifest_json"?: Json | null,"sha256_checksum"?: string | null,"status"?: string,"storage_path"?: string | null
                  }
                  Update: {
                    "backup_code"?: string,"backup_type"?: string,"created_at"?: string,"created_by"?: string | null,"file_size_bytes"?: number,"id"?: string,"is_permanent"?: boolean,"manifest_json"?: Json | null,"sha256_checksum"?: string | null,"status"?: string,"storage_path"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "system_backups_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"system_settings": {
                  Row: {
                    "created_at": string,"description": string | null,"key": string,"updated_at": string,"value": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"description"?: string | null,"key": string,"updated_at"?: string,"value": string
                  }
                  Update: {
                    "created_at"?: string,"description"?: string | null,"key"?: string,"updated_at"?: string,"value"?: string
                  }
                  Relationships: [
                    
                  ]
                },"user_permissions": {
                  Row: {
                    "created_at": string,"granted_by": string | null,"id": string,"permission_key": string,"profile_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"granted_by"?: string | null,"id"?: string,"permission_key": string,"profile_id": string
                  }
                  Update: {
                    "created_at"?: string,"granted_by"?: string | null,"id"?: string,"permission_key"?: string,"profile_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "user_permissions_granted_by_fkey"
      columns: ["granted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "user_permissions_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "_build_candidate_canonical_document":
{ Args: { "p_candidate_driver_balances": Json,"p_candidate_snapshot": Json,"p_candidate_source_keys": (string)[],"p_closing_id": string,"p_closing_type": string,"p_cutoff_mvcc_snapshot": string,"p_cutoff_recorded_at": string,"p_period_month": number,"p_period_year": number,"p_reconciliation_report": Json,"p_version_number": number }; Returns: Json
                           },
"_compute_monthly_closing_cut":
{ Args: { "p_cutoff_recorded_at": string,"p_month": number,"p_year": number }; Returns: Json
                           },
"_register_reserve_fund_movement_atomic":
{ Args: { "p_amount": number,"p_driver_id"?: string,"p_effective_at": string,"p_idempotency_key"?: string,"p_movement_type": string,"p_reason": string,"p_reference_code": string,"p_required_permission": string,"p_settlement_id"?: string }; Returns: Json
                           },
"_resolve_effective_company_contract_internal":
{ Args: { "p_company_id": string,"p_depth"?: number,"p_today": string }; Returns: {
              "block_reason": string,"contract_id": string,"contract_number": string,"contract_source": string,"contract_status": string,"ticket_allowed": boolean,"warning_code": string,"warning_level": string,"warning_message": string
            }[]
                           },
"assign_corporate_favorite_driver_atomic":
{ Args: { "p_preferred_driver_id": string,"p_ride_id": string }; Returns: Json
                           },
"assign_ride_driver_atomic":
{ Args: { "p_driver_id": string,"p_ride_id": string }; Returns: Json
                           },
"calculate_tax_surcharge":
{ Args: { "p_base": number,"p_tax_mode": string }; Returns: {
              "subtotal_base": number,"tax_amount": number,"tax_mode": string,"tax_rate_pct": number,"total_with_tax": number
            }[]
                           },
"cancel_digital_ticket_atomic":
{ Args: { "p_cancellation_reason": string,"p_ride_id": string }; Returns: Json
                           },
"confirm_draft_settlement_atomic":
{ Args: { "p_settlement_id": string }; Returns: undefined
                           },
"confirm_driver_rendition_atomic":
{ Args: { "p_idempotency_key"?: string,"p_received_amount": number,"p_rendition_reference": string,"p_settlement_id": string }; Returns: string
                           },
"confirm_ride_fare_atomic":
{ Args: { "p_new_fare": number,"p_ride_id": string }; Returns: Json
                           },
"create_and_pay_driver_settlement_atomic":
{ Args: { "p_bonus_amount"?: number,"p_cutoff_at": string,"p_discount_amount"?: number,"p_discount_reason"?: string,"p_driver_commission_pct"?: number,"p_driver_id": string,"p_idempotency_key"?: string }; Returns: string
                           },
"create_company_settlement_atomic":
{ Args: { "p_company_id": string,"p_notes"?: string,"p_period_end": string,"p_period_start": string }; Returns: string
                           },
"create_company_with_first_contact_atomic":
{ Args: { "p_business_name": string,"p_company_address"?: string,"p_company_email"?: string,"p_company_phone"?: string,"p_contact_address"?: string,"p_contact_area"?: string,"p_contact_ci"?: string,"p_contact_email"?: string,"p_contact_full_name"?: string,"p_contact_phone"?: string,"p_contact_position"?: string,"p_is_active"?: boolean,"p_is_primary_contact"?: boolean,"p_nit"?: string,"p_trade_name"?: string }; Returns: Json
                           },
"create_customer_link_token":
{ Args: { "p_customer_id": string,"p_raw_token": string,"p_ttl_minutes"?: number }; Returns: string
                           },
"create_driver_settlement_atomic":
{ Args: { "p_bonus_amount"?: number,"p_cutoff_at": string,"p_discount_amount"?: number,"p_discount_reason"?: string,"p_driver_commission_pct"?: number,"p_driver_id": string,"p_idempotency_key"?: string,"p_status"?: string }; Returns: string
                           },
"execute_annual_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string }; Returns: Json
                           },
"execute_monthly_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string }; Returns: Json
                           },
"finish_backup_job":
{ Args: { "p_file_size"?: number,"p_job_id": string,"p_manifest"?: Json,"p_sha256"?: string,"p_status": string,"p_storage_path"?: string }; Returns: boolean
                           },
"generate_next_ride_code":
{ Args: Record<PropertyKey, never>; Returns: string
                           } |
{ Args: { "p_payment_method"?: string }; Returns: string
                           },
"get_global_closing_history":
{ Args: { "p_closing_type"?: string,"p_status"?: string,"p_year"?: number }; Returns: Json
                           },
"get_user_role":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"has_global_closing_capability":
{ Args: { "p_capability": string }; Returns: boolean
                           },
"has_permission":
{ Args: { "p_permission": string }; Returns: boolean
                           },
"has_reserve_fund_permission":
{ Args: { "p_permission_key": string }; Returns: boolean
                           },
"invalidate_validated_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string,"p_reason": string }; Returns: Json
                           },
"is_driver_eligible_for_favorites":
{ Args: { "p_driver_id": string }; Returns: boolean
                           },
"link_customer_verified":
{ Args: { "p_customer_id": string,"p_raw_token": string }; Returns: boolean
                           },
"mark_settlement_as_paid_atomic":
{ Args: { "p_settlement_id": string }; Returns: undefined
                           },
"prepare_annual_closing_atomic":
{ Args: { "p_idempotency_key"?: string,"p_year": number }; Returns: Json
                           },
"prepare_monthly_closing_atomic":
{ Args: { "p_idempotency_key"?: string,"p_month": number,"p_year": number }; Returns: Json
                           },
"prepare_monthly_closing_preview":
{ Args: { "p_month": number,"p_year": number }; Returns: Json
                           },
"reactivate_driver":
{ Args: { "p_driver_id": string }; Returns: {
              "created_at": string,
"id": string,
"movil_number": number,
"profile_id": string | null,
"rating": number | null,
"status": string | null,
"updated_at": string,
"vehicle_plate": string,
"vehicle_type": string,
"zone": string
            }
                          SetofOptions: {
        from: "*"
        to: "drivers"
        isOneToOne: true
        isSetofReturn: false
      } },
"reassign_ride_driver_atomic":
{ Args: { "p_new_driver_id": string,"p_reason_category": string,"p_reason_detail"?: string,"p_ride_id": string }; Returns: Json
                           },
"register_company_payment_atomic":
{ Args: { "p_amount": number,"p_company_id": string,"p_idempotency_key": string,"p_notes"?: string,"p_payment_method": string,"p_reference_number"?: string }; Returns: string
                           },
"register_reserve_fund_advance_atomic":
{ Args: { "p_amount": number,"p_driver_id": string,"p_effective_at": string,"p_idempotency_key"?: string,"p_reason": string,"p_reference_code": string,"p_settlement_id"?: string }; Returns: Json
                           },
"register_reserve_fund_contribution_atomic":
{ Args: { "p_amount": number,"p_driver_id"?: string,"p_effective_at": string,"p_idempotency_key"?: string,"p_reason": string,"p_reference_code": string }; Returns: Json
                           },
"register_reserve_fund_recovery_atomic":
{ Args: { "p_amount": number,"p_driver_id": string,"p_effective_at": string,"p_idempotency_key"?: string,"p_reason": string,"p_reference_code": string,"p_settlement_id"?: string }; Returns: Json
                           },
"release_backup_lock":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"reopen_global_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string,"p_reason": string }; Returns: Json
                           },
"request_ride_surcharge_atomic":
{ Args: { "p_amount": number,"p_reason": string,"p_ride_id": string }; Returns: Json
                           },
"resolve_effective_company_contract":
{ Args: { "p_as_of_date"?: string,"p_company_id": string }; Returns: {
              "block_reason": string,"contract_id": string,"contract_number": string,"contract_source": string,"contract_status": string,"ticket_allowed": boolean,"warning_code": string,"warning_level": string,"warning_message": string
            }[]
                           },
"resolve_global_closing_bounds":
{ Args: { "p_closing_type": string,"p_month"?: number,"p_year": number }; Returns: {
              "period_end": string,"period_key": string,"period_start": string
            }[]
                           },
"save_admin_system_settings_atomic":
{ Args: { "p_allow_admin_backup"?: boolean,"p_company_portal_enabled"?: boolean,"p_pre_settlements_enabled"?: boolean,"p_ticket_format"?: string }; Returns: Json
                           },
"search_unified_requesters":
{ Args: { "p_query": string }; Returns: {
              "area": string,"ci": string,"company_business_name": string,"company_id": string,"company_nit": string,"company_status": string,"company_trade_name": string,"contact_position": string,"customer_id": string,"full_name": string,"is_active": boolean,"is_primary_contact": boolean,"match_priority": number,"phone": string,"phone_normalized": string
            }[]
                           },
"set_company_favorite_drivers_enabled":
{ Args: { "p_company_id": string,"p_enabled": boolean }; Returns: undefined
                           },
"set_company_primary_contact":
{ Args: { "p_company_id": string,"p_customer_id"?: string }; Returns: undefined
                           },
"show_limit":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"show_trgm":
{ Args: { "": string }; Returns: (string)[]
                           },
"start_backup_job":
{ Args: { "p_backup_code": string,"p_backup_type": string,"p_created_by"?: string,"p_is_permanent"?: boolean }; Returns: Json
                           },
"sync_offline_ride_atomic":
{ Args: { "p_cargo_description"?: string,"p_company_id"?: string,"p_created_at"?: string,"p_customer_id"?: string,"p_destination_address"?: string,"p_driver_id"?: string,"p_idempotency_key"?: string,"p_initial_fare"?: number,"p_observations"?: string,"p_offline_id": string,"p_payment_method"?: string,"p_pickup_address"?: string,"p_priority"?: string,"p_requester_company"?: string,"p_requester_person"?: string,"p_ride_code": string,"p_status"?: string,"p_total_fare"?: number,"p_updated_at"?: string,"p_wait_time_cost"?: number,"p_wait_time_minutes"?: number }; Returns: string
                           },
"try_acquire_backup_lock":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"update_ride_status_atomic":
{ Args: { "p_new_status": string,"p_payment_method"?: string,"p_reason"?: string,"p_ride_id": string }; Returns: Json
                           },
"validate_annual_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string }; Returns: Json
                           },
"validate_monthly_closing_atomic":
{ Args: { "p_closing_id": string,"p_idempotency_key"?: string }; Returns: Json
                           },
"void_driver_settlement_atomic":
{ Args: { "p_idempotency_key"?: string,"p_settlement_id": string,"p_void_reason"?: string }; Returns: string
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
