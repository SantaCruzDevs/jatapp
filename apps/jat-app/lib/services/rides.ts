import { createClient } from '@/lib/supabase/client';
import { getCurrentUserIdClient } from '@/lib/services/auth';
import { Ride, RideStatus, RidePriority, PaymentMethod } from '@/types/database.types';
import { addTimelineEvent } from './ride-timeline';
import { updateDriverStatus } from './drivers';
import { fetchPaginatedRows } from '@/lib/reports/dashboard-kpis';

export interface RideWithDetails extends Ride {
  assigned_at?: string | null;
  driver?: {
    id: string;
    movil_number: number;
    vehicle_type: string;
    vehicle_plate: string;
    profile?: {
      full_name: string;
      phone: string | null;
    } | null;
  } | null;
  customer?: {
    id: string;
    full_name: string;
    phone: string;
  } | null;
  company?: {
    id: string;
    business_name: string;
  } | null;
}

/**
 * Valid state transitions for the MotoJAT dispatch machine.
 */
const VALID_TRANSITIONS: Record<RideStatus, RideStatus[]> = {
  pending: ['assigned', 'cancelled'],
  assigned: ['ontheway', 'cancelled'],
  ontheway: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

/**
 * Retrieves all rides with full joins (driver, customer, company), ordered by newest first.
 * Attaches the exact immutable timeline assignment timestamp (assigned_at).
 */
export async function getRides(filters?: { status?: RideStatus; search?: string }): Promise<{ data: RideWithDetails[] | null; error: Error | null }> {
  const supabase = createClient();
  let query = supabase
    .from('rides')
    .select(`
      *,
      driver:drivers (
        id,
        movil_number,
        vehicle_type,
        vehicle_plate,
        profile:profiles (
          full_name,
          phone
        )
      ),
      customer:customers (
        id,
        full_name,
        phone
      ),
      company:companies!rides_company_id_fkey (
        id,
        business_name
      )
    `)
    .order('created_at', { ascending: false });

  if (filters?.status) {
    query = query.eq('status', filters.status);
  }

  if (filters?.search && filters.search.trim() !== '') {
    const term = filters.search.trim();

    // Check if term contains numeric movil number (e.g., "20", "Móvil 20", "#20")
    const numMovil = parseInt(term.replace(/\D/g, ''), 10);
    const searchMovil = !isNaN(numMovil) && numMovil > 0 ? numMovil : null;

    // Search matching driver IDs via minimal RPC get_driver_display_names (sin exponer profiles de DRIVER)
    let matchedDriverIds: string[] = [];
    if (searchMovil) {
      const { data: matchedDrivers } = await supabase
        .from('drivers')
        .select('id')
        .eq('movil_number', searchMovil);
      matchedDriverIds = (matchedDrivers || []).map((d) => d.id);
    } else {
      const { data: matchedDrivers, error: rpcErr } = await supabase.rpc('get_driver_display_names', {
        p_search: term,
      });
      if (!rpcErr && Array.isArray(matchedDrivers)) {
        matchedDriverIds = matchedDrivers.map((d: { driver_id: string }) => d.driver_id);
      }
    }

    let orConditions = `ride_code.ilike.%${term}%,requester_person.ilike.%${term}%,requester_company.ilike.%${term}%,pickup_address.ilike.%${term}%,destination_address.ilike.%${term}%`;
    if (matchedDriverIds.length > 0) {
      orConditions += `,driver_id.in.(${matchedDriverIds.join(',')})`;
    }

    query = query.or(orConditions);
  }

  const { data, error } = await query;

  if (error) {
    console.error('Error fetching rides:', error);
    return { data: null, error: new Error(error.message) };
  }

  if (data && data.length > 0) {
    const rideIds = data.map((r) => r.id);
    const { data: timelineData } = await supabase
      .from('ride_timeline')
      .select('ride_id, created_at')
      .eq('status_to', 'assigned')
      .in('ride_id', rideIds);

    const assignedAtMap: Record<string, string> = {};
    if (timelineData) {
      timelineData.forEach((t) => {
        if (!assignedAtMap[t.ride_id] || new Date(t.created_at) < new Date(assignedAtMap[t.ride_id])) {
          assignedAtMap[t.ride_id] = t.created_at;
        }
      });
    }

    const enhanced = data.map((r) => ({
      ...r,
      assigned_at: (r as { assigned_at?: string }).assigned_at || assignedAtMap[r.id] || r.updated_at,
    }));

    return { data: enhanced as RideWithDetails[], error: null };
  }

  return { data: data as RideWithDetails[], error: null };
}

/**
 * Creates a new express ride service request in public.rides and records timeline creation event.
 */
export async function createRide(params: {
  customer_id?: string | null;
  company_id?: string | null;
  requester_company: string;
  requester_person: string;
  pickup_address: string;
  destination_address: string;
  initial_fare: number;
  wait_time_minutes?: number;
  wait_time_cost?: number;
  total_fare: number;
  priority?: RidePriority;
  payment_method: PaymentMethod;
  observations?: string | null;
  cargo_description?: string | null;
}): Promise<{ ride: Ride | null; error: Error | null }> {
  const cleanCargo = params.cargo_description?.trim() || '';
  const cleanObs = params.observations?.trim() || '';

  if (!cleanCargo) {
    return {
      ride: null,
      error: new Error('El campo "¿Qué lleva? / Contenido o carga" es obligatorio y no puede estar vacío.'),
    };
  }

  if (!cleanObs) {
    return {
      ride: null,
      error: new Error('El campo "Persona que recibe e instrucciones de entrega" es obligatorio y no puede estar vacío.'),
    };
  }

  const supabase = createClient();

  const userId = await getCurrentUserIdClient();

  // Fetch official atomic server-side ride code from PostgreSQL (SJ-YYMM-NNNNNN / TK-YYMM-NNNNNN)
  const { data: serverRideCode, error: rpcError } = await supabase.rpc('generate_next_ride_code', {
    p_payment_method: params.payment_method,
  });

  if (rpcError || !serverRideCode || typeof serverRideCode !== 'string' || serverRideCode.trim() === '') {
    const errorDetails = {
      message: rpcError?.message || 'No se recibió un correlativo válido desde PostgreSQL',
      code: rpcError?.code || 'RPC_NO_CODE',
      details: rpcError?.details || null,
      hint: rpcError?.hint || null,
    };
    console.error('Error al generar correlativo oficial de carrera desde PostgreSQL:', errorDetails);
    return {
      ride: null,
      error: new Error(
        `No se pudo generar el código oficial de la carrera (${errorDetails.message}). Por favor intente nuevamente.`
      ),
    };
  }

  const ridePayload = {
    ride_code: serverRideCode,
    customer_id: params.customer_id || null,
    company_id: params.company_id || null,
    requester_company: params.requester_company.trim() || 'Particular',
    requester_person: params.requester_person.trim(),
    pickup_address: params.pickup_address.trim(),
    destination_address: params.destination_address.trim(),
    initial_fare: params.initial_fare,
    wait_time_minutes: params.wait_time_minutes || 0,
    wait_time_cost: params.wait_time_cost || 0.00,
    total_fare: params.total_fare,
    status: 'pending' as RideStatus,
    priority: params.priority || 'high',
    driver_id: null,
    payment_method: params.payment_method,
    observations: cleanObs,
    cargo_description: cleanCargo,
    created_by: userId,
  };

  const { data: newRide, error } = await supabase
    .from('rides')
    .insert([ridePayload])
    .select()
    .single();

  if (error) {
    console.error('Error creating ride:', error);
    return { ride: null, error: new Error(error.message) };
  }

  // Audit timeline entry
  await addTimelineEvent({
    ride_id: newRide.id,
    status_from: null,
    status_to: 'pending',
    event_title: 'Carrera Creada',
    event_description: `Solicitud ${newRide.ride_code} registrada para ${params.requester_person} (${params.requester_company})`,
    actor_id: userId,
  });

  return { ride: newRide as Ride, error: null };
}

function triggerNotificationFlushBestEffort(): void {
  if (typeof window === 'undefined') return;
  fetch('/api/notifications/flush', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch_size: 25 }),
  }).catch(() => {
    // Best-effort flush; el cron /api/cron/notifications-dispatch cubre cualquier reintento.
  });
}

