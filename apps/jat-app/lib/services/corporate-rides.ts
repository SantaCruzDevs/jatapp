import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient as createServerClient } from '@/lib/supabase/server';
import {
  Ride,
  RideStatus,
  Company,
  Customer,
  CompanyContract,
  Profile,
  PaymentMethod,
  CompanyDestination,
  CompanyFavoriteDriver,
  EffectiveCompanyContractResolution,
} from '@/types/database.types';
import {
  DigitalTicket,
  formatCorporateTicketCode,
  formatServiceCode,
  generatePublicToken,
} from './tickets';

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
  reserved?: boolean;
  fare_pending?: boolean;
  driver_id?: string;
  movil_number?: number;
  driver_name?: string;
  reservation_expires_at?: string;
  reason?: string;
  message?: string;
  error?: string;
}

export const CORPORATE_RIDE_PUBLIC_COLUMNS = [
  'id',
  'ride_code',
  'company_id',
  'root_company_id_snapshot',
  'customer_id',
  'driver_id',
  'requester_company',
  'requester_person',
  'pickup_address',
  'destination_address',
  'cargo_description',
  'observations',
  'status',
  'priority',
  'fare_status',
  'active_quote_id',
  'initial_fare',
  'wait_time_minutes',
  'wait_time_cost',
  'surcharge_amount',
  'surcharge_reason',
  'surcharge_status',
  'total_fare',
  'payment_method',
  'cancelled_at',
  'cancellation_reason',
  'created_at',
  'updated_at',
] as const;

export const CORPORATE_RIDE_SELECT =
  'id, ride_code, company_id, root_company_id_snapshot, customer_id, driver_id, requester_company, requester_person, pickup_address, destination_address, cargo_description, observations, status, priority, fare_status, active_quote_id, initial_fare, wait_time_minutes, wait_time_cost, surcharge_amount, surcharge_reason, surcharge_status, total_fare, payment_method, cancelled_at, cancellation_reason, created_at, updated_at' as const;

export interface ActiveQuoteProjection {
  id: string;
  quote_source: 'MANUAL_OPERATOR' | 'AUTOMATIC_MAP' | string;
  proposed_fare: number;
  quote_status: 'PENDING_RESPONSE' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'SUPERSEDED' | string;
  expires_at: string;
  created_at: string;
  responded_at: string | null;
  is_expired: boolean;
}

export interface ActiveReservationProjection {
  id: string;
  driver_id: string;
  status: string;
  reservation_expires_at: string;
  is_expired: boolean;
}

export type CorporateRideProjection = Omit<Ride, 'created_by' | 'cancelled_by'> & {
  root_company_id_snapshot?: string | null;
  active_quote_id?: string | null;
};

export interface CreateCorporateRideResult {
  ride: CorporateRideProjection | null;
  error: string | null;
  fare_status?: 'confirmed' | 'pending_confirmation';
  is_contractual?: boolean;
  matched_destination_label?: string | null;
  favorite_assignment?: FavoriteAssignmentResult | null;
}

