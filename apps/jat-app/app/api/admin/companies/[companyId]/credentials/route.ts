import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { UserRole } from '@/types/database.types';
import { generateSecureTemporaryPassword } from '@/lib/utils/password-generator';
import {
  buildInternalFallbackEmail,
  isInternalOrSyntheticEmail,
  normalizeCompanyNit,
  syncCompanyLoginAliases,
} from '@/lib/services/corporate-identity';

interface RouteContext {
  params: Promise<{
    companyId: string;
  }>;
}

interface CorporateProfileCandidate {
  id: string;
  full_name: string;
  role: string;
  must_change_password?: boolean;
  password_changed_at?: string | null;
  created_at: string;
  auth_email?: string | null;
  identity_mode?: 'REAL_EMAIL' | 'INTERNAL_FALLBACK' | 'LEGACY_SYNTHETIC';
}

type CorporateResolutionResult =
  | { status: 'none'; profile: null }
  | { status: 'found'; profile: CorporateProfileCandidate }
  | { status: 'conflict'; error: string; count: number };

/**
 * Resolución determinista de la identidad corporativa vinculada a una empresa (`D-033`, `D-035`, `D-038`).
 * Nunca selecciona arbitrariamente por antigüedad ante >1 candidato CLIENT_USER.
 */
async function resolveDeterministicCorporateProfile(
  supabaseAdmin: any,
  companyId: string,
  normalizedNit: string | null,
  realContactEmail: string | null
): Promise<CorporateResolutionResult> {
  const cleanDigits = normalizedNit ? normalizedNit.replace(/\D/g, '') : null;
  const expectedLegacyEmail = cleanDigits ? `${cleanDigits}@corp.motojat.com`.toLowerCase() : null;
  const expectedInternalEmail = buildInternalFallbackEmail(companyId).toLowerCase();
  const expectedRealEmail =
    realContactEmail && !isInternalOrSyntheticEmail(realContactEmail)
      ? realContactEmail.trim().toLowerCase()
      : null;

  // Consultar vínculos en company_users
  const { data: links, error: linksErr } = await (supabaseAdmin as any)
    .from('company_users')
    .select('profile_id, created_at, profiles(id, full_name, role, must_change_password, password_changed_at, created_at)')
    .eq('company_id', companyId)
    .order('created_at', { ascending: true });

  if (linksErr) {
    console.error('[CredentialsAPI] Error al consultar company_users:', linksErr);
    throw new Error(`Error al consultar usuarios vinculados a la empresa: ${linksErr.message}`);
  }

  const clientCandidates: CorporateProfileCandidate[] = [];
  for (const link of (links as any[]) || []) {
    const p = link.profiles as any;
    if (p && p.role === 'CLIENT_USER') {
      clientCandidates.push({
        id: p.id,
        full_name: p.full_name,
        role: p.role,
        must_change_password: p.must_change_password,
        password_changed_at: p.password_changed_at,
        created_at: p.created_at || link.created_at,
      });
    }
  }

  if (clientCandidates.length === 0) {
    return { status: 'none', profile: null };
  }

  // `D-035`: Prohibido elegir arbitrariamente si hay >1 cuenta CLIENT_USER sin resolución unívoca
  if (clientCandidates.length > 1) {
    return {
      status: 'conflict',
      count: clientCandidates.length,
      error: `Se detectaron ${clientCandidates.length} cuentas corporativas vinculadas a esta empresa. Concilie manualmente los registros antes de gestionar credenciales.`,
    };
  }

  const cand = clientCandidates[0];
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.getUserById(cand.id);
  if (authErr || !authData?.user?.email) {
    return {
      status: 'conflict',
      count: 1,
      error: 'No se pudo verificar la identidad Auth de la única cuenta corporativa vinculada.',
    };
  }

  const authEmail = authData.user.email.toLowerCase();
  if (expectedRealEmail && authEmail === expectedRealEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'REAL_EMAIL' },
    };
  }
  if (authEmail === expectedInternalEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'INTERNAL_FALLBACK' },
    };
  }
  if (expectedLegacyEmail && authEmail === expectedLegacyEmail) {
    return {
      status: 'found',
      profile: { ...cand, auth_email: authEmail, identity_mode: 'LEGACY_SYNTHETIC' },
    };
  }

  return {
    status: 'conflict',
    count: 1,
    error: `La cuenta vinculada no coincide con ninguno de los identificadores corporativos válidos de la empresa. Concilie manualmente en administración de usuarios.`,
  };
}