/**
 * Assigns a driver to a pending ride, updates ride status to 'assigned', and logs timeline audit atomically.
 */
export async function assignDriverToRide(
  rideId: string,
  driverId: string,
  _driverMovil?: number
): Promise<{ error: Error | null }> {
  const supabase = createClient();

  const { data, error: rpcErr } = await supabase.rpc('assign_ride_driver_atomic', {
    p_ride_id: rideId,
    p_driver_id: driverId,
  });

  if (rpcErr) {
    console.error('Error in assign_ride_driver_atomic RPC:', rpcErr);
    return { error: new Error(rpcErr.message) };
  }

  const result = data as { success: boolean; error?: string; message?: string };
  if (!result || !result.success) {
    return { error: new Error(result?.error || 'No se pudo asignar la carrera.') };
  }

  triggerNotificationFlushBestEffort();
  return { error: null };
}

/**
 * Updates ride status adhering to strict state machine rules and logs timeline audit.
 */
export async function updateRideStatus(
  rideId: string,
  newStatus: RideStatus,
  reason?: string,
  _driverIdToRelease?: string | null,
  paymentMethod?: PaymentMethod
): Promise<{ error: Error | null }> {
  const supabase = createClient();

  const { data, error: rpcErr } = await supabase.rpc('update_ride_status_atomic', {
    p_ride_id: rideId,
    p_new_status: newStatus,
    p_payment_method: paymentMethod || null,
    p_reason: reason || null,
  });

  if (rpcErr) {
    console.error('Error in update_ride_status_atomic RPC:', rpcErr);
    return { error: new Error(rpcErr.message) };
  }

  const result = data as { success?: boolean; error?: string } | null;

  if (result && result.success === false) {
    return { error: new Error(result.error || 'No se pudo actualizar la carrera.') };
  }

  if (newStatus === 'cancelled') {
    triggerNotificationFlushBestEffort();
  }

  return { error: null };
}