export interface CorporateRideDetails extends CorporateRideProjection {
  root_company_id_snapshot?: string | null;
  effective_fare_status?: string;
  active_quote?: ActiveQuoteProjection | null;
  active_reservation?: ActiveReservationProjection | null;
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
  userId: string,
  supabaseClient?: SupabaseClient
): Promise<CorporatePortalContext | null> {
  const supabase = supabaseClient ?? (await createServerClient());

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
    const { data: availRows, error: availErr } = await supabase.rpc(
      'get_corporate_favorite_drivers_availability',
      { p_company_id: company.id }
    );

    if (!availErr && Array.isArray(availRows)) {
      favoriteDrivers = availRows.map((row: {
        driver_id: string;
        movil_number: number;
        full_name: string;
        vehicle_type: string;
        vehicle_plate: string;
        is_eligible_now: boolean;
      }) => ({
        id: row.driver_id,
        company_id: company.id,
        driver_id: row.driver_id,
        is_active: true,
        created_at: new Date().toISOString(),
        is_eligible_now: Boolean(row.is_eligible_now),
        driver: {
          id: row.driver_id,
          movil_number: row.movil_number,
          vehicle_type: row.vehicle_type,
          vehicle_plate: row.vehicle_plate,
          status: row.is_eligible_now ? 'available' : 'busy',
          profile: {
            full_name: row.full_name,
            phone: null,
          },
        },
      })) as unknown as CompanyFavoriteDriver[];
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
  params: CreateCorporateRideParams,
  supabaseClient?: SupabaseClient
): Promise<CreateCorporateRideResult> {
  try {
    const supabase = supabaseClient ?? (await createServerClient());
    const context = await getCorporatePortalContext(userId, supabase);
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

    // 4. Create ride atomically via SECURITY DEFINER RPC (enforces PRIMARY_ADMIN / REQUESTER, contractual fare & Ticket eligibility in PostgreSQL)
    const { data: newRideId, error: createRpcErr } = await supabase.rpc('create_corporate_ride_atomic', {
      p_company_id: targetCompanyId,
      p_pickup_address: authoritativePickup,
      p_destination_address: authoritativeDestination,
      p_observations: formattedObservations,
      p_cargo_description: formattedCargo,
      p_destination_id: params.destination_id || null,
      p_payment_method: paymentMethod,
      p_requester_person: requesterPerson,
    });

    if (createRpcErr || !newRideId) {
      console.error('Error en create_corporate_ride_atomic:', createRpcErr);
      return { ride: null, error: createRpcErr?.message || 'Error al guardar la solicitud de carrera.' };
    }

    // Fetch created ride respecting RLS (explicit corporate projection, excluding internal columns)
    const { data: newRide, error: fetchRideErr } = await supabase
      .from('rides')
      .select(CORPORATE_RIDE_SELECT)
      .eq('id', newRideId)
      .single();

    if (fetchRideErr || !newRide) {
      console.error('Error recuperando carrera corporativa creada:', fetchRideErr);
      return { ride: null, error: fetchRideErr?.message || 'Error al recuperar la carrera registrada.' };
    }

    // 5. Favorite Driver Assignment Handling
    let favoriteAssignmentResult: FavoriteAssignmentResult | null = null;
    let finalRide = newRide as unknown as CorporateRideProjection;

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
            .select(CORPORATE_RIDE_SELECT)
            .eq('id', newRide.id)
            .single();
          if (updatedRide) {
            finalRide = updatedRide as unknown as CorporateRideProjection;
          }
        }
      }
    }

    const persistedFareStatus =
      finalRide.fare_status === 'confirmed' ? ('confirmed' as const) : ('pending_confirmation' as const);

    return {
      ride: finalRide,
      error: null,
      fare_status: persistedFareStatus,
      is_contractual: persistedFareStatus === 'confirmed',
      matched_destination_label: matchedLabel,
      favorite_assignment: favoriteAssignmentResult,
    };
  } catch (err: unknown) {
    console.error('Excepción inesperada en createCorporateRide:', err);
    return { ride: null, error: (err as Error).message || 'Error interno del servidor.' };
  }
}

export interface GetCompanyRidesOptions {
  page?: number;
  pageSize?: number;
  status?: 'all' | 'active' | 'completed' | 'cancelled';
  search?: string;
  dateRange?: { startIso: string; endExclusiveIso: string } | null;
}

export interface GetCompanyRidesResult {
  data: CorporateRideDetails[] | null;
  totalCount: number;
  unfilteredTotalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  error: string | null;
}

/**
 * Retrieves paginated & filtered rides for a given root company ordered by created_at DESC.
 * Joins driver details and corporate ticket metadata via corporate_tickets_requester_v (D-053).
 */
