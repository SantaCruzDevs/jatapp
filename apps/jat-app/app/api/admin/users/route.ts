import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import {
  canAccessUserManagement,
  canAssignTargetRole,
  getVisibleRolesForActor,
} from '@/lib/rbac/user-management';
import { UserRole } from '@/types/database.types';

export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveApiUser('api/admin/users');
    if (!auth.ok) return auth.response;

    const { ctx, supabaseAdmin } = auth;
    const activeRole = ctx.role;

    // RBAC: Only SUPERADMIN, ADMIN, and SUPERVISOR can manage/create users or driver profiles
    if (!canAccessUserManagement(activeRole)) {
      return NextResponse.json(
        { error: 'Permiso denegado: Su rol no posee privilegios para administrar usuarios.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    // =========================================================================
    // MODE B: Complete Driver Profile for Existing DRIVER User (action === 'complete_driver_profile')
    // =========================================================================
    if (body.action === 'complete_driver_profile') {
      const { profile_id, movil_mode, movil_number, vehicle_type, vehicle_plate, zone } = body as {
        profile_id: string;
        movil_mode?: 'auto' | 'manual';
        movil_number?: number | null;
        vehicle_type: string;
        vehicle_plate: string;
        zone: string;
      };

      const isManualMovil = movil_mode === 'manual' || (movil_mode !== 'auto' && movil_number !== undefined && movil_number !== null && String(movil_number).trim() !== '');
      const parsedMovil = isManualMovil ? Number(movil_number) : null;

      if (!profile_id || !vehicle_type || !vehicle_plate || !zone) {
        return NextResponse.json(
          { error: 'Todos los campos de motoquero (Vehículo, Placa, Zona) son obligatorios.' },
          { status: 400 }
        );
      }

      if (isManualMovil && (!Number.isInteger(parsedMovil) || (parsedMovil as number) < 1)) {
        return NextResponse.json(
          { error: 'El número de móvil manual debe ser un entero positivo mayor o igual a 1.' },
          { status: 400 }
        );
      }

      // Check if profile exists and has role DRIVER
      const { data: targetProfile, error: targetProfErr } = await supabaseAdmin
        .from('profiles')
        .select('id, role, full_name')
        .eq('id', profile_id)
        .single();

      if (targetProfErr || !targetProfile) {
        return NextResponse.json(
          { error: 'El perfil de usuario especificado no existe.' },
          { status: 404 }
        );
      }

      if (targetProfile.role !== 'DRIVER') {
        return NextResponse.json(
          { error: 'El usuario debe tener rol DRIVER (Motoquero) para registrar una ficha de conductor.' },
          { status: 400 }
        );
      }

      // Check if driver profile already exists
      const { data: existingDriverRecord } = await supabaseAdmin
        .from('drivers')
        .select('id')
        .eq('profile_id', profile_id)
        .maybeSingle();

      if (existingDriverRecord) {
        return NextResponse.json(
          { error: 'Este usuario ya cuenta con una ficha de motoquero registrada.' },
          { status: 400 }
        );
      }

      // Server-Side movil_number Uniqueness Check against ACTIVE drivers (status != 'baja')
      if (isManualMovil && parsedMovil !== null) {
        const { data: existingMovil } = await supabaseAdmin
          .from('drivers')
          .select('id, movil_number')
          .eq('movil_number', parsedMovil)
          .neq('status', 'baja')
          .maybeSingle();

        if (existingMovil) {
          return NextResponse.json(
            { error: `El número de móvil #${parsedMovil} ya está registrado en la flota por otro conductor activo.` },
            { status: 400 }
          );
        }
      }

      // Insert new public.drivers row (NULL movil_number triggers automatic assignment; manual preserves value)
      const driverPayloadToInsert: Record<string, unknown> = {
        profile_id,
        vehicle_type: vehicle_type.trim(),
        vehicle_plate: vehicle_plate.trim().toUpperCase(),
        zone: zone.trim(),
        rating: 5.00,
        status: 'available',
      };
      if (isManualMovil && parsedMovil !== null) {
        driverPayloadToInsert.movil_number = parsedMovil;
      }

      const { data: newDriverRecord, error: insertDriverErr } = await supabaseAdmin
        .from('drivers')
        .insert([driverPayloadToInsert])
        .select()
        .single();

      if (insertDriverErr) {
        console.error('Error completing driver profile:', insertDriverErr);
        return NextResponse.json(
          { error: `Error al crear ficha de motoquero: ${insertDriverErr.message}` },
          { status: 400 }
        );
      }

      return NextResponse.json({
        message: `Ficha de motoquero Móvil #${newDriverRecord?.movil_number || movil_number} registrada exitosamente.`,
        driver: newDriverRecord,
      });
    }

    // =========================================================================
    // MODE A: Full User Creation (auth.users -> public.profiles [-> public.drivers])
    // =========================================================================
    const { 
      full_name, 
      email, 
      phone, 
      password, 
      role: targetRole,
      movil_mode,
      movil_number,
      vehicle_type,
      vehicle_plate,
      zone
    } = body as {
      full_name: string;
      email: string;
      phone?: string;
      password: string;
      role: UserRole;
      movil_mode?: 'auto' | 'manual';
      movil_number?: number | null;
      vehicle_type?: string;
      vehicle_plate?: string;
      zone?: string;
    };

    if (!full_name || !email || !password || !targetRole) {
      return NextResponse.json(
        { error: 'Todos los campos requeridos (Nombre, Email, Contraseña, Rol) deben ser proporcionados.' },
        { status: 400 }
      );
    }

    if (password.length < 6) {
      return NextResponse.json(
        { error: 'La contraseña inicial debe tener al menos 6 caracteres.' },
        { status: 400 }
      );
    }

    // RBAC Hierarchy Checks (server-side authoritative)
    const allowedRoles: UserRole[] = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'];
    if (!allowedRoles.includes(targetRole)) {
      return NextResponse.json(
        { error: `El rol '${targetRole}' no es válido en el sistema.` },
        { status: 400 }
      );
    }

    const roleCheck = canAssignTargetRole(activeRole, targetRole);
    if (!roleCheck.allowed) {
      return NextResponse.json(
        { error: roleCheck.reason || 'Permiso denegado para crear este rol.' },
        { status: 403 }
      );
    }

    // Server-Side Driver Fields Pre-Validation (if targetRole === 'DRIVER')
    const isManualCreateMovil =
      targetRole === 'DRIVER' &&
      (movil_mode === 'manual' ||
        (movil_mode !== 'auto' &&
          movil_number !== undefined &&
          movil_number !== null &&
          String(movil_number).trim() !== ''));
    const parsedCreateMovil = isManualCreateMovil ? Number(movil_number) : null;

    if (targetRole === 'DRIVER') {
      if (!vehicle_type || !vehicle_plate || !zone) {
        return NextResponse.json(
          { error: 'Para registrar un Motoquero, los campos (Tipo de Vehículo, Placa, Zona) son obligatorios.' },
          { status: 400 }
        );
      }

      if (isManualCreateMovil && (!Number.isInteger(parsedCreateMovil) || (parsedCreateMovil as number) < 1)) {
        return NextResponse.json(
          { error: 'El número de móvil manual debe ser un entero positivo mayor o igual a 1.' },
          { status: 400 }
        );
      }

      // Check if movil_number already exists among ACTIVE drivers (status != 'baja') if manual
      if (isManualCreateMovil && parsedCreateMovil !== null) {
        const { data: existingMovil } = await supabaseAdmin
          .from('drivers')
          .select('id, movil_number')
          .eq('movil_number', parsedCreateMovil)
          .neq('status', 'baja')
          .maybeSingle();

        if (existingMovil) {
          return NextResponse.json(
            { error: `El número de móvil #${parsedCreateMovil} ya está asignado a otro conductor activo.` },
            { status: 400 }
          );
        }
      }
    }

    // 1. Create Auth User in auth.users via Supabase Auth Admin API
    const { data: newAuthData, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name,
        role: targetRole,
      },
    });

    if (createErr || !newAuthData.user) {
      console.error('Error in auth.admin.createUser:', createErr);
      return NextResponse.json(
        { error: `Error al crear usuario en Supabase Auth: ${createErr?.message || 'Error desconocido'}` },
        { status: 400 }
      );
    }

    const newUserId = newAuthData.user.id;

    // 2. Update public.profiles row created by trigger handle_new_user()
    const { data: profileData, error: updateProfileErr } = await supabaseAdmin
      .from('profiles')
      .upsert({
        id: newUserId,
        full_name,
        phone: phone || null,
        role: targetRole,
        is_active: true,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (updateProfileErr) {
      console.error('Error updating public.profiles after createUser:', updateProfileErr);
      // Rollback auth user creation
      await supabaseAdmin.auth.admin.deleteUser(newUserId);
      return NextResponse.json(
        { error: `Falló la inicialización del perfil de usuario: ${updateProfileErr.message}. La cuenta fue revertida.` },
        { status: 500 }
      );
    }

    // 3. If targetRole === 'DRIVER', insert public.drivers record with rollback protection
    let createdDriverData = null;
    if (targetRole === 'DRIVER') {
      const driverPayloadToInsert: Record<string, unknown> = {
        profile_id: newUserId,
        vehicle_type: vehicle_type!.trim(),
        vehicle_plate: vehicle_plate!.trim().toUpperCase(),
        zone: zone!.trim(),
        rating: 5.00,
        status: 'available',
      };
      if (isManualCreateMovil && parsedCreateMovil !== null) {
        driverPayloadToInsert.movil_number = parsedCreateMovil;
      }

      const { data: driverData, error: createDriverErr } = await supabaseAdmin
        .from('drivers')
        .insert([driverPayloadToInsert])
        .select()
        .single();

      if (createDriverErr) {
        console.error('Error creating driver record after profile creation:', createDriverErr);
        // ROLLBACK: Atomic cleanup of newly created auth.user & profile
        await supabaseAdmin.auth.admin.deleteUser(newUserId);
        return NextResponse.json(
          { error: `Error al crear la ficha de motoquero: ${createDriverErr.message}. La creación del usuario fue revertida para evitar registros huérfanos.` },
          { status: 400 }
        );
      }

      createdDriverData = driverData;
    }

    // Registrar auditoría de creación (sin contraseñas ni tokens); revertir creación si falla la auditoría
    const { error: auditErr } = await supabaseAdmin.from('user_lifecycle_audit_log').insert({
      target_profile_id: newUserId,
      actor_profile_id: ctx.userId,
      action: 'CREATED',
      new_values: { role: targetRole, full_name: full_name.trim(), is_active: true },
      metadata: {
        has_driver_record: targetRole === 'DRIVER',
        movil_number: createdDriverData?.movil_number ?? null,
      },
    });

    if (auditErr) {
      await supabaseAdmin.from('profiles').delete().eq('id', newUserId);
      await supabaseAdmin.auth.admin.deleteUser(newUserId);
      return NextResponse.json(
        { error: `Error al registrar auditoría de creación: ${auditErr.message}. Operación revertida.` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      message: targetRole === 'DRIVER'
        ? `Motoquero Móvil #${createdDriverData?.movil_number || movil_number} y usuario registrado exitosamente.`
        : 'Usuario registrado exitosamente.',
      user: profileData,
      driver: createdDriverData,
    });
  } catch (err: unknown) {
    const error = err as Error;
    console.error('Unhandled error in /api/admin/users POST:', error);
    return NextResponse.json(
      { error: error.message || 'Error interno del servidor al procesar la solicitud.' },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireActiveApiUser('api/admin/users');
    if (!auth.ok) return auth.response;

    const { ctx, supabaseAdmin } = auth;
    const activeRole = ctx.role;

    if (!canAccessUserManagement(activeRole)) {
      return NextResponse.json(
        { error: 'Permiso denegado: Su rol no posee privilegios para consultar usuarios.' },
        { status: 403 }
      );
    }

    const visibleRoles = getVisibleRolesForActor(activeRole);

    const { searchParams } = new URL(request.url);
    const requestedRole = searchParams.get('role');
    const search = (searchParams.get('search') || '').trim();
    const page = Math.max(1, Number(searchParams.get('page') || 1));
    const perPage = Math.min(200, Math.max(1, Number(searchParams.get('perPage') || 100)));
    const from = (page - 1) * perPage;
    const to = from + perPage - 1;

    // Nunca confiar en filtros del frontend fuera del alcance del actor
    const effectiveRoles =
      requestedRole && requestedRole !== 'ALL'
        ? visibleRoles.filter((r) => r === requestedRole)
        : visibleRoles;

    if (effectiveRoles.length === 0) {
      return NextResponse.json({ users: [], emails: {}, total: 0, page, perPage });
    }

    let query = supabaseAdmin
      .from('profiles')
      .select('*, driver:drivers!drivers_profile_id_fkey(*)', { count: 'exact' })
      .in('role', effectiveRoles)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (search) {
      query = query.or(`full_name.ilike.%${search}%,phone.ilike.%${search}%`);
    }

    const { data: profilesData, error: profErr, count } = await query;
    if (profErr) {
      return NextResponse.json({ error: profErr.message }, { status: 500 });
    }

    const allowedIds = new Set((profilesData || []).map((p: { id: string }) => p.id));

    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });

    if (authErr) {
      return NextResponse.json({ error: authErr.message }, { status: 500 });
    }

    const emails: Record<string, string> = {};
    for (const u of authData.users) {
      if (u.id && u.email && allowedIds.has(u.id)) {
        emails[u.id] = u.email;
      }
    }

    const { data: companyUserData } = await supabaseAdmin
      .from('company_users')
      .select('profile_id, company:companies!company_users_company_id_fkey(id, business_name, trade_name, nit)')
      .in('profile_id', Array.from(allowedIds));

    const companyMap: Record<string, unknown> = {};
    if (companyUserData) {
      for (const cu of companyUserData as Array<{ profile_id?: string; company?: unknown }>) {
        if (cu.profile_id && cu.company) {
          companyMap[cu.profile_id] = cu.company;
        }
      }
    }

    const users = (profilesData || []).map((p: Record<string, unknown> & { id: string; driver?: unknown }) => ({
      ...p,
      email: emails[p.id] || null,
      driver: Array.isArray(p.driver) ? p.driver[0] || null : p.driver || null,
      company: companyMap[p.id] || null,
    }));

    return NextResponse.json({
      users,
      emails,
      total: count ?? users.length,
      page,
      perPage,
    });
  } catch (err: unknown) {
    const error = err as Error;
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

