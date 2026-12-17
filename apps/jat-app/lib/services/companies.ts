import { createClient as createBrowserClient } from '@/lib/supabase/client';
import { getCurrentUserIdClient } from '@/lib/services/auth';
import {
  Company,
  CompanyTaxMode,
  CompanyUser,
  Profile,
  CompanyDestination,
  CompanyFavoriteDriver,
  Driver,
  LegalEntityType,
  TaxVerificationStatus,
} from '@/types/database.types';

export function normalizeCompanyNit(nit?: string | null): string | null {
  if (!nit) return null;
  const normalized = nit.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized.length > 0 ? normalized : null;
}

export async function getCompanies(search?: string): Promise<Company[]> {
  const supabase = createBrowserClient();
  let query = supabase.from('companies').select('*').order('created_at', { ascending: false });

  if (search && search.trim() !== '') {
    const term = search.trim();
    query = query.or(`business_name.ilike.%${term}%,trade_name.ilike.%${term}%,nit.ilike.%${term}%,phone.ilike.%${term}%,email.ilike.%${term}%`);
  }

  const { data, error } = await query;
  if (error) {
    console.error('Error fetching companies:', error);
    throw new Error(`Error al obtener empresas: ${error.message}`);
  }

  return (data as Company[]) || [];
}

export async function createCompany(payload: {
  business_name: string;
  trade_name?: string | null;
  nit?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  tax_mode?: CompanyTaxMode;
  uses_ticket_contract?: boolean;
  parent_company_id?: string | null;
  legal_entity_type?: LegalEntityType;
  responsible_name?: string | null;
  legal_representative_name?: string | null;
  tax_verification_status?: TaxVerificationStatus;
}): Promise<Company> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('companies')
    .insert({
      business_name: payload.business_name.trim(),
      trade_name: payload.trade_name?.trim() || null,
      nit: payload.nit?.trim() || null,
      phone: payload.phone?.trim() || null,
      email: payload.email?.trim() || null,
      address: payload.address?.trim() || null,
      tax_mode: payload.tax_mode || 'SIN_FACTURA',
      uses_ticket_contract: payload.uses_ticket_contract !== undefined ? payload.uses_ticket_contract : false,
      parent_company_id: payload.parent_company_id || null,
      legal_entity_type: payload.legal_entity_type || 'UNVERIFIED',
      responsible_name: payload.responsible_name?.trim() || null,
      legal_representative_name: payload.legal_representative_name?.trim() || null,
      tax_verification_status: payload.tax_verification_status || 'UNVERIFIED',
      status: 'active',
    })
    .select()
    .single();

  if (error) {
    console.error('Error creating company:', error);
    if (
      error.code === '23505' &&
      (error.message?.includes('uq_companies_normalized_nit') || error.details?.includes('uq_companies_normalized_nit'))
    ) {
      throw new Error('Ya existe otra empresa registrada con ese mismo NIT (normalizado).');
    }
    throw new Error(`Error al crear la empresa: ${error.message}`);
  }

  return data as Company;
}

