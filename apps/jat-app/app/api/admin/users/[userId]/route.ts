import { NextResponse, type NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import {
  canAccessUserManagement,
  canAssignTargetRole,
  canManageTargetUser,
  UserManagementAction,
} from '@/lib/rbac/user-management';
import { UserRole } from '@/types/database.types';

function generateTemporaryPassword(): string {
  return `Jat!${crypto.randomBytes(6).toString('base64url')}`;
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    const { userId } = await context.params;
    if (!userId) {
      return NextResponse.json({ error: 'ID de usuario requerido.' }, { status: 400 });
    }

    const auth = await requireActiveApiUser('api/admin/users/[userId]');
    if (!auth.ok) return auth.response;

    const { ctx, supabaseAdmin } = auth;
    const actorRole = ctx.role;

    if (!canAccessUserManagement(actorRole)) {
      return NextResponse.json(
        { error: 'Permiso denegado: Su rol no posee privilegios para administrar usuarios.' },
        { status: 403 }
      );
    }

    const { data: targetProfile, error: targetErr } = await supabaseAdmin
      .from('profiles')
      .select('id, role, full_name, phone, avatar_url, is_active')
      .eq('id', userId)
      .single();

    if (targetErr || !targetProfile) {
      return NextResponse.json({ error: 'Usuario destino no encontrado.' }, { status: 404 });
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = body.action as (UserManagementAction | 'update_movil_number') | undefined;

    if (
      !action ||
      !['edit_profile', 'change_role', 'reset_password', 'deactivate', 'reactivate', 'update_movil_number'].includes(action)
    ) {
      return NextResponse.json({ error: 'Acción administrativa no válida.' }, { status: 400 });
    }

    const mappedAction: UserManagementAction = action === 'update_movil_number' ? 'edit_profile' : action;

    const authCheck = canManageTargetUser({
      actorRole,
      actorId: ctx.userId,
      targetRole: targetProfile.role,
      targetId: targetProfile.id,
      action: mappedAction,
    });

    if (!authCheck.allowed) {
      return NextResponse.json({ error: authCheck.reason || 'Permiso denegado.' }, { status: 403 });
    }

    if (action === 'update_movil_number') {
      if (targetProfile.role !== 'DRIVER') {
        return NextResponse.json(
          { error: 'Solo los usuarios con rol DRIVER poseen número de móvil asignable.' },
          { status: 400 }
        );
      }

      const rawMovil = Number(body.new_movil_number);
      if (!Number.isInteger(rawMovil) || rawMovil < 1) {
        return NextResponse.json(
          { error: 'El número de móvil debe ser un entero positivo mayor o igual a 1.' },
          { status: 400 }
        );
      }

      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;

      const { data: driverRow, error: drvErr } = await supabaseAdmin
        .from('drivers')
        .select('id')
        .eq('profile_id', userId)
        .maybeSingle();

      if (drvErr || !driverRow) {
        return NextResponse.json(
          { error: 'El conductor aún no tiene ficha registrada en la flota.' },
          { status: 404 }
        );
      }

      let userClient;
      if (ctx.transport === 'bearer' && ctx.accessToken) {
        const supabaseUrl = assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'api/admin/users:movil');
        const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        if (!anonKey) {
          return NextResponse.json({ error: 'Configuración Supabase incompleta.' }, { status: 500 });
        }
        userClient = createSupabaseClient(supabaseUrl, anonKey, {
          global: { headers: { Authorization: `Bearer ${ctx.accessToken}` } },
          auth: { autoRefreshToken: false, persistSession: false },
        });
      } else {
        userClient = await createServerClient();
      }

      const { data: rpcData, error: rpcErr } = await userClient.rpc('update_driver_movil_number_atomic', {
        p_driver_id: driverRow.id,
        p_new_movil_number: rawMovil,
        p_reason: reason,
      });

      if (rpcErr) {
        const status = rpcErr.code === '42501' ? 403 : 400;
        return NextResponse.json({ error: rpcErr.message }, { status });
      }

      const result = (rpcData || {}) as {
        changed?: boolean;
        driver?: unknown;
        previous_movil_number?: number;
        new_movil_number?: number;
        audit_seq?: number | null;
      };

      return NextResponse.json({
        ...result,
        message: result.changed
          ? `Número de móvil actualizado de #${result.previous_movil_number} a #${result.new_movil_number}.`
          : `El conductor ya tiene asignado el Móvil #${rawMovil}.`,
      });
    }

    if (action === 'edit_profile') {
      const hasName = typeof body.full_name === 'string' && body.full_name.trim().length > 0;
      const hasPhone = body.phone !== undefined;
      const hasAvatar = body.avatar_url !== undefined;

      const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
        p_actor_id: ctx.userId,
        p_target_id: userId,
        p_action: 'PROFILE_UPDATED',
        p_set_full_name: hasName,
        p_full_name: hasName ? (body.full_name as string).trim() : null,
        p_set_phone: hasPhone,
        p_phone: typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null,
        p_set_avatar_url: hasAvatar,
        p_avatar_url: hasAvatar ? (body.avatar_url as string | null) : null,
      });

      if (rpcErr) {
        return NextResponse.json({ error: rpcErr.message }, { status: 400 });
      }

      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      return NextResponse.json({
        user: row?.profile_row,
        audit_seq: row?.audit_seq,
        message: 'Perfil actualizado exitosamente.',
      });
    }

    if (action === 'change_role') {
      const newRole = body.role as string | undefined;
      const roleCheck = canAssignTargetRole(actorRole, newRole);
      if (!roleCheck.allowed) {
        return NextResponse.json({ error: roleCheck.reason }, { status: 403 });
      }

      const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
        p_actor_id: ctx.userId,
        p_target_id: userId,
        p_action: 'ROLE_CHANGED',
        p_new_role: newRole,
      });

      if (rpcErr) {
        return NextResponse.json({ error: rpcErr.message }, { status: 400 });
      }

      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      return NextResponse.json({
        user: row?.profile_row,
        audit_seq: row?.audit_seq,
        message: 'Rol actualizado exitosamente.',
      });
    }

    if (action === 'reset_password') {
      const provided = typeof body.temporary_password === 'string' ? body.temporary_password.trim() : '';
      if (provided && provided.length < 8) {
        return NextResponse.json(
          { error: 'La contraseña temporal debe tener al menos 8 caracteres.' },
          { status: 400 }
        );
      }
      const tempPassword = provided || generateTemporaryPassword();

      const { error: authUpdErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        password: tempPassword,
      });

      if (authUpdErr) {
        return NextResponse.json(
          { error: `Error al restablecer contraseña en Auth: ${authUpdErr.message}` },
          { status: 500 }
        );
      }

      // Invalidación transaccional de sesiones previas (token_valid_after = clock_timestamp()) + auditoría atómica
      const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
        p_actor_id: ctx.userId,
        p_target_id: userId,
        p_action: 'PASSWORD_RESET',
        p_metadata: { must_change_password: true, generated: !provided },
      });

      if (rpcErr) {
        return NextResponse.json(
          { error: `Error al registrar reset y revocar tokens previos: ${rpcErr.message}` },
          { status: 500 }
        );
      }

      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      return NextResponse.json({
        message: 'Contraseña restablecida e invalidación de sesiones previas aplicada.',
        temporary_password: tempPassword,
        must_change_password: true,
        audit_seq: row?.audit_seq,
      });
    }

    if (action === 'deactivate') {
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;

      // 1. Bloquear en Supabase GoTrue Auth (impide nuevos logins y refresh_token renewals)
      const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        ban_duration: '876000h',
      });

      if (banErr) {
        return NextResponse.json(
          { error: `No se pudo bloquear la cuenta en Supabase Auth: ${banErr.message}` },
          { status: 500 }
        );
      }

      // 2. Marcar inactivo, fijar token_valid_after (invalida JWTs emitidos antes de ahora) y auditar atómicamente
      const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
        p_actor_id: ctx.userId,
        p_target_id: userId,
        p_action: 'DEACTIVATED',
        p_reason: reason,
      });

      if (rpcErr) {
        // Revertir ban en Auth si falló la transacción en DB
        await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: 'none' });
        return NextResponse.json({ error: rpcErr.message }, { status: 500 });
      }

      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      return NextResponse.json({
        user: row?.profile_row,
        audit_seq: row?.audit_seq,
        message: 'Cuenta desactivada de forma reversible. Sesiones invalidadas e historial preservado.',
      });
    }

    // action === 'reactivate'
    const { error: unbanErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      ban_duration: 'none',
    });

    if (unbanErr) {
      return NextResponse.json(
        { error: `No se pudo reactivar la cuenta en Auth: ${unbanErr.message}` },
        { status: 500 }
      );
    }

    // Nota: token_valid_after NO se borra al reactivar, por lo que sesiones antiguas siguen inválidas;
    // el usuario podrá iniciar una nueva sesión con JWT reciente.
    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
      p_actor_id: ctx.userId,
      p_target_id: userId,
      p_action: 'REACTIVATED',
    });

    if (rpcErr) {
      await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: '876000h' });
      return NextResponse.json({ error: rpcErr.message }, { status: 500 });
    }

    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    return NextResponse.json({
      user: row?.profile_row,
      audit_seq: row?.audit_seq,
      message: 'Cuenta reactivada exitosamente.',
    });
  } catch (err: unknown) {
    const error = err as Error;
    return NextResponse.json(
      { error: error.message || 'Error interno del servidor.' },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  return NextResponse.json(
    {
      error:
        'Operación no permitida: La eliminación definitiva de usuarios internos está deshabilitada. Utilice la desactivación reversible.',
    },
    { status: 405 }
  );
}