/**
 * Driver requests a surcharge for an active ride via canonical atomic RPC request_ride_surcharge_atomic.
 * Sets surcharge_status to 'pending' and registers timeline audit event atomically in PostgreSQL.
 */
export async function requestSurcharge(
  rideId: string,
  amount: number,
  reason: string
): Promise<{ error: Error | null }> {
  const supabase = createClient();

  if (!amount || amount <= 0) {
    return { error: new Error('El monto del sobrecargo debe ser mayor a 0.') };
  }
  if (!reason || reason.trim() === '') {
    return { error: new Error('Debe especificar un motivo para el sobrecargo.') };
  }

  const { data, error: rpcErr } = await supabase.rpc('request_ride_surcharge_atomic', {
    p_ride_id: rideId,
    p_amount: amount,
    p_reason: reason.trim(),
  });

  if (rpcErr) {
    console.error('Error in request_ride_surcharge_atomic RPC:', rpcErr);
    return { error: new Error(rpcErr.message) };
  }

  const result = data as { success?: boolean; error?: string; message?: string } | null;

  if (result && result.success === false) {
    return { error: new Error(result.error || 'No se pudo registrar la solicitud de sobrecargo.') };
  }

  return { error: null };
}

/**
 * Operator approves a pending surcharge. Updates total_fare to incorporate surcharge_amount.
 */
export async function approveSurcharge(rideId: string): Promise<{ error: Error | null }> {
  const supabase = createClient();
  const userId = await getCurrentUserIdClient();

  const { data: currentRide, error: fetchErr } = await supabase
    .from('rides')
    .select('status, initial_fare, wait_time_cost, surcharge_amount, surcharge_status')
    .eq('id', rideId)
    .single();

  if (fetchErr || !currentRide) {
    return { error: new Error('La carrera no existe.') };
  }

  if (currentRide.surcharge_status !== 'pending') {
    return { error: new Error('La carrera no tiene un sobrecargo pendiente de aprobación.') };
  }

  const surchargeAmount = Number(currentRide.surcharge_amount || 0);
  const initialFare = Number(currentRide.initial_fare || 0);
  const waitTimeCost = Number(currentRide.wait_time_cost || 0);
  const newTotalFare = initialFare + waitTimeCost + surchargeAmount;

  const { error: updateErr } = await supabase
    .from('rides')
    .update({
      surcharge_status: 'approved',
      total_fare: newTotalFare,
      updated_at: new Date().toISOString(),
    })
    .eq('id', rideId);

  if (updateErr) {
    console.error('Error approving surcharge:', updateErr);
    return { error: new Error(updateErr.message) };
  }

  await addTimelineEvent({
    ride_id: rideId,
    status_from: currentRide.status,
    status_to: currentRide.status,
    event_title: 'Sobrecargo Aprobado',
    event_description: `Sobrecargo de Bs. ${surchargeAmount.toFixed(2)} APROBADO por el operador. Nueva tarifa total: Bs. ${newTotalFare.toFixed(2)}`,
    actor_id: userId,
  });

  triggerNotificationFlushBestEffort();
  return { error: null };
}