export async function updateCompany(
  id: string,
  payload: {
    business_name?: string;
    trade_name?: string | null;
    nit?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    primary_contact_customer_id?: string | null;
    status?: 'active' | 'inactive' | 'suspended';
    tax_mode?: CompanyTaxMode;
    uses_ticket_contract?: boolean;
    legal_entity_type?: LegalEntityType;
    responsible_name?: string | null;
    legal_representative_name?: string | null;
    tax_verification_status?: TaxVerificationStatus;
  }
): Promise<Company> {
  const supabase = createBrowserClient();
  const updateData: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (payload.business_name !== undefined) updateData.business_name = payload.business_name.trim();
  if (payload.trade_name !== undefined) updateData.trade_name = payload.trade_name?.trim() || null;
  if (payload.nit !== undefined) updateData.nit = payload.nit?.trim() || null;
  if (payload.phone !== undefined) updateData.phone = payload.phone?.trim() || null;
  if (payload.email !== undefined) updateData.email = payload.email?.trim() || null;
  if (payload.address !== undefined) updateData.address = payload.address?.trim() || null;
  if (payload.primary_contact_customer_id !== undefined) updateData.primary_contact_customer_id = payload.primary_contact_customer_id || null;
  if (payload.status !== undefined) updateData.status = payload.status;
  if (payload.tax_mode !== undefined) updateData.tax_mode = payload.tax_mode;
  if (payload.uses_ticket_contract !== undefined) updateData.uses_ticket_contract = payload.uses_ticket_contract;
  if (payload.legal_entity_type !== undefined) updateData.legal_entity_type = payload.legal_entity_type;
  if (payload.responsible_name !== undefined) updateData.responsible_name = payload.responsible_name?.trim() || null;
  if (payload.legal_representative_name !== undefined) updateData.legal_representative_name = payload.legal_representative_name?.trim() || null;
  if (payload.tax_verification_status !== undefined) updateData.tax_verification_status = payload.tax_verification_status;

  const { data, error } = await supabase
    .from('companies')
    .update(updateData)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    console.error('Error updating company:', error);
    if (
      error.code === '23505' &&
      (error.message?.includes('uq_companies_normalized_nit') || error.details?.includes('uq_companies_normalized_nit'))
    ) {
      throw new Error('Ya existe otra empresa registrada con ese mismo NIT (normalizado).');
    }
    throw new Error(`Error al actualizar la empresa: ${error.message}`);
  }

  return data as Company;
}

export async function setCompanyParent(
  companyId: string,
  parentCompanyId: string | null
): Promise<{ company_id: string; parent_company_id: string | null; hierarchy_role: 'MATRIX' | 'BRANCH' }> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase.rpc('set_company_parent_atomic', {
    p_company_id: companyId,
    p_parent_company_id: parentCompanyId,
  });

  if (error) {
    console.error('Error in setCompanyParent:', error);
    throw new Error(error.message || 'Error al actualizar la jerarquía empresarial.');
  }

  return data as { company_id: string; parent_company_id: string | null; hierarchy_role: 'MATRIX' | 'BRANCH' };
}

export async function setCompanyPrimaryContact(
  companyId: string,
  customerId: string | null
): Promise<Company> {
  return updateCompany(companyId, { primary_contact_customer_id: customerId });
}

export async function getCompanyUsers(companyId: string): Promise<(CompanyUser & { profile: Profile })[]> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('company_users')
    .select('*, profile:profiles!company_users_profile_id_fkey(*)')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching company users:', error);
    throw new Error(`Error al obtener usuarios corporativos: ${error.message}`);
  }

  return (data as (CompanyUser & { profile: Profile })[]) || [];
}

export async function linkCompanyUser(companyId: string, profileId: string): Promise<CompanyUser> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('company_users')
    .insert({
      company_id: companyId,
      profile_id: profileId,
    })
    .select()
    .single();

  if (error) {
    console.error('Error linking company user:', error);
    if (error.code === '23505') {
      throw new Error('El usuario ya se encuentra vinculado a esta empresa.');
    }
    throw new Error(`Error al vincular el usuario a la empresa: ${error.message}`);
  }

  return data as CompanyUser;
}

export async function unlinkCompanyUser(companyId: string, profileId: string): Promise<void> {
  const supabase = createBrowserClient();
  const { error } = await supabase
    .from('company_users')
    .delete()
    .eq('company_id', companyId)
    .eq('profile_id', profileId);

  if (error) {
    console.error('Error unlinking company user:', error);
    throw new Error(`Error al desvincular el usuario: ${error.message}`);
  }
}

/**
 * Creates a Company and its First Contact atomically via PostgreSQL RPC create_company_with_first_contact_atomic
 */