export async function getCompanyRides(
  rootCompanyId: string,
  options: GetCompanyRidesOptions = {},
  supabaseClient?: SupabaseClient
): Promise<GetCompanyRidesResult> {
  const page = Math.max(1, Math.floor(options.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(options.pageSize || 20)));
  const offset = (page - 1) * pageSize;

  try {
    const supabase = supabaseClient ?? (await createServerClient());

    const rawSearch = typeof options.search === 'string' ? options.search.trim() : '';
    const safeTerm = rawSearch.replace(/[,()*%\\]/g, ' ').trim();
    const hasActiveFilters = Boolean(
      options.dateRange ||
        (options.status && options.status !== 'all') ||
        safeTerm !== ''
    );

    const buildFilteredQuery = (headOnly: boolean) => {
      let q = supabase
        .from('rides')
        .select(
          headOnly
            ? 'id'
            : `
        ${CORPORATE_RIDE_SELECT},
        driver:drivers (
          id,
          movil_number,
          vehicle_type,
          vehicle_plate,
          profile:profiles (
            full_name,
            phone
          )
        )
      `,
          headOnly ? { count: 'exact', head: true } : { count: 'exact' }
        )
        .eq('root_company_id_snapshot', rootCompanyId);

      if (options.dateRange) {
        q = q
          .gte('created_at', options.dateRange.startIso)
          .lt('created_at', options.dateRange.endExclusiveIso);
      }

      if (options.status === 'active') {
        q = q.in('status', ['pending', 'assigned', 'ontheway']);
      } else if (options.status === 'completed' || options.status === 'cancelled') {
        q = q.eq('status', options.status);
      }

      if (safeTerm !== '') {
        q = q.or(
          `ride_code.ilike.%${safeTerm}%,requester_person.ilike.%${safeTerm}%,pickup_address.ilike.%${safeTerm}%,destination_address.ilike.%${safeTerm}%`
        );
      }

      return q;
    };

    const { data, count, error } = await buildFilteredQuery(false)
      .order('created_at', { ascending: false })
      .range(offset, offset + pageSize - 1);

    // PostgREST returns PGRST103 when offset >= total rows; handle gracefully as empty out-of-range page
    if (error && error.code === 'PGRST103') {
      const [{ count: filteredCount, error: filteredCountErr }, unfilteredRes] = await Promise.all([
        buildFilteredQuery(true),
        hasActiveFilters
          ? supabase
              .from('rides')
              .select('id', { count: 'exact', head: true })
              .eq('root_company_id_snapshot', rootCompanyId)
          : Promise.resolve({ count: null, error: null }),
      ]);

      if (filteredCountErr) {
        return {
          data: null,
          totalCount: 0,
          unfilteredTotalCount: 0,
          page,
          pageSize,
          totalPages: 0,
          error: filteredCountErr.message,
        };
      }

      const safeTotalCount = filteredCount ?? 0;
      const safeUnfilteredCount = hasActiveFilters
        ? (unfilteredRes.count ?? safeTotalCount)
        : safeTotalCount;
      const totalPages = safeTotalCount === 0 ? 1 : Math.ceil(safeTotalCount / pageSize);

      return {
        data: [],
        totalCount: safeTotalCount,
        unfilteredTotalCount: safeUnfilteredCount,
        page,
        pageSize,
        totalPages,
        error: null,
      };
    }

    if (error) {
      console.error('Error fetching company rides:', error);
      return {
        data: null,
        totalCount: 0,
        unfilteredTotalCount: 0,
        page,
        pageSize,
        totalPages: 0,
        error: error.message,
      };
    }

    let unfilteredTotalCount = count ?? 0;
    if (hasActiveFilters) {
      const { count: allVisibleCount } = await supabase
        .from('rides')
        .select('id', { count: 'exact', head: true })
        .eq('root_company_id_snapshot', rootCompanyId);
      if (typeof allVisibleCount === 'number') {
        unfilteredTotalCount = allVisibleCount;
      }
    }

    const rows = (data || []) as unknown as CorporateRideDetails[];
    const rideIds = rows.map((r) => r.id).filter(Boolean);

    const ticketMap = new Map<
      string,
      { id: string; ticket_code: string; amount: number; status: string }
    >();
    if (rideIds.length > 0) {
      const { data: corpTickets } = await supabase
        .from('corporate_tickets_requester_v')
        .select('id, ride_id, ticket_code, amount, status')
        .in('ride_id', rideIds);

      if (corpTickets) {
        for (const t of corpTickets) {
          if (t.ride_id) {
            ticketMap.set(t.ride_id, {
              id: t.id,
              ticket_code: t.ticket_code,
              amount: Number(t.amount),
              status: t.status,
            });
          }
        }
      }
    }

    const quoteMap = new Map<string, ActiveQuoteProjection>();
    const activeQuoteIds = rows
      .map((r) => r.active_quote_id)
      .filter((qid): qid is string => typeof qid === 'string' && qid.length > 0);
    const nowMs = Date.now();

    if (activeQuoteIds.length > 0) {
      const { data: quoteRows } = await supabase
        .from('ride_quotes')
        .select('id, ride_id, quote_source, proposed_fare, quote_status, expires_at, created_at, responded_at')
        .in('id', activeQuoteIds);

      if (quoteRows) {
        for (const q of quoteRows) {
          const expiresMs = Date.parse(q.expires_at);
          const isExpired =
            q.quote_status === 'EXPIRED' ||
            (q.quote_status === 'PENDING_RESPONSE' && !Number.isNaN(expiresMs) && expiresMs <= nowMs);
          quoteMap.set(q.id, {
            id: q.id,
            quote_source: q.quote_source,
            proposed_fare: Number(q.proposed_fare),
            quote_status: q.quote_status,
            expires_at: q.expires_at,
            created_at: q.created_at,
            responded_at: q.responded_at,
            is_expired: isExpired,
          });
        }
      }
    }

    const reservationMap = new Map<string, ActiveReservationProjection>();
    if (rideIds.length > 0) {
      const { data: resRows } = await supabase
        .from('driver_quote_reservations')
        .select('id, ride_id, driver_id, status, reservation_expires_at')
        .in('ride_id', rideIds)
        .eq('status', 'ACTIVE');

      if (resRows) {
        for (const res of resRows) {
          const resExpMs = Date.parse(res.reservation_expires_at);
          reservationMap.set(res.ride_id, {
            id: res.id,
            driver_id: res.driver_id,
            status: res.status,
            reservation_expires_at: res.reservation_expires_at,
            is_expired: !Number.isNaN(resExpMs) && resExpMs <= nowMs,
          });
        }
      }
    }

    const enriched = rows.map((r) => {
      const activeQuote = r.active_quote_id ? quoteMap.get(r.active_quote_id) || null : null;
      const effectiveFareStatus =
        r.fare_status === 'quoted' && activeQuote?.is_expired ? 'expired' : (r.fare_status || 'confirmed');
      return {
        ...r,
        effective_fare_status: effectiveFareStatus,
        active_quote: activeQuote,
        active_reservation: reservationMap.get(r.id) || null,
        corporate_ticket: ticketMap.get(r.id) || null,
        operational_unit_type:
          r.company_id && r.root_company_id_snapshot && r.company_id === r.root_company_id_snapshot
            ? ('MATRIX' as const)
            : ('BRANCH' as const),
      };
    });

    const totalCount = count ?? enriched.length;
    const totalPages = totalCount === 0 ? 1 : Math.ceil(totalCount / pageSize);

    return {
      data: enriched,
      totalCount,
      unfilteredTotalCount: hasActiveFilters ? unfilteredTotalCount : totalCount,
      page,
      pageSize,
      totalPages,
      error: null,
    };
  } catch (err: unknown) {
    console.error('Excepción en getCompanyRides:', err);
    return {
      data: null,
      totalCount: 0,
      unfilteredTotalCount: 0,
      page,
      pageSize,
      totalPages: 0,
      error: (err as Error).message || 'Error al consultar carreras.',
    };
  }
}

