import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import {
  Ride,
  Company,
  Customer,
  CompanyContract,
  Profile,
  RidePriority,
  PaymentMethod,
  CompanyDestination,
  CompanyFavoriteDriver,
  EffectiveCompanyContractResolution,
} from '@/types/database.types';

export interface CorporatePortalContext {
  company: Company;
  activeContract: CompanyContract | null;
  contractResolution: EffectiveCompanyContractResolution | null;
  ticketAllowed: boolean;
  contacts: Customer[];
  userProfile: Profile;
  destinations: CompanyDestination[];
  favoriteDrivers: CompanyFavoriteDriver[];
  favoriteDriversEnabled: boolean;
}

export interface CreateCorporateRideParams {
  requester_person?: string;
  customer_id?: string | null;
  destination_id?: string | null;
  pickup_address: string;
  destination_address: string;
  cargo_type?: string | null;
  cargo_description: string;
  recipient_name?: string;
  observations?: string;
  delivery_notes?: string;
  preferred_driver_id?: string | null;
  payment_method: PaymentMethod;
}

export interface FavoriteAssignmentResult {
  success: boolean;
  assigned: boolean;
  fare_pending?: boolean;
  driver_id?: string;
  movil_number?: number;
  driver_name?: string;
  reason?: string;
  message?: string;
  error?: string;
}

export interface CreateCorporateRideResult {
  ride: Ride | null;
  error: string | null;
  fare_status?: 'confirmed' | 'pending_confirmation';
  is_contractual?: boolean;
  matched_destination_label?: string | null;
  favorite_assignment?: FavoriteAssignmentResult | null;
}

export interface CorporateRideDetails extends Ride {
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
  corporate_ticket?: {
    id: string;
    ticket_code: string;
    amount: number;
    status: string;
  } | null;
}

/**
 * Returns an administrative Supabase client using Service Role
 * for internal authoritative queries.
 */
function getAdminClient() {
  // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'lib/services/corporate-rides') : undefined;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Configuración de servidor incompleta: Credenciales de servicio no disponibles.');
  }

  return createAdminClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Resolves the authenticated corporate context for a given user:
 * - Checks company link in company_users
 * - Validates company status
 * - Checks active contract and ticket eligibility
 * - Fetches registered company contacts
 * - Fetches active contractual destinations (company_destinations)
 * - Fetches active favorite drivers if enabled (company_favorite_drivers)
 */
export async function getCorporatePortalContext(
  userId: string
): Promise<CorporatePortalContext | null> {
  const supabase = await createServerClient();
  const admin = getAdminClient();

  // 1. Fetch user profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();

  if (!profile) return null;

  // 2. Fetch company user link
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, companies(*)')
    .eq('profile_id', userId)
    .single();

  if (!linkData || !linkData.companies) return null;

  const company = (linkData.companies as unknown) as Company;

  // 3. Canonical contract resolution (America/La_Paz, Matrix -> Branch inheritance, expired_operative)
  const { data: contractResRows, error: contractResErr } = await supabase.rpc(
    'resolve_effective_company_contract',
    { p_company_id: company.id }
  );
  if (contractResErr) {
    console.error('Error in resolve_effective_company_contract:', contractResErr);
  }
  const contractResolution = (
    Array.isArray(contractResRows) ? contractResRows[0] : contractResRows
  ) as EffectiveCompanyContractResolution | null;

  let activeContract: CompanyContract | null = null;
  if (contractResolution?.ticket_allowed && contractResolution.contract_id) {
    const { data: contractRow } = await admin
      .from('company_contracts')
      .select('*')
      .eq('id', contractResolution.contract_id)
      .maybeSingle();
    activeContract = (contractRow as unknown as CompanyContract) || null;
  }

  const ticketAllowed = Boolean(contractResolution?.ticket_allowed);

  // 4. Fetch registered contacts of this company
  const { data: contactsData } = await supabase
    .from('customers')
    .select('*')
    .eq('company_id', company.id)
    .eq('is_active', true)
    .order('full_name', { ascending: true });

  // 5. Canonical corporate tariff resolution (OWN > INHERITED)
  const { data: destinationsData, error: destErr } = await supabase.rpc(
    'resolve_effective_company_destinations',
    { p_company_id: company.id }
  );
  if (destErr) {
    console.error('Error in resolve_effective_company_destinations:', destErr);
  }

  // 6. Fetch favorite drivers if enabled by company policy
  const favoriteDriversEnabled = Boolean(company.favorite_drivers_enabled);
  let favoriteDrivers: CompanyFavoriteDriver[] = [];

  if (favoriteDriversEnabled) {
    const { data: favsData } = await admin
      .from('company_favorite_drivers')
      .select(`
        *,
        driver:drivers (
          id,
          movil_number,
          vehicle_type,
          vehicle_plate,
          status,
          profile:profiles (
            full_name,
            phone
          )
        )
      `)
      .eq('company_id', company.id)
      .eq('is_active', true);

    if (favsData) {
      // Exclude drivers who are inactive or given 'baja'
      favoriteDrivers = (favsData as unknown as CompanyFavoriteDriver[]).filter(
        (f) => f.driver && f.driver.status !== 'baja'
      );
    }
  }

  return {
    company,
    activeContract,
    contractResolution: contractResolution || null,
    ticketAllowed,
    contacts: (contactsData || []) as Customer[],
    userProfile: profile as Profile,
    destinations: (destinationsData || []) as CompanyDestination[],
    favoriteDrivers,
    favoriteDriversEnabled,
  };
}

