import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { validatePasswordComplexity } from '@/lib/utils/password-generator';

/**
 * POST /api/auth/force-password-change
 * Endpoint seguro para que un usuario complete su cambio obligatorio de contraseña.
 * Desmarca must_change_password = false únicamente en el servidor tras la confirmación de GoTrue.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Autenticar solicitante y verificar cuenta activa + token_valid_after
    const activeCheck = await requireActiveApiUser('api/auth/force-password-change');
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    const supabaseServer = await createServerClient();
    const {
      data: { user },
    } = await supabaseServer.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Sesión no válida o expirada. Por favor inicie sesión nuevamente.' }, { status: 401 });
    }

    // 2. Consultar perfil para verificar si realmente tiene pendiente el cambio
    const { data: profile, error: profileErr } = await activeCheck.supabaseAdmin
      .from('profiles')
      .select('id, full_name, role, must_change_password')
      .eq('id', activeCheck.ctx.userId)
      .single();

    if (profileErr || !profile) {
      return NextResponse.json({ error: 'No se pudo verificar el perfil del usuario autenticado.' }, { status: 403 });
    }

    if (!profile.must_change_password) {
      return NextResponse.json(
        { error: 'Su cuenta ya ha completado el cambio de contraseña inicial obligatorio.' },
        { status: 400 }
      );
    }

    // 3. Parsear y validar payload
    const body = await request.json().catch(() => ({}));
    const { currentPassword, newPassword } = body as {
      currentPassword?: string;
      newPassword?: string;
    };

    if (!currentPassword || !newPassword) {
      return NextResponse.json(
        { error: 'Debe ingresar su contraseña temporal actual y la nueva contraseña deseada.' },
        { status: 400 }
      );
    }

    if (currentPassword === newPassword) {
      return NextResponse.json(
        { error: 'La nueva contraseña no puede ser idéntica a la contraseña temporal actual.' },
        { status: 400 }
      );
    }

    // 4. Validar reglas de complejidad criptográfica
    let cleanNit = (user.user_metadata?.nit as string) || '';
    if (!cleanNit && user.email) {
      const nitMatch = user.email.match(/^(?:nit-)?(\d+)@corp/);
      if (nitMatch) {
        cleanNit = nitMatch[1];
      }
    }

    const validation = validatePasswordComplexity(newPassword, [
      profile.full_name,
      cleanNit,
    ]);

    if (!validation.valid) {
      return NextResponse.json(
        {
          error: 'La nueva contraseña no cumple con las políticas de seguridad requeridas.',
          details: validation.errors,
        },
        { status: 400 }
      );
    }

    // 5. Instanciar cliente administrativo con Service Role (Server-Side)
    // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'api/auth/force-password-change') : undefined;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { error: 'Error interno de configuración: Clave Service Role no disponible en el servidor.' },
        { status: 500 }
      );
    }

    const supabaseAdmin = createAdminClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // 6. Determinar identificador de autenticación (email) y verificar contraseña actual contra GoTrue
    let userEmail = user.email;
    if (!userEmail) {
      const { data: authUserData } = await supabaseAdmin.auth.admin.getUserById(user.id);
      userEmail = authUserData?.user?.email;
    }

    if (!userEmail) {
      return NextResponse.json({ error: 'El usuario no posee un identificador de correo válido.' }, { status: 400 });
    }

    // Instanciar cliente de autenticación aislado para verificar la contraseña actual
    // persistSession: false garantiza que no se muten cookies de sesión ni tokens del usuario activo
    const isolatedAuthClient = createAdminClient(supabaseUrl, anonKey || serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });

    const { data: verifyData, error: verifyErr } = await isolatedAuthClient.auth.signInWithPassword({
      email: userEmail,
      password: currentPassword,
    });

    if (verifyErr || !verifyData.user || verifyData.user.id !== user.id) {
      return NextResponse.json(
        { error: 'La contraseña actual ingresada es incorrecta.' },
        { status: 401 }
      );
    }

    // 7. Actualizar la contraseña en Supabase GoTrue Auth
    const { error: updateAuthErr } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
      password: newPassword,
    });

    if (updateAuthErr) {
      console.error('[ForcePasswordChange] Error en auth.admin.updateUserById:', updateAuthErr);
      return NextResponse.json(
        { error: `Error al actualizar la contraseña en el sistema de autenticación: ${updateAuthErr.message}` },
        { status: 500 }
      );
    }

    // 8. Desmarcar must_change_password y sellar timestamp en public.profiles
    const { error: updateProfErr } = await supabaseAdmin
      .from('profiles')
      .update({
        must_change_password: false,
        password_changed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);

    if (updateProfErr) {
      console.error('[ForcePasswordChange] Error al desmarcar must_change_password:', updateProfErr);
      return NextResponse.json(
        {
          error: `La contraseña fue actualizada pero ocurrió un error al registrar el estado del perfil: ${updateProfErr.message}`,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Contraseña actualizada exitosamente. Ya puede acceder con normalidad a su portal.',
    });
  } catch (err: unknown) {
    console.error('[ForcePasswordChange] Excepción inesperada:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