/**
 * Operator rejects a pending surcharge. Fare remains at pre-surcharge authorized amount.
 */
export async function rejectSurcharge(
  rideId: string,
  rejectionReason?: string
): Promise<{ error: Error | null }> {
  const supabase = createClient();
  const userId = await getCurrentUserIdClient();

  const { data: currentRide, error: fetchErr } = await supabase
    .from('rides')
    .select('status, initial_fare, wait_time_cost, surcharge_amount, surcharge_status')
    .eq('id', rideId)
    .single();

  if (fetchErr || !currentRide) {
    return { error: new Error('La carrera no existe.') };
  }

  if (currentRide.surcharge_status !== 'pending') {
    return { error: new Error('La carrera no tiene un sobrecargo pendiente de aprobación.') };
  }

  const initialFare = Number(currentRide.initial_fare || 0);
  const waitTimeCost = Number(currentRide.wait_time_cost || 0);
  const originalTotalFare = initialFare + waitTimeCost;

  const { error: updateErr } = await supabase
    .from('rides')
    .update({
      surcharge_status: 'rejected',
      total_fare: originalTotalFare,
      updated_at: new Date().toISOString(),
    })
    .eq('id', rideId);

  if (updateErr) {
    console.error('Error rejecting surcharge:', updateErr);
    return { error: new Error(updateErr.message) };
  }

  const desc = rejectionReason
    ? `Sobrecargo RECHAZADO por el operador — Motivo: ${rejectionReason.trim()}`
    : 'Sobrecargo RECHAZADO por el operador. Tarifa autorizada se mantiene sin sobrecargo.';

  await addTimelineEvent({
    ride_id: rideId,
    status_from: currentRide.status,
    status_to: currentRide.status,
    event_title: 'Sobrecargo Rechazado',
    event_description: desc,
    actor_id: userId,
  });

  triggerNotificationFlushBestEffort();
  return { error: null };
}

/**
 * Reassigns an active ride (assigned/ontheway) to a new available driver atomically via RPC.
 */
export async function reassignRideDriver(
  rideIdOrParams: string | { ride_id: string; new_driver_id: string; reason_category: string; reason_detail?: string },
  newDriverId?: string,
  reasonCategory?: string,
  reasonDetail?: string
): Promise<{ success: boolean; message?: string; error?: Error | null }> {
  try {
    const rideId = typeof rideIdOrParams === 'object' ? rideIdOrParams.ride_id : rideIdOrParams;
    const driverId = typeof rideIdOrParams === 'object' ? rideIdOrParams.new_driver_id : newDriverId!;
    const category = typeof rideIdOrParams === 'object' ? rideIdOrParams.reason_category : reasonCategory!;
    const detail = typeof rideIdOrParams === 'object' ? rideIdOrParams.reason_detail : reasonDetail;

    const supabase = createClient();
    const { data, error } = await supabase.rpc('reassign_ride_driver_atomic', {
      p_ride_id: rideId,
      p_new_driver_id: driverId,
      p_reason_category: category,
      p_reason_detail: detail || null,
    });

    if (error) {
      console.error('RPC Error in reassign_ride_driver_atomic:', error);
      return { success: false, error: new Error(error.message) };
    }

    const res = data as { success: boolean; message?: string; error?: string };
    if (!res.success) {
      return { success: false, error: new Error(res.error || 'Error al reasignar carrera.') };
    }

    triggerNotificationFlushBestEffort();
    return { success: true, message: res.message };
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled exception in reassignRideDriver:', error);
    return { success: false, error };
  }
}