/**
 * Creates a new express ride service request from the corporate portal.
 * Guaranteed server-side security:
 * - Derives company_id strictly from authenticated session (no tenant spoofing)
 * - Computes fare authoritatively from company_destinations (never trusts client fare)
 * - If route is not contractual, records fare_status = 'pending_confirmation' with initial_fare = 0.00
 * - Validates mandatory non-empty fields: pickup, destination, cargo, recipient, instructions
 * - Eliminates client priority override (defaults to standard 'high')
 * - Generates official atomic code via generate_next_ride_code
 * - Atomically attempts preferred favorite driver assignment via assign_corporate_favorite_driver_atomic
 * - Audits lifecycle in ride_timeline
 */
export async function createCorporateRide(
  userId: string,
  params: CreateCorporateRideParams
): Promise<CreateCorporateRideResult> {
  try {
    const context = await getCorporatePortalContext(userId);
    if (!context) {
      return { ride: null, error: 'Usuario no vinculado a una empresa autorizada.' };
    }

    const { company, activeContract, contractResolution, ticketAllowed, favoriteDriversEnabled } = context;

    if (company.status !== 'active') {
      return {
        ride: null,
        error: 'La cuenta corporativa se encuentra inactiva o suspendida. Comuníquese con la administración de MotoJAT.',
      };
    }

    // 1. Validate mandatory fields (reject empty or whitespace-only)
    const pickupAddress = params.pickup_address?.trim();
    const destinationAddress = params.destination_address?.trim();
    if (!pickupAddress || !destinationAddress) {
      return {
        ride: null,
        error: 'Las direcciones de recojo (origen) y entrega (destino) son obligatorias.',
      };
    }

    const cargoDescription = params.cargo_description?.trim();
    if (!cargoDescription) {
      return {
        ride: null,
        error: 'La descripción del contenido del envío es obligatoria.',
      };
    }

    let recipientName = params.recipient_name?.trim() || '';
    let instructions = params.observations?.trim() || '';

    if (params.delivery_notes && (!recipientName || !instructions)) {
      const raw = params.delivery_notes.trim();
      const dotMatch = raw.match(/^([^.]+)\.\s*([\s\S]+)$/);
      const newlineMatch = raw.match(/^([^\n]+)\n\s*([\s\S]+)$/);
      const dashMatch = raw.match(/^([^-;]+)[-;]\s*([\s\S]+)$/);

      if (dotMatch && dotMatch[1].trim() && dotMatch[2].trim()) {
        recipientName = recipientName || dotMatch[1].trim();
        instructions = instructions || dotMatch[2].trim();
      } else if (newlineMatch && newlineMatch[1].trim() && newlineMatch[2].trim()) {
        recipientName = recipientName || newlineMatch[1].trim();
        instructions = instructions || newlineMatch[2].trim();
      } else if (dashMatch && dashMatch[1].trim() && dashMatch[2].trim()) {
        recipientName = recipientName || dashMatch[1].trim();
        instructions = instructions || dashMatch[2].trim();
      } else {
        recipientName = recipientName || raw;
        instructions = instructions || raw;
      }
    }

    if (!recipientName) {
      return {
        ride: null,
        error: 'El nombre y contacto del destinatario son obligatorios.',
      };
    }

    if (!instructions) {
      return {
        ride: null,
        error: 'Las instrucciones y observaciones de entrega son obligatorias.',
      };
    }

    // Resolve requester person
    const requesterPerson = params.requester_person?.trim() || context.userProfile?.full_name || 'Personal Corporativo';

    // Validate customer_id if provided
    let validCustomerId: string | null = null;
    if (params.customer_id) {
      const matchContact = context.contacts.find((c) => c.id === params.customer_id);
      if (matchContact) {
        validCustomerId = matchContact.id;
      }
    }

    // 2. Validate payment method against company contract
    const paymentMethod = params.payment_method;
    if (!['Efectivo', 'QR', 'Ticket'].includes(paymentMethod)) {
      return {
        ride: null,
        error: 'La forma de pago seleccionada es inválida. Debe ser Efectivo, QR o Ticket.',
      };
    }

    if (paymentMethod === 'Ticket' && !ticketAllowed) {
      return {
        ride: null,
        error:
          contractResolution?.warning_message ||
          'Su empresa no cuenta con un convenio/contrato habilitado para pagos con Ticket. Seleccione Efectivo o QR.',
      };
    }

    const supabase = await createServerClient();
    const admin = getAdminClient();

    // 3. Authoritative Contractual Route & Pricing Resolution in PostgreSQL (OWN > INHERITED > NONE)
    const { data: fareRows, error: fareErr } = await supabase.rpc('resolve_effective_corporate_fare', {
      p_company_id: company.id,
      p_pickup_address: pickupAddress,
      p_destination_address: destinationAddress,
      p_destination_id: params.destination_id || null,
    });

    if (fareErr) {
      return {
        ride: null,
        error: `Error al resolver tarifa contractual: ${fareErr.message}`,
      };
    }

    const resolvedFare = (Array.isArray(fareRows) ? fareRows[0] : fareRows) as {
      matched: boolean;
      tariff_source: 'OWN' | 'INHERITED' | 'NONE';
      destination_id: string | null;
      destination_label: string | null;
      base_fare: number;
      fare_status: 'confirmed' | 'pending_confirmation';
      canonical_origin_address?: string | null;
      canonical_destination_address?: string | null;
    } | null;

    let initialFare: number;
    let totalFare: number;
    let fareStatus: 'confirmed' | 'pending_confirmation';
    let matchedLabel: string | null = null;
    let authoritativePickup = pickupAddress;
    let authoritativeDestination = destinationAddress;

    if (resolvedFare?.matched && Number(resolvedFare.base_fare) > 0) {
      initialFare = Number(resolvedFare.base_fare);
      totalFare = Number(resolvedFare.base_fare);
      fareStatus = 'confirmed';
      matchedLabel = resolvedFare.destination_label;
      if (resolvedFare.canonical_origin_address) {
        authoritativePickup = resolvedFare.canonical_origin_address;
      }
      if (resolvedFare.canonical_destination_address) {
        authoritativeDestination = resolvedFare.canonical_destination_address;
      }
    } else {
      initialFare = 0.00;
      totalFare = 0.00;
      fareStatus = 'pending_confirmation';
      matchedLabel = null;
    }

    // 4. Generate atomic official sequential ride code
    const { data: serverRideCode, error: rpcErr } = await supabase.rpc('generate_next_ride_code', {
      p_payment_method: paymentMethod,
    });
    if (rpcErr) {
      console.error('Error generando correlativo de carrera:', rpcErr);
    }

    // Combine cargo description and delivery observations cleanly
    const formattedCargo = params.cargo_type
      ? `[${params.cargo_type.trim()}] ${cargoDescription}`
      : cargoDescription;

    const formattedObservations = `Destinatario: ${recipientName} | Instrucciones: ${instructions}`;

    // 5. Construct secure payload
    const ridePayload = {
      ride_code: serverRideCode || undefined,
      company_id: company.id,
      customer_id: validCustomerId,
      requester_company: company.trade_name || company.business_name,
      requester_person: requesterPerson,
      pickup_address: authoritativePickup,
      destination_address: authoritativeDestination,
      initial_fare: initialFare,
      wait_time_minutes: 0,
      wait_time_cost: 0.00,
      total_fare: totalFare,
      status: 'pending',
      priority: 'high' as RidePriority, // Fixed standard corporate priority
      driver_id: null,
      payment_method: paymentMethod,
      cargo_description: formattedCargo,
      observations: formattedObservations,
      created_by: userId,
      fare_status: fareStatus,
      fare_confirmed_at: fareStatus === 'confirmed' ? new Date().toISOString() : null,
      fare_confirmed_by: null,
    };

    const { data: newRide, error: insertErr } = await admin
      .from('rides')
      .insert([ridePayload])
      .select()
      .single();

    if (insertErr || !newRide) {
      console.error('Error insertando carrera corporativa:', insertErr);
      return { ride: null, error: insertErr?.message || 'Error al guardar la solicitud de carrera.' };
    }

    // 6. Record timeline audit entry
    const timelineEventTitle = fareStatus === 'confirmed'
      ? 'Carrera Creada — Portal Corporativo'
      : 'Carrera Creada — Tarifa Pendiente';

    const timelineDescription = fareStatus === 'confirmed'
      ? `Solicitud ${newRide.ride_code} registrada con tarifa pactada Bs. ${totalFare.toFixed(2)}${matchedLabel ? ` (Convenio: ${matchedLabel})` : ''}. Solicitada por ${requesterPerson}.`
      : `Solicitud ${newRide.ride_code} registrada con TARIFA PENDIENTE DE COTIZACIÓN por Central. Ruta fuera de tarifario. Solicitada por ${requesterPerson}.`;

    await admin.from('ride_timeline').insert([
      {
        ride_id: newRide.id,
        status_from: null,
        status_to: 'pending',
        event_title: timelineEventTitle,
        event_description: timelineDescription,
        actor_id: userId,
        created_at: new Date().toISOString(),
      },
    ]);

    // 7. Favorite Driver Assignment Handling
    let favoriteAssignmentResult: FavoriteAssignmentResult | null = null;
    let finalRide = newRide as Ride;

    if (params.preferred_driver_id && favoriteDriversEnabled) {
      const { data: assignData, error: assignErr } = await supabase.rpc(
        'assign_corporate_favorite_driver_atomic',
        {
          p_ride_id: newRide.id,
          p_preferred_driver_id: params.preferred_driver_id,
        }
      );

      if (assignErr) {
        console.warn('Advertencia al invocar assign_corporate_favorite_driver_atomic:', assignErr);
        favoriteAssignmentResult = {
          success: false,
          assigned: false,
          error: assignErr.message,
        };
      } else if (assignData) {
        favoriteAssignmentResult = assignData as FavoriteAssignmentResult;
        if (assignData.assigned) {
          // Fetch updated ride row with assigned driver_id and status
          const { data: updatedRide } = await admin
            .from('rides')
            .select('*')
            .eq('id', newRide.id)
            .single();
          if (updatedRide) {
            finalRide = updatedRide as Ride;
          }
        }
      }
    }

    return {
      ride: finalRide,
      error: null,
      fare_status: fareStatus,
      is_contractual: fareStatus === 'confirmed',
      matched_destination_label: matchedLabel,
      favorite_assignment: favoriteAssignmentResult,
    };
  } catch (err: unknown) {
    console.error('Excepción inesperada en createCorporateRide:', err);
    return { ride: null, error: (err as Error).message || 'Error interno del servidor.' };
  }
}

/**
 * Retrieves all rides for a given company ordered by created_at DESC.
 * Joins driver details and corporate ticket information.
 */
export async function getCompanyRides(
  companyId: string,
  limit: number = 50
): Promise<{ data: CorporateRideDetails[] | null; error: string | null }> {
  try {
    const admin = getAdminClient();

    const { data, error } = await admin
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
        corporate_ticket:corporate_tickets (
          id,
          ticket_code,
          amount,
          status
        )
      `)
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('Error fetching company rides:', error);
      return { data: null, error: error.message };
    }

    return { data: (data || []) as unknown as CorporateRideDetails[], error: null };
  } catch (err: unknown) {
    console.error('Excepción en getCompanyRides:', err);
    return { data: null, error: (err as Error).message || 'Error al consultar carreras.' };
  }
}
