import { createClient as createServerClient } from '@/lib/supabase/server';
import {
  Ride,
  Company,
  Customer,
  CompanyContract,
  Profile,
  PaymentMethod,
  CompanyDestination,
  CompanyFavoriteDriver,
  EffectiveCompanyContractResolution,
} from '@/types/database.types';

export type CorporateRole = 'PRIMARY_ADMIN' | 'REQUESTER' | 'LEGACY_SHARED';

export interface CorporatePortalContext {
  company: Company;
  corporateRole: CorporateRole;
  rootCompanyId: string;
  customerId: string | null;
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
  company_id?: string | null;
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
  root_company_id_snapshot?: string | null;
  operational_unit_type?: 'MATRIX' | 'BRANCH';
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
export async function getCorporatePortalContext(
  userId: string
): Promise<CorporatePortalContext | null> {
  const supabase = await createServerClient();

  // 1. Fetch user profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();

  if (!profile) return null;

  // 2. Fetch active company user link (LEGACY_SHARED is denied portal access per D-047/H-24)
  const { data: linkData } = await supabase
    .from('company_users')
    .select('company_id, corporate_role, root_company_id, customer_id, is_active, companies:companies!company_users_company_id_fkey(*)')
    .eq('profile_id', userId)
    .eq('is_active', true)
    .maybeSingle();

  if (!linkData || !linkData.companies) return null;

  const corporateRole = (linkData.corporate_role || 'LEGACY_SHARED') as CorporateRole;
  if (corporateRole === 'LEGACY_SHARED') return null;

  const company = (linkData.companies as unknown) as Company;
  const rootCompanyId = (linkData.root_company_id as string | null) || company.parent_company_id || company.id;
  const customerId = (linkData.customer_id as string | null) || null;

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
    const { data: contractRow } = await supabase
      .from('company_contracts')
      .select('*')
      .eq('id', contractResolution.contract_id)
      .maybeSingle();
    activeContract = (contractRow as unknown as CompanyContract) || null;
  }

  const ticketAllowed = Boolean(contractResolution?.ticket_allowed);

  // 4. Fetch registered contacts of this company (subject to customers_select_policy RLS)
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

  // 6. Fetch favorite drivers if enabled by company policy (using authenticated RLS client)
  const favoriteDriversEnabled = Boolean(company.favorite_drivers_enabled);
  let favoriteDrivers: CompanyFavoriteDriver[] = [];

  if (favoriteDriversEnabled) {
    const { data: favsData } = await supabase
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
    corporateRole,
    rootCompanyId,
    customerId,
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

    const targetCompanyId = params.company_id?.trim() || company.id;

    // 3. Authoritative Contractual Route & Pricing Resolution in PostgreSQL (OWN > INHERITED > NONE)
    const { data: fareRows, error: fareErr } = await supabase.rpc('resolve_effective_corporate_fare', {
      p_company_id: targetCompanyId,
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

    let fareStatus: 'confirmed' | 'pending_confirmation';
    let matchedLabel: string | null = null;
    let authoritativePickup = pickupAddress;
    let authoritativeDestination = destinationAddress;

    if (resolvedFare?.matched && Number(resolvedFare.base_fare) > 0) {
      fareStatus = 'confirmed';
      matchedLabel = resolvedFare.destination_label;
      if (resolvedFare.canonical_origin_address) {
        authoritativePickup = resolvedFare.canonical_origin_address;
      }
      if (resolvedFare.canonical_destination_address) {
        authoritativeDestination = resolvedFare.canonical_destination_address;
      }
    } else {
      fareStatus = 'pending_confirmation';
      matchedLabel = null;
    }

    // Combine cargo description and delivery observations cleanly
    const formattedCargo = params.cargo_type
      ? `[${params.cargo_type.trim()}] ${cargoDescription}`
      : cargoDescription;

    const formattedObservations = `Destinatario: ${recipientName} | Instrucciones: ${instructions} | Solicitante: ${requesterPerson} | Pago: ${paymentMethod}`;

    // 4. Create ride atomically via SECURITY DEFINER RPC (enforces PRIMARY_ADMIN / REQUESTER + matrix direct or branch + LEGACY_SHARED isolation)
    const { data: newRideId, error: createRpcErr } = await supabase.rpc('create_corporate_ride_atomic', {
      p_company_id: targetCompanyId,
      p_pickup_address: authoritativePickup,
      p_destination_address: authoritativeDestination,
      p_observations: formattedObservations,
      p_cargo_description: formattedCargo,
    });

    if (createRpcErr || !newRideId) {
      console.error('Error en create_corporate_ride_atomic:', createRpcErr);
      return { ride: null, error: createRpcErr?.message || 'Error al guardar la solicitud de carrera.' };
    }

    // Fetch created ride respecting RLS
    const { data: newRide, error: fetchRideErr } = await supabase
      .from('rides')
      .select('*')
      .eq('id', newRideId)
      .single();

    if (fetchRideErr || !newRide) {
      console.error('Error recuperando carrera corporativa creada:', fetchRideErr);
      return { ride: null, error: fetchRideErr?.message || 'Error al recuperar la carrera registrada.' };
    }

    // 5. Favorite Driver Assignment Handling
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
          const { data: updatedRide } = await supabase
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
  rootCompanyId: string,
  limit: number = 50
): Promise<{ data: CorporateRideDetails[] | null; error: string | null }> {
  try {
    const supabase = await createServerClient();

    const { data, error } = await supabase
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
      .eq('root_company_id_snapshot', rootCompanyId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('Error fetching company rides:', error);
      return { data: null, error: error.message };
    }

    const enriched = ((data || []) as unknown as CorporateRideDetails[]).map((r) => ({
      ...r,
      operational_unit_type:
        r.company_id && r.root_company_id_snapshot && r.company_id === r.root_company_id_snapshot
          ? ('MATRIX' as const)
          : ('BRANCH' as const),
    }));

    return { data: enriched, error: null };
  } catch (err: unknown) {
    console.error('Excepción en getCompanyRides:', err);
    return { data: null, error: (err as Error).message || 'Error al consultar carreras.' };
  }
}