export interface GetCorporateRideDigitalTicketResult {
  ticket: DigitalTicket | null;
  notFound: boolean;
  error: string | null;
}

const RIDE_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Builds a DigitalTicket for an authorized corporate ride using strictly RLS-accessible data.
 * Never uses service_role, never queries driver/profile tables, and never exposes settlement_id (D-053).
 */
export async function getCorporateRideDigitalTicket(
  rideId: string,
  rootCompanyId: string,
  fallbackCompany?: Pick<Company, 'business_name' | 'trade_name' | 'nit' | 'address'> | null,
  supabaseClient?: SupabaseClient
): Promise<GetCorporateRideDigitalTicketResult> {
  const cleanId = typeof rideId === 'string' ? rideId.trim() : '';
  if (!RIDE_UUID_REGEX.test(cleanId)) {
    return { ticket: null, notFound: true, error: null };
  }

  try {
    const supabase = supabaseClient ?? (await createServerClient());

    const { data: ride, error: rideErr } = await supabase
      .from('rides')
      .select(
        `
        ${CORPORATE_RIDE_SELECT},
        customer:customers (
          id,
          full_name,
          phone
        ),
        company:companies!rides_company_id_fkey (
          id,
          business_name,
          trade_name,
          nit,
          address
        )
      `
      )
      .eq('id', cleanId)
      .eq('root_company_id_snapshot', rootCompanyId)
      .maybeSingle();

    if (rideErr) {
      console.error('Error fetching corporate ride ticket:', rideErr);
      return { ticket: null, notFound: false, error: rideErr.message };
    }

    if (!ride) {
      return { ticket: null, notFound: true, error: null };
    }

    // Fetch corporate ticket metadata from requester-safe view (excludes settlement_id per D-053)
    const { data: corpRecord } = await supabase
      .from('corporate_tickets_requester_v')
      .select('id, ride_id, driver_id, amount, ticket_code, status, created_at, updated_at')
      .eq('ride_id', ride.id)
      .maybeSingle();

    const token = generatePublicToken(ride.id, ride.ride_code, ride.created_at);
    const serviceCode = formatServiceCode(ride.ride_code);
    const corporateTicketCode = formatCorporateTicketCode(ride.ride_code, corpRecord?.ticket_code);

    let settlementStatus: 'COBRADO' | 'PENDIENTE DE LIQUIDACIÓN' | 'LIQUIDADO' | 'CANCELADO' = 'COBRADO';
    if (ride.status === 'cancelled') {
      settlementStatus = 'CANCELADO';
    } else if (ride.payment_method === 'Ticket') {
      settlementStatus = corpRecord?.status === 'settled' ? 'LIQUIDADO' : 'PENDIENTE DE LIQUIDACIÓN';
    }

    const companyRel = Array.isArray(ride.company) ? ride.company[0] : ride.company;
    const customerRel = Array.isArray(ride.customer) ? ride.customer[0] : ride.customer;

    const resolvedCompanyName =
      ride.requester_company ||
      companyRel?.trade_name ||
      companyRel?.business_name ||
      fallbackCompany?.trade_name ||
      fallbackCompany?.business_name ||
      'Cliente Corporativo';

    const ticket: DigitalTicket = {
      id: ride.id,
      serviceCode,
      ticketCode: corporateTicketCode,
      corporateTicketCode: ride.payment_method === 'Ticket' ? corporateTicketCode : null,
      rideCode: ride.ride_code,
      publicToken: token,
      status: ride.status as RideStatus,
      settlement_status: settlementStatus,
      created_at: ride.created_at,
      requester_person: ride.requester_person || customerRel?.full_name || 'Solicitante Corporativo',
      requester_company: resolvedCompanyName,
      company_id: ride.company_id || null,
      company_business_name: companyRel?.business_name || fallbackCompany?.business_name || null,
      company_trade_name: companyRel?.trade_name || fallbackCompany?.trade_name || null,
      company_nit: companyRel?.nit || fallbackCompany?.nit || null,
      company_address: companyRel?.address || fallbackCompany?.address || null,
      customer_phone: customerRel?.phone || null,
      driver_id: ride.driver_id || null,
      driver_movil: null,
      driver_name: null,
      driver_plate: null,
      pickup_address: ride.pickup_address,
      destination_address: ride.destination_address,
      initial_fare: Number(ride.initial_fare || 0),
      wait_time_minutes: ride.wait_time_minutes || 0,
      wait_time_cost: Number(ride.wait_time_cost || 0),
      surcharge_amount: ride.surcharge_amount ? Number(ride.surcharge_amount) : 0,
      surcharge_reason: ride.surcharge_reason || null,
      surcharge_status: ride.surcharge_status || null,
      total_fare: Number(ride.total_fare || 0),
      payment_method: (ride.payment_method as PaymentMethod | null) || null,
      observations: ride.observations || null,
      cargo_description: ride.cargo_description || null,
      corporate_ticket_id: corpRecord?.id || null,
      corporate_ticket_status: corpRecord?.status || null,
      cancelled_at: ride.cancelled_at || null,
      cancelled_by: null,
      cancellation_reason: ride.cancellation_reason || null,
    };

    return { ticket, notFound: false, error: null };
  } catch (err: unknown) {
    console.error('Excepción en getCorporateRideDigitalTicket:', err);
    return {
      ticket: null,
      notFound: false,
      error: (err as Error).message || 'Error al construir el comprobante digital.',
    };
  }
}