/**
 * Fetches structured ride reassignments with full joined details for management reporting.
 * Uses paginated batching to avoid PostgREST's 1,000-row limit (especially for "Todo el historial").
 */
export async function getRideReassignments(params?: {
  dateRange?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
}): Promise<{ data: any[] | null; error: Error | null }> {
  try {
    const supabase = createClient();

    const res = await fetchPaginatedRows<{ id: string }>(async (from, to) => {
      let query = supabase
        .from('ride_reassignments')
        .select(`
          id,
          ride_id,
          previous_driver_id,
          previous_movil_number,
          new_driver_id,
          new_movil_number,
          reason_category,
          reason_detail,
          reassigned_by,
          created_at,
          ride:rides (
            id,
            ride_code,
            requester_person,
            requester_company,
            status,
            total_fare
          ),
          previous_driver:drivers!ride_reassignments_previous_driver_id_fkey (
            id,
            movil_number,
            profile:profiles (
              full_name
            )
          ),
          new_driver:drivers!ride_reassignments_new_driver_id_fkey (
            id,
            movil_number,
            profile:profiles (
              full_name
            )
          ),
          reassigned_by_profile:profiles!ride_reassignments_reassigned_by_fkey (
            id,
            full_name,
            role
          )
        `)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (params?.startDate) {
        query = query.gte('created_at', params.startDate);
      }
      if (params?.endDate) {
        query = query.lte('created_at', params.endDate);
      }

      const { data, error } = await query.range(from, to);
      return { data: (data as { id: string }[] | null) ?? null, error };
    });

    if (res.error || !res.data) {
      console.error('Error fetching ride reassignments:', res.error);
      return { data: null, error: res.error || new Error('Error al consultar reasignaciones.') };
    }

    return { data: res.data, error: null };
  } catch (err: unknown) {
    const error = err as Error;
    return { data: null, error };
  }
}

/**
 * Invokes the atomic RPC quote_ride_fare_atomic to issue a client-facing quote (max 10 min TTL).
 */
export async function quoteRideFare(
  rideId: string,
  proposedFare: number,
  expiresInMinutes: number = 10
): Promise<{
  success: boolean;
  error?: string;
  ride_id?: string;
  quote_id?: string;
  proposed_fare?: number;
  fare_status?: string;
  expires_at?: string;
}> {
  try {
    const supabase = createClient();
    const { data, error } = await supabase.rpc('quote_ride_fare_atomic', {
      p_ride_id: rideId,
      p_proposed_fare: proposedFare,
      p_expires_in_minutes: expiresInMinutes,
      p_quote_source: 'MANUAL_OPERATOR',
    });

    if (error) {
      console.error('Error invoking quote_ride_fare_atomic:', error);
      return { success: false, error: error.message };
    }

    return data as {
      success: boolean;
      error?: string;
      ride_id?: string;
      quote_id?: string;
      proposed_fare?: number;
      fare_status?: string;
      expires_at?: string;
    };
  } catch (err: unknown) {
    console.error('Unexpected error in quoteRideFare:', err);
    return {
      success: false,
      error: (err as Error)?.message || 'Error inesperado al emitir la cotización',
    };
  }
}

/**
 * Invokes release_driver_quote_reservation_atomic for exceptional Central release with mandatory reason.
 */
export async function releaseDriverQuoteReservation(
  rideId: string,
  reason: string
): Promise<{ success: boolean; error?: string; status?: string }> {
  try {
    const supabase = createClient();
    const { data, error } = await supabase.rpc('release_driver_quote_reservation_atomic', {
      p_ride_id: rideId,
      p_reason: reason,
    });

    if (error) {
      console.error('Error invoking release_driver_quote_reservation_atomic:', error);
      return { success: false, error: error.message };
    }

    return data as { success: boolean; error?: string; status?: string };
  } catch (err: unknown) {
    console.error('Unexpected error in releaseDriverQuoteReservation:', err);
    return {
      success: false,
      error: (err as Error)?.message || 'Error inesperado al liberar la reserva',
    };
  }
}