/**
 * GET /api/admin/companies/[companyId]/credentials
 * Consulta de solo lectura del estado de credenciales corporativas.
 * RBAC: SUPERADMIN, ADMIN, SUPERVISOR.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { companyId } = await context.params;

    if (!companyId) {
      return NextResponse.json({ error: 'ID de empresa inválido o no especificado.' }, { status: 400 });
    }

    // 1. Autenticar solicitante y verificar cuenta activa + token_valid_after
    const activeCheck = await requireActiveApiUser('api/admin/companies/credentials');
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    const activeRole = activeCheck.ctx.role as UserRole;
    if (!['SUPERADMIN', 'ADMIN', 'SUPERVISOR'].includes(activeRole)) {
      return NextResponse.json(
        { error: 'Permiso denegado: Su rol no posee privilegios para consultar credenciales.' },
        { status: 403 }
      );
    }

    const supabaseServer = await createServerClient();

    // 3. Consultar datos de la empresa
    const { data: company, error: compErr } = await supabaseServer
      .from('companies')
      .select('id, business_name, trade_name, nit, email, phone, status')
      .eq('id', companyId)
      .single();

    if (compErr || !company) {
      return NextResponse.json({ error: 'Empresa no encontrada.' }, { status: 404 });
    }

    const rawNit = company.nit ? company.nit.trim() : null;
    const normalizedNit = normalizeCompanyNit(rawNit);
    const cleanNit = rawNit ? rawNit.replace(/\D/g, '') : null;
    const hasValidNit = Boolean(normalizedNit);

    const rawContactEmail = company.email ? company.email.trim() : null;
    const realContactEmail =
      rawContactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawContactEmail) && !isInternalOrSyntheticEmail(rawContactEmail)
        ? rawContactEmail.toLowerCase()
        : null;

    const supabaseAdmin = activeCheck.supabaseAdmin;

    // 5. Resolución determinista de la cuenta corporativa vinculada
    const resolution = await resolveDeterministicCorporateProfile(
      supabaseAdmin,
      companyId,
      normalizedNit,
      realContactEmail
    );

    if (resolution.status === 'conflict') {
      return NextResponse.json(
        {
          error: resolution.error,
          code: resolution.count === 1 ? 'SINGLE_ACCOUNT_MISMATCH_CONFLICT' : 'MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT',
          count: resolution.count,
        },
        { status: 409 }
      );
    }

    const corporateProfile = resolution.status === 'found' ? resolution.profile : null;

    // `D-034`: jamás exponer emails internos/sintéticos (@internal.motojat.com / @corp.motojat.com) al navegador
    return NextResponse.json({
      success: true,
      company: {
        id: company.id,
        business_name: company.business_name,
        trade_name: company.trade_name,
        status: company.status,
        contact_email: realContactEmail,
        phone: company.phone || null,
        has_nit: hasValidNit,
        raw_nit: rawNit,
        clean_nit: cleanNit,
      },
      account: corporateProfile
        ? {
            exists: true,
            profile_id: corporateProfile.id,
            full_name: corporateProfile.full_name,
            auth_username: cleanNit || realContactEmail || null,
            identity_mode: corporateProfile.identity_mode,
            has_real_email: corporateProfile.identity_mode === 'REAL_EMAIL',
            is_legacy_synthetic: corporateProfile.identity_mode === 'LEGACY_SYNTHETIC',
            must_change_password: Boolean(corporateProfile.must_change_password),
            password_changed_at: corporateProfile.password_changed_at || null,
            created_at: corporateProfile.created_at,
          }
        : {
            exists: false,
          },
      permissions: {
        can_manage: ['SUPERADMIN', 'ADMIN'].includes(activeRole),
        user_role: activeRole,
      },
    });
  } catch (err: unknown) {
    console.error('[CredentialsAPI:GET] Excepción inesperada:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/companies/[companyId]/credentials
 * Creación inicial o restablecimiento administrativo de credenciales corporativas.
 * RBAC: SUPERADMIN y ADMIN exclusivamente. (SUPERVISOR, OPERATOR, DRIVER denegados).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { companyId } = await context.params;

    if (!companyId) {
      return NextResponse.json({ error: 'ID de empresa inválido o no especificado.' }, { status: 400 });
    }

    // 1. Autenticar solicitante y verificar cuenta activa + token_valid_after
    const activeCheck = await requireActiveApiUser('api/admin/companies/credentials');
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    const activeRole = activeCheck.ctx.role as UserRole;
    if (!['SUPERADMIN', 'ADMIN'].includes(activeRole)) {
      return NextResponse.json(
        {
          error:
            'Permiso denegado: Solo el personal de Soporte (SUPERADMIN) o Administradores (ADMIN) pueden emitir o restablecer credenciales corporativas.',
        },
        { status: 403 }
      );
    }

    const supabaseServer = await createServerClient();

    // 3. Parsear acción solicitada
    const body = await request.json().catch(() => ({}));
    const action = body.action as 'create_account' | 'reset_password';

    if (!action || !['create_account', 'reset_password'].includes(action)) {
      return NextResponse.json(
        { error: 'Acción no válida. Se requiere "create_account" o "reset_password".' },
        { status: 400 }
      );
    }

    // 4. Validar existencia y NIT de la empresa
    const { data: company, error: compErr } = await supabaseServer
      .from('companies')
      .select('id, business_name, nit, email, phone, status')
      .eq('id', companyId)
      .single();

    if (compErr || !company) {
      return NextResponse.json({ error: 'Empresa no encontrada.' }, { status: 404 });
    }

    const rawNit = (company.nit || '').trim();
    const normalizedNit = normalizeCompanyNit(rawNit);
    const cleanNit = rawNit.replace(/\D/g, '') || null;

    const rawContactEmail = company.email ? company.email.trim() : null;
    const realContactEmail =
      rawContactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawContactEmail) && !isInternalOrSyntheticEmail(rawContactEmail)
        ? rawContactEmail.toLowerCase()
        : null;

    // `D-033` híbrida: correo real prioritario; fallback `corp-{companyId}@internal.motojat.com` solo sin correo real
    const targetAuthEmail = realContactEmail || buildInternalFallbackEmail(company.id);

    const supabaseAdmin = activeCheck.supabaseAdmin;

    // 6. Consultar cuentas corporativas existentes en company_users deterministamente (`D-035`)
    const resolution = await resolveDeterministicCorporateProfile(
      supabaseAdmin,
      companyId,
      normalizedNit,
      realContactEmail
    );

    if (resolution.status === 'conflict') {
      return NextResponse.json(
        {
          error: resolution.error,
          code: resolution.count === 1 ? 'SINGLE_ACCOUNT_MISMATCH_CONFLICT' : 'MULTIPLE_CORPORATE_ACCOUNTS_CONFLICT',
          count: resolution.count,
        },
        { status: 409 }
      );
    }

    const existingCorporateProfile = resolution.status === 'found' ? resolution.profile : null;

    // 7. Generar contraseña temporal aleatoria criptográficamente segura (14 caracteres)
    const tempPassword = generateSecureTemporaryPassword(14);
    let targetUserId: string;

    if (action === 'create_account') {
      if (existingCorporateProfile) {
        return NextResponse.json(
          {
            error:
              'La empresa ya cuenta con un usuario corporativo activo. Para emitir una nueva credencial utilice la opción "Restablecer contraseña".',
          },
          { status: 400 }
        );
      }

      // Verificar colisiones previas en profile_login_aliases antes de crear Auth (`D-035`)
      if (realContactEmail) {
        const { data: emailCollisions } = await supabaseAdmin
          .from('profile_login_aliases')
          .select('profile_id')
          .eq('alias_type', 'EMAIL')
          .eq('alias_normalized', realContactEmail)
          .eq('is_active', true);
        if ((emailCollisions || []).length > 0) {
          return NextResponse.json(
            {
              error: 'El correo electrónico de la empresa ya se encuentra asociado a otra cuenta activa. Concilie manualmente.',
              code: 'ALIAS_COLLISION_CONFLICT',
            },
            { status: 409 }
          );
        }
      }
      if (normalizedNit) {
        const { data: nitCollisions } = await supabaseAdmin
          .from('profile_login_aliases')
          .select('profile_id')
          .eq('alias_type', 'NIT')
          .eq('alias_normalized', normalizedNit)
          .eq('is_active', true);
        if ((nitCollisions || []).length > 0) {
          return NextResponse.json(
            {
              error: 'El NIT de la empresa ya se encuentra asociado a otra cuenta activa. Concilie manualmente.',
              code: 'ALIAS_COLLISION_CONFLICT',
            },
            { status: 409 }
          );
        }
      }

      // 7.1 Crear usuario en Supabase GoTrue Auth (`D-033`)
      const { data: newAuthData, error: createAuthErr } = await supabaseAdmin.auth.admin.createUser({
        email: targetAuthEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          full_name: company.business_name,
          role: 'CLIENT_USER',
          company_id: company.id,
          nit: cleanNit,
        },
      });

      if (createAuthErr || !newAuthData.user) {
        console.error('[CredentialsAPI:create] Error en auth.admin.createUser:', createAuthErr);
        if (createAuthErr?.message?.includes('already registered') || (createAuthErr as any)?.status === 422) {
          return NextResponse.json(
            {
              error: `Ya existe una cuenta de autenticación registrada para esta identidad corporativa. Contacte a Soporte técnico para conciliar este registro.`,
              code: 'AUTH_IDENTITY_COLLISION_CONFLICT',
            },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: `Error al crear usuario en Supabase Auth: ${createAuthErr?.message || 'Error desconocido'}` },
          { status: 500 }
        );
      }

      targetUserId = newAuthData.user.id;

      // 7.2 Upsert en public.profiles con flag de cambio obligatorio
      const { error: upsertErr } = await supabaseAdmin.from('profiles').upsert({
        id: targetUserId,
        full_name: company.business_name,
        phone: company.phone || null,
        role: 'CLIENT_USER',
        must_change_password: true,
        updated_at: new Date().toISOString(),
      });

      if (upsertErr) {
        console.error('[CredentialsAPI:create] Error en profiles upsert:', upsertErr);
        await supabaseAdmin.auth.admin.deleteUser(targetUserId);
        return NextResponse.json(
          { error: `Fallo al inicializar el perfil corporativo: ${upsertErr.message}. Operación revertida.` },
          { status: 500 }
        );
      }

      // 7.3 Vincular en public.company_users
      const { error: linkErr } = await supabaseAdmin.from('company_users').insert({
        company_id: company.id,
        profile_id: targetUserId,
      });

      if (linkErr) {
        console.error('[CredentialsAPI:create] Error al vincular en company_users:', linkErr);
        await supabaseAdmin.from('profiles').delete().eq('id', targetUserId);
        await supabaseAdmin.auth.admin.deleteUser(targetUserId);
        return NextResponse.json(
          { error: `Fallo al vincular el usuario a la empresa: ${linkErr.message}. Operación revertida.` },
          { status: 500 }
        );
      }

      // 7.4 Sincronizar alias en profile_login_aliases
      const aliasSync = await syncCompanyLoginAliases(supabaseAdmin, {
        profileId: targetUserId,
        companyId: company.id,
        normalizedNit,
        realEmail: realContactEmail,
        legacySyntheticEmail: null,
      });

      if (!aliasSync.ok) {
        await supabaseAdmin.from('company_users').delete().eq('company_id', company.id).eq('profile_id', targetUserId);
        await supabaseAdmin.from('profiles').delete().eq('id', targetUserId);
        await supabaseAdmin.auth.admin.deleteUser(targetUserId);
        return NextResponse.json(
          { error: aliasSync.error, code: aliasSync.code },
          { status: aliasSync.status }
        );
      }
    } else {
      // action === 'reset_password'
      if (!existingCorporateProfile) {
        return NextResponse.json(
          {
            error:
              'No se encontró una cuenta corporativa previa vinculada a esta empresa. Primero debe crear el acceso corporativo.',
          },
          { status: 404 }
        );
      }

      targetUserId = existingCorporateProfile.id;

      // Verificar/sincronizar alias antes de mutar (`D-035`, `D-038`)
      const legacyEmail =
        existingCorporateProfile.identity_mode === 'LEGACY_SYNTHETIC'
          ? existingCorporateProfile.auth_email || null
          : null;

      const aliasSync = await syncCompanyLoginAliases(supabaseAdmin, {
        profileId: targetUserId,
        companyId: company.id,
        normalizedNit,
        realEmail: existingCorporateProfile.identity_mode === 'LEGACY_SYNTHETIC' ? null : realContactEmail,
        legacySyntheticEmail: legacyEmail,
      });

      if (!aliasSync.ok) {
        return NextResponse.json(
          { error: aliasSync.error, code: aliasSync.code },
          { status: aliasSync.status }
        );
      }

      // Si la cuenta era fallback interno y ahora la empresa tiene correo real (`D-033`),
      // actualizar auth.users.email conservando el mismo auth.users.id
      const authUpdatePayload: { password: string; email?: string; email_confirm?: boolean } = {
        password: tempPassword,
      };
      if (existingCorporateProfile.identity_mode === 'INTERNAL_FALLBACK' && realContactEmail) {
        authUpdatePayload.email = realContactEmail;
        authUpdatePayload.email_confirm = true;
      }

      // 7.5 Actualizar contraseña (y correo real si aplica) en Supabase GoTrue Auth
      const { error: updateAuthErr } = await supabaseAdmin.auth.admin.updateUserById(
        targetUserId,
        authUpdatePayload
      );

      if (updateAuthErr) {
        console.error('[CredentialsAPI:reset] Error en auth.admin.updateUserById:', updateAuthErr);
        return NextResponse.json(
          { error: `Error al actualizar la contraseña en Supabase Auth: ${updateAuthErr.message}` },
          { status: 500 }
        );
      }

      // 7.6 Invalidación transaccional de sesiones previas (token_valid_after = clock_timestamp()) + must_change_password + auditoría atómica
      const { error: updateProfErr } = await supabaseAdmin.rpc('apply_user_lifecycle_mutation', {
        p_actor_id: activeCheck.ctx.userId,
        p_target_id: targetUserId,
        p_action: 'PASSWORD_RESET',
        p_metadata: { source: 'corporate_credentials', company_id: companyId, must_change_password: true },
      });

      if (updateProfErr) {
        console.error('[CredentialsAPI:reset] Error al registrar reset y revocar tokens previos:', updateProfErr);
        return NextResponse.json(
          {
            error: `La contraseña fue actualizada en Auth pero falló la marca de cambio obligatorio y revocación: ${updateProfErr.message}.`,
          },
          { status: 500 }
        );
      }
    }

    // 8. Entrega por correo electrónico mediante Resend API
    const targetEmail = company.email ? company.email.trim() : null;
    const isValidEmail = targetEmail ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) : false;

    let emailDeliveryStatus: 'sent' | 'failed' | 'skipped' = 'skipped';
    let emailErrorMessage: string | null = null;

    if (!isValidEmail) {
      emailDeliveryStatus = 'failed';
      emailErrorMessage =
        'La empresa no tiene un correo electrónico válido registrado en su ficha (companies.email). La credencial no pudo enviarse automáticamente y debe comunicarse de forma manual.';
    } else {
      const resendApiKey = process.env.RESEND_API_KEY;
      const fromEmail = process.env.CORP_AUTH_FROM_EMAIL || process.env.TICKET_FROM_EMAIL || 'soporte@motojat.com';
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.motojat.bo';

      if (resendApiKey) {
        try {
          const htmlContent = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #0F172A; color: #FFFFFF; padding: 32px; border-radius: 16px; max-width: 600px; margin: 0 auto;">
              <h2 style="color: #FDDE12; margin-top: 0; margin-bottom: 6px; font-size: 20px; font-weight: 800; letter-spacing: 0.5px;">MOTOSERVI JUSTO A TIEMPO S.R.L.</h2>
              <p style="color: #94A3B8; font-size: 13px; text-transform: uppercase; margin-top: 0; margin-bottom: 24px; font-weight: 600; letter-spacing: 1px;">ACCESO AL PORTAL CORPORATIVO — CREDENCIAL TEMPORAL</p>

              <p style="color: #E2E8F0; font-size: 14px; line-height: 1.6; margin-bottom: 16px;">
                Estimados señores de <strong>${company.business_name}</strong>:
              </p>
              <p style="color: #CBD5E1; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
                Se ha generado su acceso para la plataforma corporativa de MotoJAT. A continuación encontrará sus credenciales temporales oficiales:
              </p>

              <div style="background-color: #1E293B; border: 1px solid #334155; padding: 20px; border-radius: 12px; margin-bottom: 24px;">
                <p style="margin: 6px 0; font-size: 13px; color: #94A3B8;">
                  Usuario (${cleanNit ? 'NIT' : 'Correo'}): <strong style="color: #FFFFFF; font-family: monospace; font-size: 16px; margin-left: 8px;">${cleanNit || realContactEmail || 'Acceso Corporativo'}</strong>
                </p>
                <p style="margin: 6px 0; font-size: 13px; color: #94A3B8;">
                  Contraseña Temporal: <strong style="color: #FDDE12; font-family: monospace; font-size: 16px; margin-left: 8px;">${tempPassword}</strong>
                </p>
              </div>

              <div style="background-color: #B45309; background-color: rgba(245, 158, 11, 0.15); border: 1px solid #F59E0B; border-radius: 8px; padding: 14px; margin-bottom: 24px;">
                <p style="margin: 0; color: #FCD34D; font-size: 12px; line-height: 1.5;">
                  <strong>AVISO DE SEGURIDAD OBLIGATORIO:</strong> Esta es una contraseña temporal de un solo uso inicial. Por políticas de seguridad, el sistema le exigirá establecer su propia contraseña confidencial al iniciar sesión por primera vez.
                </p>
              </div>

              <p style="text-align: center; margin: 28px 0;">
                <a href="${appUrl}/login" style="background-color: #FDDE12; color: #0F172A; text-decoration: none; padding: 14px 28px; font-weight: 800; border-radius: 10px; display: inline-block; font-size: 14px; text-transform: uppercase;">
                  Ingresar al Portal MotoJAT
                </a>
              </p>

              <div style="border-top: 1px solid #334155; margin-top: 28px; padding-top: 16px; font-size: 11px; color: #64748B; text-align: center;">
                MotoJAT — Motoservi Justo a Tiempo S.R.L. | Santa Cruz de la Sierra, Bolivia<br/>
                Este correo fue emitido automáticamente por la plataforma corporativa. Por favor no responda a este mensaje.
              </div>
            </div>
          `;

          const resendRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resendApiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: `MotoJAT Soporte Corporativo <${fromEmail}>`,
              to: [targetEmail!],
              subject: `Credenciales de Acceso Corporativo — ${cleanNit ? `NIT ${cleanNit}` : company.business_name} — MotoJAT`,
              html: htmlContent,
            }),
          });

          const resendBody = await resendRes.json();
          if (resendRes.ok) {
            emailDeliveryStatus = 'sent';
          } else {
            emailDeliveryStatus = 'failed';
            emailErrorMessage = resendBody.message || 'El proveedor Resend API rechazó el envío del correo.';
          }
        } catch (err: unknown) {
          emailDeliveryStatus = 'failed';
          emailErrorMessage = (err as Error).message || 'Error de conexión de red con el proveedor de correo.';
        }
      } else {
        const allowMock = process.env.ALLOW_MOCK_TICKET_DELIVERY === 'true';
        if (allowMock) {
          emailDeliveryStatus = 'sent';
        } else {
          emailDeliveryStatus = 'failed';
          emailErrorMessage = 'Servicio de correo no configurado (falta RESEND_API_KEY en el servidor).';
        }
      }
    }

    // 9. Responder al administrador con la credencial temporal en memoria
    return NextResponse.json({
      success: true,
      action,
      company_id: company.id,
      user_id: targetUserId,
      username_nit: cleanNit || realContactEmail || null,
      temp_password: tempPassword,
      must_change_password: true,
      email_delivery: {
        sent: emailDeliveryStatus === 'sent',
        recipient: targetEmail,
        error: emailErrorMessage,
      },
    });
  } catch (err: unknown) {
    console.error('[CredentialsAPI:POST] Excepción inesperada:', err);
    return NextResponse.json(
      { error: `Error interno del servidor: ${(err as Error).message || 'Desconocido'}` },
      { status: 500 }
    );
  }
}
