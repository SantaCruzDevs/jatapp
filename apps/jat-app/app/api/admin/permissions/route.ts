import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { UserRole } from '@/types/database.types';
import {
  isValidPermissionKey,
  isPermissionApplicableToRole,
  isSystemConfigKey,
  GRANULAR_PERMISSIONS_CATALOG,
} from '@/lib/permissions/catalog';

function getAdminClient() {
  // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'api/admin/permissions') : undefined;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciales del servidor no configuradas (SUPABASE_SERVICE_ROLE_KEY).');
  }

  return createAdminClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * GET /api/admin/permissions?profile_id=UUID
 * Consulta los permisos granulares activos para un usuario.
 * Excluye rigurosamente parámetros globales del sistema (*_CFG:*).
 */
export async function GET(request: NextRequest) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user: requester }, error: authErr } = await supabaseServer.auth.getUser();

    if (authErr || !requester) {
      return NextResponse.json(
        { success: false, error: 'Usuario no autenticado. Inicie sesión.' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const profileId = searchParams.get('profile_id');

    if (!profileId) {
      return NextResponse.json(
        { success: false, error: 'Se requiere el parámetro profile_id.' },
        { status: 400 }
      );
    }

    const isSelfQuery = profileId === requester.id;

    if (!isSelfQuery) {
      const { data: requesterProfile } = await supabaseServer
        .from('profiles')
        .select('role')
        .eq('id', requester.id)
        .single();

      const requesterRole = requesterProfile?.role as UserRole | undefined;

      if (!requesterRole || !['SUPERADMIN', 'ADMIN'].includes(requesterRole)) {
        return NextResponse.json(
          { success: false, error: 'Permiso denegado: Solo SUPERADMIN y ADMIN pueden consultar permisos granulares de terceros.' },
          { status: 403 }
        );
      }
    }

    const supabaseAdmin = getAdminClient();

    const { data: rawPermissions, error: fetchErr } = await supabaseAdmin
      .from('user_permissions')
      .select('*')
      .eq('profile_id', profileId)
      .order('created_at', { ascending: false });

    if (fetchErr) {
      console.error('Error fetching user permissions:', fetchErr);
      return NextResponse.json(
        { success: false, error: `Error al consultar permisos: ${fetchErr.message}` },
        { status: 500 }
      );
    }

    // Filtrar estrictamente cualquier clave de configuración global de plataforma
    const filtered = (rawPermissions || []).filter((p) => !isSystemConfigKey(p.permission_key));

    return NextResponse.json({
      success: true,
      permissions: filtered,
    });
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled error in GET /api/admin/permissions:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error interno del servidor.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/permissions
 * Concede un permiso granular a un usuario con validación estricta de compatibilidad de rol.
 */
export async function POST(request: NextRequest) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user: requester }, error: authErr } = await supabaseServer.auth.getUser();

    if (authErr || !requester) {
      return NextResponse.json(
        { success: false, error: 'Usuario no autenticado. Inicie sesión.' },
        { status: 401 }
      );
    }

    const { data: requesterProfile } = await supabaseServer
      .from('profiles')
      .select('role')
      .eq('id', requester.id)
      .single();

    const requesterRole = requesterProfile?.role as UserRole | undefined;

    if (!requesterRole || !['SUPERADMIN', 'ADMIN'].includes(requesterRole)) {
      return NextResponse.json(
        { success: false, error: 'Permiso denegado: Solo SUPERADMIN y ADMIN pueden conceder permisos granulares.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { profile_id, permission_key } = body as { profile_id?: string; permission_key?: string };

    if (!profile_id || !permission_key) {
      return NextResponse.json(
        { success: false, error: 'Parámetros obligatorios faltantes: profile_id y permission_key son requeridos.' },
        { status: 400 }
      );
    }

    // 1. Blindaje contra inyección de configuraciones de sistema
    if (isSystemConfigKey(permission_key)) {
      return NextResponse.json(
        { success: false, error: 'Operación denegada: No se permite registrar claves de configuración global como permisos de usuario.' },
        { status: 400 }
      );
    }

    // 2. Validar que la clave pertenezca al catálogo oficial
    if (!isValidPermissionKey(permission_key)) {
      return NextResponse.json(
        { success: false, error: `La clave de permiso '${permission_key}' no existe en el catálogo oficial de permisos del sistema.` },
        { status: 400 }
      );
    }

    const supabaseAdmin = getAdminClient();

    // 3. Obtener el perfil destino para comprobar su rol
    const { data: targetProfile, error: targetErr } = await supabaseAdmin
      .from('profiles')
      .select('id, role, full_name')
      .eq('id', profile_id)
      .single();

    if (targetErr || !targetProfile) {
      return NextResponse.json(
        { success: false, error: 'El usuario destino no existe.' },
        { status: 404 }
      );
    }

    const targetRole = targetProfile.role as UserRole;

    // 4. Regla de Oro: SUPERADMIN es inmutable y no recibe permisos granulares
    if (targetRole === 'SUPERADMIN') {
      return NextResponse.json(
        { success: false, error: 'El usuario Soporte (SUPERADMIN) posee privilegios totales inmutables y no admite asignación de permisos granulares.' },
        { status: 403 }
      );
    }

    // 5. Regla de Protección: ADMIN no puede modificar a otro ADMIN
    if (targetRole === 'ADMIN' && requesterRole === 'ADMIN') {
      return NextResponse.json(
        { success: false, error: 'Permiso denegado: Un Administrador no puede modificar los permisos de otro Administrador.' },
        { status: 403 }
      );
    }

    // 6. Regla de compatibilidad de rol
    if (targetRole === 'DRIVER' || targetRole === 'CLIENT_USER') {
      return NextResponse.json(
        {
          success: false,
          error: `El rol '${targetRole}' no admite la asignación de permisos granulares por arquitectura de aislamiento de datos y seguridad.`,
        },
        { status: 400 }
      );
    }

    if (!isPermissionApplicableToRole(targetRole, permission_key)) {
      const def = GRANULAR_PERMISSIONS_CATALOG[permission_key];
      return NextResponse.json(
        {
          success: false,
          error: `El permiso '${def.label}' (${permission_key}) no es compatible con el rol '${targetRole}'. Roles permitidos: ${def.allowedRoles.join(', ')}.`,
        },
        { status: 400 }
      );
    }

    // 7. Insertar el permiso granular
    const { data: inserted, error: insertErr } = await supabaseAdmin
      .from('user_permissions')
      .insert({
        profile_id,
        permission_key,
        granted_by: requester.id,
      })
      .select()
      .single();

    if (insertErr) {
      if (insertErr.code === '23505') {
        return NextResponse.json(
          { success: false, error: 'El usuario ya posee este permiso otorgado.' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { success: false, error: `Error al conceder permiso: ${insertErr.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `Permiso '${permission_key}' concedido exitosamente a ${targetProfile.full_name}.`,
      permission: inserted,
    });
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled error in POST /api/admin/permissions:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error interno del servidor.' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/admin/permissions
 * Revoca un permiso granular a un usuario con protección absoluta de claves del sistema y de SUPERADMIN.
 */
export async function DELETE(request: NextRequest) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user: requester }, error: authErr } = await supabaseServer.auth.getUser();

    if (authErr || !requester) {
      return NextResponse.json(
        { success: false, error: 'Usuario no autenticado. Inicie sesión.' },
        { status: 401 }
      );
    }

    const { data: requesterProfile } = await supabaseServer
      .from('profiles')
      .select('role')
      .eq('id', requester.id)
      .single();

    const requesterRole = requesterProfile?.role as UserRole | undefined;

    if (!requesterRole || !['SUPERADMIN', 'ADMIN'].includes(requesterRole)) {
      return NextResponse.json(
        { success: false, error: 'Permiso denegado: Solo SUPERADMIN y ADMIN pueden revocar permisos granulares.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { profile_id, permission_key } = body as { profile_id?: string; permission_key?: string };

    if (!profile_id || !permission_key) {
      return NextResponse.json(
        { success: false, error: 'Parámetros obligatorios faltantes: profile_id y permission_key son requeridos.' },
        { status: 400 }
      );
    }

    // 1. Blindaje contra eliminación de configuraciones de sistema
    if (isSystemConfigKey(permission_key)) {
      return NextResponse.json(
        { success: false, error: 'Operación denegada: Las claves de configuración global del sistema no pueden ser revocadas desde este módulo.' },
        { status: 403 }
      );
    }

    const supabaseAdmin = getAdminClient();

    // 2. Obtener el perfil destino para comprobar su rol
    const { data: targetProfile, error: targetErr } = await supabaseAdmin
      .from('profiles')
      .select('id, role')
      .eq('id', profile_id)
      .single();

    if (targetErr || !targetProfile) {
      return NextResponse.json(
        { success: false, error: 'El usuario destino no existe.' },
        { status: 404 }
      );
    }

    const targetRole = targetProfile.role as UserRole;

    // 3. Regla de Oro: No se pueden revocar permisos de SUPERADMIN
    if (targetRole === 'SUPERADMIN') {
      return NextResponse.json(
        { success: false, error: 'Permiso denegado: No está permitido revocar permisos ni configuraciones del usuario Soporte (SUPERADMIN).' },
        { status: 403 }
      );
    }

    // 4. Regla de Protección: ADMIN no puede modificar a otro ADMIN
    if (targetRole === 'ADMIN' && requesterRole === 'ADMIN') {
      return NextResponse.json(
        { success: false, error: 'Permiso denegado: Un Administrador no puede revocar permisos de otro Administrador.' },
        { status: 403 }
      );
    }

    // 5. Eliminar el permiso granular
    const { error: deleteErr } = await supabaseAdmin
      .from('user_permissions')
      .delete()
      .eq('profile_id', profile_id)
      .eq('permission_key', permission_key);

    if (deleteErr) {
      return NextResponse.json(
        { success: false, error: `Error al revocar permiso: ${deleteErr.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `Permiso '${permission_key}' revocado exitosamente.`,
    });
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled error in DELETE /api/admin/permissions:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error interno del servidor.' },
      { status: 500 }
    );
  }
}