export async function createCompanyWithFirstContact(payload: {
  business_name: string;
  trade_name?: string | null;
  nit?: string | null;
  company_phone?: string | null;
  company_email?: string | null;
  company_address?: string | null;
  contact_full_name: string;
  contact_phone: string;
  contact_ci?: string | null;
  contact_email?: string | null;
  contact_area?: string | null;
  contact_position?: string | null;
  contact_address?: string | null;
  is_primary_contact?: boolean;
  is_active?: boolean;
  parent_company_id?: string | null;
  legal_entity_type?: LegalEntityType;
  responsible_name?: string | null;
  legal_representative_name?: string | null;
  tax_verification_status?: TaxVerificationStatus;
}): Promise<{ company_id: string; customer_id: string; is_primary_contact: boolean; parent_company_id?: string | null }> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase.rpc('create_company_with_first_contact_atomic', {
    p_business_name: payload.business_name.trim(),
    p_trade_name: payload.trade_name?.trim() || null,
    p_nit: payload.nit?.trim() || null,
    p_company_phone: payload.company_phone?.trim() || null,
    p_company_email: payload.company_email?.trim() || null,
    p_company_address: payload.company_address?.trim() || null,
    p_contact_full_name: payload.contact_full_name.trim(),
    p_contact_phone: payload.contact_phone.trim(),
    p_contact_ci: payload.contact_ci?.trim() || null,
    p_contact_email: payload.contact_email?.trim() || null,
    p_contact_area: payload.contact_area?.trim() || null,
    p_contact_position: payload.contact_position?.trim() || null,
    p_contact_address: payload.contact_address?.trim() || null,
    p_is_primary_contact: payload.is_primary_contact !== undefined ? payload.is_primary_contact : true,
    p_is_active: payload.is_active !== undefined ? payload.is_active : true,
    p_parent_company_id: payload.parent_company_id || null,
    p_legal_entity_type: payload.legal_entity_type || 'UNVERIFIED',
    p_responsible_name: payload.responsible_name?.trim() || null,
    p_legal_representative_name: payload.legal_representative_name?.trim() || null,
    p_tax_verification_status: payload.tax_verification_status || 'UNVERIFIED',
  });

  if (error) {
    console.error('Error in createCompanyWithFirstContact:', error);
    if (
      error.code === '23505' &&
      (error.message?.includes('uq_companies_normalized_nit') || error.details?.includes('uq_companies_normalized_nit'))
    ) {
      throw new Error('Ya existe otra empresa registrada con ese mismo NIT (normalizado).');
    }
    throw new Error(error.message || `Error RPC ${error.code || ''}`);
  }

  return data as { company_id: string; customer_id: string; is_primary_contact: boolean; parent_company_id?: string | null };
}


// ==============================================================================
// 1. TARIFARIO CORPORATIVO (company_destinations)
// ==============================================================================

export async function getCompanyDestinations(companyId: string): Promise<CompanyDestination[]> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('company_destinations')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching company destinations:', error);
    throw new Error(`Error al obtener destinos de la empresa: ${error.message}`);
  }

  return (data as CompanyDestination[]) || [];
}

export async function createCompanyDestination(
  companyId: string,
  payload: {
    label: string;
    origin_address?: string | null;
    destination_address: string;
    base_fare: number;
  }
): Promise<CompanyDestination> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('company_destinations')
    .insert({
      company_id: companyId,
      label: payload.label.trim(),
      origin_address: payload.origin_address?.trim() || null,
      destination_address: payload.destination_address.trim(),
      base_fare: payload.base_fare,
      is_active: true
    })
    .select()
    .single();

  if (error) {
    console.error('Error creating company destination:', error);
    if (error.code === '23505') {
      throw new Error('Ya existe un destino configurado con ese mismo nombre para esta empresa.');
    }
    throw new Error(`Error al crear destino: ${error.message}`);
  }

  return data as CompanyDestination;
}

export async function updateCompanyDestination(
  id: string,
  payload: {
    label: string;
    origin_address?: string | null;
    destination_address: string;
    base_fare: number;
    is_active?: boolean;
  }
): Promise<CompanyDestination> {
  const supabase = createBrowserClient();
  const updateData: any = {
    label: payload.label.trim(),
    origin_address: payload.origin_address?.trim() || null,
    destination_address: payload.destination_address.trim(),
    base_fare: payload.base_fare,
    updated_at: new Date().toISOString()
  };

  if (typeof payload.is_active === 'boolean') {
    updateData.is_active = payload.is_active;
  }

  const { data, error } = await supabase
    .from('company_destinations')
    .update(updateData)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    console.error('Error updating company destination:', error);
    if (error.code === '23505') {
      throw new Error('Ya existe un destino configurado con ese mismo nombre para esta empresa.');
    }
    throw new Error(`Error al actualizar destino: ${error.message}`);
  }

  return data as CompanyDestination;
}