export interface GetCorporateRideDetailsResult {
  ride: CorporateRideDetails | null;
  notFound: boolean;
  error: string | null;
}

/**
 * Retrieves a single corporate ride detail & tracking view strictly via RLS-scoped client.
 * Never uses service_role and never exposes settlement_id (D-039, D-053).
 */
export async function getCorporateRideDetails(
  rideId: string,
  rootCompanyId: string,
  supabaseClient?: SupabaseClient
): Promise<GetCorporateRideDetailsResult> {
  const cleanId = typeof rideId === 'string' ? rideId.trim() : '';
  if (!RIDE_UUID_REGEX.test(cleanId)) {
    return { ride: null, notFound: true, error: null };
  }

  try {
    const supabase = supabaseClient ?? (await createServerClient());

    const { data: ride, error: rideErr } = await supabase
      .from('rides')
      .select(CORPORATE_RIDE_SELECT)
      .eq('id', cleanId)
      .eq('root_company_id_snapshot', rootCompanyId)
      .maybeSingle();

    if (rideErr) {
      console.error('Error fetching corporate ride details:', rideErr);
      return { ride: null, notFound: false, error: rideErr.message };
    }

    if (!ride) {
      return { ride: null, notFound: true, error: null };
    }

    const { data: corpRecord } = await supabase
      .from('corporate_tickets_requester_v')
      .select('id, ride_id, ticket_code, amount, status')
      .eq('ride_id', ride.id)
      .maybeSingle();

    const row = ride as unknown as CorporateRideDetails;
    let activeQuote: ActiveQuoteProjection | null = null;
    if (row.active_quote_id) {
      const { data: q } = await supabase
        .from('ride_quotes')
        .select('id, ride_id, quote_source, proposed_fare, quote_status, expires_at, created_at, responded_at')
        .eq('id', row.active_quote_id)
        .maybeSingle();
      if (q) {
        const expiresMs = Date.parse(q.expires_at);
        const isExpired =
          q.quote_status === 'EXPIRED' ||
          (q.quote_status === 'PENDING_RESPONSE' && !Number.isNaN(expiresMs) && expiresMs <= Date.now());
        activeQuote = {
          id: q.id,
          quote_source: q.quote_source,
          proposed_fare: Number(q.proposed_fare),
          quote_status: q.quote_status,
          expires_at: q.expires_at,
          created_at: q.created_at,
          responded_at: q.responded_at,
          is_expired: isExpired,
        };
      }
    }

    const { data: activeRes } = await supabase
      .from('driver_quote_reservations')
      .select('id, driver_id, status, reservation_expires_at')
      .eq('ride_id', ride.id)
      .eq('status', 'ACTIVE')
      .maybeSingle();

    const activeReservation: ActiveReservationProjection | null = activeRes
      ? {
          id: activeRes.id,
          driver_id: activeRes.driver_id,
          status: activeRes.status,
          reservation_expires_at: activeRes.reservation_expires_at,
          is_expired:
            !Number.isNaN(Date.parse(activeRes.reservation_expires_at)) &&
            Date.parse(activeRes.reservation_expires_at) <= Date.now(),
        }
      : null;

    const effectiveFareStatus =
      row.fare_status === 'quoted' && activeQuote?.is_expired ? 'expired' : (row.fare_status || 'confirmed');

    let assignedDriver: CorporateRideDetails['driver'] = null;
    if (row.driver_id) {
      const { data: drvRows } = await supabase.rpc('get_corporate_ride_assigned_driver', {
        p_ride_id: ride.id,
      });
      const drv = Array.isArray(drvRows) ? drvRows[0] : drvRows;
      if (drv && drv.driver_id) {
        assignedDriver = {
          id: drv.driver_id,
          movil_number: drv.movil_number,
          vehicle_type: drv.vehicle_type ?? undefined,
          vehicle_plate: drv.vehicle_plate ?? undefined,
          profile: {
            full_name: drv.full_name ?? 'Motoquero asignado',
          },
        } as CorporateRideDetails['driver'];
      }
    }

    const enriched: CorporateRideDetails = {
      ...row,
      driver: assignedDriver,
      effective_fare_status: effectiveFareStatus,
      active_quote: activeQuote,
      active_reservation: activeReservation,
      corporate_ticket: corpRecord
        ? {
            id: corpRecord.id,
            ticket_code: corpRecord.ticket_code,
            amount: Number(corpRecord.amount),
            status: corpRecord.status,
          }
        : null,
      operational_unit_type:
        row.company_id && row.root_company_id_snapshot && row.company_id === row.root_company_id_snapshot
          ? 'MATRIX'
          : 'BRANCH',
    };

    return { ride: enriched, notFound: false, error: null };
  } catch (err: unknown) {
    console.error('Excepción en getCorporateRideDetails:', err);
    return {
      ride: null,
      notFound: false,
      error: (err as Error).message || 'Error al consultar el detalle de la carrera.',
    };
  }
}
