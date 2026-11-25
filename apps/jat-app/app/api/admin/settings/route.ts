import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { UserRole } from '@/types/database.types';

export async function GET() {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
    }

    // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'api/admin/settings') : undefined;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json({
        ticketFormat: 'detailed',
        companyPortalEnabled: false,
        preSettlementsEnabled: false,
        allowAdminBackup: false,
      });
    }

    const supabaseAdmin = createAdminClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 1. Fetch Ticket Format setting (legacy user_permissions fallback)
    const { data: ticketData } = await supabaseAdmin
      .from('user_permissions')
      .select('permission_key, created_at')
      .like('permission_key', 'TICKET_CFG:%')
      .order('created_at', { ascending: false })
      .limit(1);

    let ticketFormat = 'detailed';
    if (ticketData && ticketData.length > 0) {
      const format = ticketData[0].permission_key.replace('TICKET_CFG:', '');
      if (format === 'simple' || format === 'detailed') {
        ticketFormat = format;
      }
    }

    // 2. Fetch COMPANY_PORTAL_ENABLED setting (Default: false)
    const { data: portalData } = await supabaseAdmin
      .from('user_permissions')
      .select('permission_key, created_at')
      .like('permission_key', 'COMPANY_PORTAL_CFG:%')
      .order('created_at', { ascending: false })
      .limit(1);

    let companyPortalEnabled = false;
    if (portalData && portalData.length > 0) {
      const valStr = portalData[0].permission_key.replace('COMPANY_PORTAL_CFG:', '');
      companyPortalEnabled = valStr === 'true';
    }

    // 3. Fetch PRE_SETTLEMENTS_ENABLED setting (Default: false)
    const { data: preSettlementData } = await supabaseAdmin
      .from('user_permissions')
      .select('permission_key, created_at')
      .like('permission_key', 'PRE_SETTLEMENT_CFG:%')
      .order('created_at', { ascending: false })
      .limit(1);

    let preSettlementsEnabled = false;
    if (preSettlementData && preSettlementData.length > 0) {
      const valStr = preSettlementData[0].permission_key.replace('PRE_SETTLEMENT_CFG:', '');
      preSettlementsEnabled = valStr === 'true';
    }

    // 4. Fetch ALLOW_ADMIN_BACKUP from public.system_settings (Default: false)
    let allowAdminBackup = false;
    try {
      const { data: backupSettingData } = await supabaseAdmin
        .from('system_settings')
        .select('value')
        .eq('key', 'ALLOW_ADMIN_BACKUP')
        .maybeSingle();

      if (backupSettingData && backupSettingData.value === 'true') {
        allowAdminBackup = true;
      }
    } catch (e) {
      console.warn('Error reading ALLOW_ADMIN_BACKUP from system_settings:', e);
    }

    return NextResponse.json({
      ticketFormat,
      companyPortalEnabled,
      preSettlementsEnabled,
      allowAdminBackup,
    });
  } catch (err: unknown) {
    console.error('Error in GET /api/admin/settings:', err);
    return NextResponse.json({
      ticketFormat: 'detailed',
      companyPortalEnabled: false,
      preSettlementsEnabled: false,
      allowAdminBackup: false,
    });
  }
}

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate requester via session cookies
    const supabaseServer = await createServerClient();
    const { data: { user: requester } } = await supabaseServer.auth.getUser();

    if (!requester) {
      return NextResponse.json(
        { error: 'Usuario no autenticado. Por favor inicie sesión.' },
        { status: 401 }
      );
    }

    // 2. Fetch requester's authoritative profile role
    const { data: requesterProfile, error: profileErr } = await supabaseServer
      .from('profiles')
      .select('role')
      .eq('id', requester.id)
      .single();

    if (profileErr || !requesterProfile) {
      return NextResponse.json(
        { error: 'No se pudo verificar el perfil del usuario solicitante.' },
        { status: 403 }
      );
    }

    const activeRole = requesterProfile.role as UserRole;

    // Strict Authorization: ONLY SUPERADMIN (Soporte) can modify global system settings
    if (activeRole !== 'SUPERADMIN') {
      return NextResponse.json(
        { error: 'Permiso denegado: Únicamente el usuario Soporte (SUPERADMIN) está autorizado a modificar la configuración del sistema.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { ticketFormat, companyPortalEnabled, preSettlementsEnabled, allowAdminBackup } = body as {
      ticketFormat?: string;
      companyPortalEnabled?: boolean;
      preSettlementsEnabled?: boolean;
      allowAdminBackup?: boolean;
    };

    if (ticketFormat !== undefined && !['detailed', 'simple'].includes(ticketFormat)) {
      return NextResponse.json(
        { error: "Formato de ticket no válido. Debe ser 'detailed' o 'simple'." },
        { status: 400 }
      );
    }

    if (
      (companyPortalEnabled !== undefined && typeof companyPortalEnabled !== 'boolean') ||
      (preSettlementsEnabled !== undefined && typeof preSettlementsEnabled !== 'boolean') ||
      (allowAdminBackup !== undefined && typeof allowAdminBackup !== 'boolean')
    ) {
      return NextResponse.json(
        { error: 'Parámetros booleanos inválidos en la configuración.' },
        { status: 400 }
      );
    }

    // Invocar RPC atómica con el cliente autenticado (conservando el JWT de SUPERADMIN)
    const { data: savedSettings, error: rpcErr } = await supabaseServer.rpc(
      'save_admin_system_settings_atomic',
      {
        p_ticket_format: ticketFormat ?? null,
        p_company_portal_enabled: typeof companyPortalEnabled === 'boolean' ? companyPortalEnabled : null,
        p_pre_settlements_enabled: typeof preSettlementsEnabled === 'boolean' ? preSettlementsEnabled : null,
        p_allow_admin_backup: typeof allowAdminBackup === 'boolean' ? allowAdminBackup : null,
      }
    );

    if (rpcErr) {
      const status =
        rpcErr.code === '42501' ? 403 :
        rpcErr.code === '22023' ? 400 : 500;
      return NextResponse.json(
        { error: `Error al guardar configuración del sistema: ${rpcErr.message}` },
        { status }
      );
    }

    const effective = (savedSettings || {}) as {
      ticketFormat?: string;
      companyPortalEnabled?: boolean;
      preSettlementsEnabled?: boolean;
      allowAdminBackup?: boolean;
    };

    return NextResponse.json({
      message: 'Configuración actualizada exitosamente.',
      ticketFormat: effective.ticketFormat || 'detailed',
      companyPortalEnabled: Boolean(effective.companyPortalEnabled),
      preSettlementsEnabled: Boolean(effective.preSettlementsEnabled),
      allowAdminBackup: Boolean(effective.allowAdminBackup),
    });
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled error in /api/admin/settings POST:', error);
    return NextResponse.json(
      { error: error.message || 'Error interno del servidor.' },
      { status: 500 }
    );
  }
}