export async function toggleCompanyDestinationActive(id: string, isActive: boolean): Promise<void> {
  const supabase = createBrowserClient();
  const { error } = await supabase
    .from('company_destinations')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', id);

  if (error) {
    console.error('Error toggling destination active status:', error);
    throw new Error(`Error al cambiar estado del destino: ${error.message}`);
  }
}

// ==============================================================================
// 2. MOTOQUEROS FAVORITOS (company_favorite_drivers & favorite_drivers_enabled)
// ==============================================================================

export async function updateCompanyFavoriteDriversEnabled(companyId: string, enabled: boolean): Promise<void> {
  const supabase = createBrowserClient();
  const { error } = await supabase.rpc('set_company_favorite_drivers_enabled', {
    p_company_id: companyId,
    p_enabled: enabled,
  });

  if (error) {
    console.error('Error updating favorite_drivers_enabled:', error);
    throw new Error(`Error al configurar switch de favoritos: ${error.message}`);
  }
}

export async function getCompanyFavoriteDrivers(companyId: string): Promise<CompanyFavoriteDriver[]> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('company_favorite_drivers')
    .select(`
      id,
      company_id,
      driver_id,
      is_active,
      notes,
      created_by,
      created_at,
      updated_at,
      driver:drivers (
        id,
        movil_number,
        vehicle_type,
        vehicle_plate,
        status,
        profile:profiles (
          id,
          full_name,
          phone,
          avatar_url
        )
      )
    `)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching company favorite drivers:', error);
    throw new Error(`Error al obtener motoqueros favoritos: ${error.message}`);
  }

  return (data as any[]) || [];
}

export async function addCompanyFavoriteDriver(
  companyId: string,
  driverId: string,
  notes?: string
): Promise<CompanyFavoriteDriver> {
  const supabase = createBrowserClient();
  const userId = await getCurrentUserIdClient();

  const { data, error } = await supabase
    .from('company_favorite_drivers')
    .insert({
      company_id: companyId,
      driver_id: driverId,
      notes: notes?.trim() || null,
      is_active: true,
      created_by: userId
    })
    .select(`
      id,
      company_id,
      driver_id,
      is_active,
      notes,
      created_by,
      created_at,
      updated_at,
      driver:drivers (
        id,
        movil_number,
        vehicle_type,
        vehicle_plate,
        status,
        profile:profiles (
          id,
          full_name,
          phone,
          avatar_url
        )
      )
    `)
    .single();

  if (error) {
    console.error('Error adding favorite driver:', error);
    if (error.code === '23505') {
      throw new Error('Este motoquero ya está registrado en la lista de favoritos de la empresa.');
    }
    throw new Error(`Error al agregar motoquero favorito: ${error.message}`);
  }

  return data as any;
}

export async function toggleCompanyFavoriteDriverActive(id: string, isActive: boolean): Promise<void> {
  const supabase = createBrowserClient();
  const { error } = await supabase
    .from('company_favorite_drivers')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', id);

  if (error) {
    console.error('Error toggling favorite driver active status:', error);
    throw new Error(`Error al cambiar estado del motoquero favorito: ${error.message}`);
  }
}

export async function getEligibleDriversForFavorites(): Promise<(Driver & { profile?: Profile | null })[]> {
  const supabase = createBrowserClient();
  const { data, error } = await supabase
    .from('drivers')
    .select(`
      id,
      movil_number,
      vehicle_type,
      vehicle_plate,
      status,
      rating,
      zone,
      created_at,
      updated_at,
      profile_id,
      profile:profiles (
        id,
        full_name,
        phone,
        avatar_url
      )
    `)
    .neq('status', 'baja')
    .order('movil_number', { ascending: true });

  if (error) {
    console.error('Error fetching eligible drivers:', error);
    throw new Error(`Error al obtener lista de motoqueros: ${error.message}`);
  }

  return (data as any[]) || [];
}
