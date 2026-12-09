import React from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, Clock, ShieldAlert, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import DashboardLayoutClient from '../(dashboard)/DashboardLayoutClient';
import { Company, UserRole } from '@/types/database.types';

const VALID_ROLES: readonly UserRole[] = [
  'SUPERADMIN',
  'ADMIN',
  'SUPERVISOR',
  'OPERATOR',
  'DRIVER',
  'CLIENT_USER',
] as const;

function isValidUserRole(role: unknown): role is UserRole {
  return typeof role === 'string' && (VALID_ROLES as readonly string[]).includes(role);
}

interface CompanyLayoutProfileRecord {
  id: string;
  full_name: string | null;
  role: string | null;
  avatar_url: string | null;
  must_change_password?: boolean | null;
}

function isMissingColumnError(
  err: unknown,
  tableName = 'profiles',
  columnName = 'must_change_password'
): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgErr = err as { code?: string; message?: string; details?: string; hint?: string };

  const code = String(pgErr.code || '').trim().toUpperCase();
  const message = String(pgErr.message || '').toLowerCase();
  const details = String(pgErr.details || '').toLowerCase();
  const hint = String(pgErr.hint || '').toLowerCase();
  const fullText = `${message} ${details} ${hint}`;

  if (code === 'PGRST116' || code === '42501' || code === 'PGRST301') {
    return false;
  }

  const targetCol = columnName.toLowerCase();
  const targetTable = tableName.toLowerCase();

  if (!fullText.includes(targetCol) || !fullText.includes(targetTable)) {
    return false;
  }

  if (code === '42703' || code === 'PGRST200' || code === 'PGRST204') {
    return true;
  }

  const hasColumnDescriptor = fullText.includes('column') || fullText.includes('columna');
  const hasAbsenceDescriptor =
    fullText.includes('does not exist') ||
    fullText.includes('not found') ||
    fullText.includes('no existe') ||
    fullText.includes('schema cache');

  return hasColumnDescriptor && hasAbsenceDescriptor;
}

export default async function CompanyPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  // 1. Fetch user profile role and security flags
  let profileData: CompanyLayoutProfileRecord | null = null;

  const { data: profileRaw, error: profileError } = await supabase
    .from('profiles')
    .select('id, full_name, role, avatar_url, must_change_password')
    .eq('id', user.id)
    .single();

  if (profileError) {
    if (isMissingColumnError(profileError, 'profiles', 'must_change_password')) {
      // Fallback temporal: la columna must_change_password no existe en el esquema remoto.
      const { data: fallbackProfile, error: fallbackError } = await supabase
        .from('profiles')
        .select('id, full_name, role, avatar_url')
        .eq('id', user.id)
        .single();

      if (fallbackError || !fallbackProfile) {
        console.error('[CompanyPortalLayout] Error al consultar perfil (fallback):', fallbackError?.message);
        redirect('/login?error=profile_unavailable');
      }
      profileData = {
        id: fallbackProfile.id,
        full_name: fallbackProfile.full_name,
        role: fallbackProfile.role,
        avatar_url: fallbackProfile.avatar_url,
        must_change_password: false,
      };
    } else {
      console.error('[CompanyPortalLayout] Error al consultar perfil del usuario:', profileError.message);
      redirect('/login?error=profile_unavailable');
    }
  } else {
    profileData = profileRaw;
  }

  if (!profileData) {
    redirect('/login?error=profile_unavailable');
  }

  // Validación estricta sin casting: rechaza explícitamente roles nulos o no reconocidos
  if (!isValidUserRole(profileData.role)) {
    console.error('[CompanyPortalLayout] Rol nulo o no reconocido:', profileData.role);
    redirect('/login?error=unauthorized_role');
  }

  // Si un usuario con rol interno accede directamente a /company/*, se le redirige a su portal de trabajo
  if (profileData.role !== 'CLIENT_USER') {
    const target = ['SUPERADMIN', 'ADMIN'].includes(profileData.role)
      ? '/admin'
      : ['SUPERVISOR', 'OPERATOR'].includes(profileData.role)
      ? '/operations'
      : profileData.role === 'DRIVER'
      ? '/driver'
      : '/login';
    redirect(target);
  }

  // Si la cuenta tiene pendiente el cambio obligatorio de contraseña, redirigir inmediatamente
  // impidiendo la consulta o renderizado de datos corporativos
  if (Boolean(profileData.must_change_password)) {
    redirect('/force-password-change');
  }

  const role: 'CLIENT_USER' = profileData.role;
  const profile = profileData;

  // 2. For CLIENT_USER, verify active link to company_users and retrieve company data
  let companyReportsEnabled = false;
  let corporateRole: 'PRIMARY_ADMIN' | 'REQUESTER' | null = null;
  if (role === 'CLIENT_USER') {
    const { data: linkData, error: linkError } = await supabase
      .from('company_users')
      .select('company_id, corporate_role, companies:companies!company_users_company_id_fkey(*)')
      .eq('profile_id', user.id)
      .eq('is_active', true);

    // Estado B: Error de consulta, infraestructura o inconsistencia (múltiples membresías activas)
    if (linkError || (linkData && linkData.length > 1)) {
      if (linkError) {
        console.error('[CompanyPortalLayout] Error al consultar vinculación empresarial:', linkError.message);
      } else {
        console.error('[CompanyPortalLayout] Inconsistencia de datos: múltiples membresías activas para usuario:', user.id);
      }
      return (
        <DashboardLayoutClient
          role={role}
          userName={profile?.full_name || 'Usuario Empresa'}
          avatarUrl={profile?.avatar_url || ''}
        >
          <main className="flex-1 p-4 sm:p-8 flex items-center justify-center">
            <div className="bg-[#1E293B] border border-rose-500/30 rounded-2xl p-8 max-w-md w-full text-center space-y-4 shadow-xl">
              <div className="w-12 h-12 rounded-full bg-rose-500/10 border border-rose-500/30 flex items-center justify-center mx-auto text-rose-400">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-white font-heading">Error al Verificar Vinculación</h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                No se pudo verificar la vinculación empresarial debido a un problema temporal de comunicación con el servicio.
              </p>
              <div className="pt-2">
                <Link
                  href="/company/account"
                  className="inline-flex items-center gap-2 px-4 py-2 bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 border border-rose-500/30 rounded-xl text-xs font-semibold transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reintentar</span>
                </Link>
              </div>
            </div>
          </main>
        </DashboardLayoutClient>
      );
    }

    // Estado C: Consulta exitosa sin membresía
    if (!linkData || linkData.length === 0) {
      return (
        <DashboardLayoutClient
          role={role}
          userName={profile?.full_name || 'Usuario Cliente'}
          avatarUrl={profile?.avatar_url || ''}
        >
          <main className="flex-1 p-4 sm:p-8 flex items-center justify-center">
            <div className="bg-[#1E293B] border border-[#334155] rounded-2xl p-8 max-w-md w-full text-center space-y-4 shadow-xl">
              <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
                <Clock className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-white font-heading">Cuenta en Proceso de Vinculación</h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                Su cuenta de usuario <strong>Empresa / Cliente</strong> está activa, pero aún no se ha completado la vinculación formal con su Empresa Corporativa.
              </p>
              <p className="text-[11px] text-slate-400">
                Por favor póngase en contacto con el equipo de Soporte MotoJAT para habilitar el acceso a su portal.
              </p>
            </div>
          </main>
        </DashboardLayoutClient>
      );
    }

    // Estado C2: Membresía legacy sin aislamiento corporativo (denegada por D-047)
    const firstLink = linkData[0] as unknown as {
      corporate_role?: string | null;
      companies?: Company | null;
    };
    if (!firstLink.corporate_role || firstLink.corporate_role === 'LEGACY_SHARED') {
      redirect('/login?error=unauthorized_role');
    }
    corporateRole =
      firstLink.corporate_role === 'PRIMARY_ADMIN' ? 'PRIMARY_ADMIN' : 'REQUESTER';

    // Estado D: Membresía encontrada pero empresa inactiva o no disponible
    const company = firstLink.companies;

    if (!company || company.status !== 'active') {
      const isSuspendedOrInactive = Boolean(company && (company.status === 'suspended' || company.status === 'inactive'));
      return (
        <DashboardLayoutClient
          role={role}
          userName={profile?.full_name || 'Usuario Empresa'}
          avatarUrl={profile?.avatar_url || ''}
        >
          <main className="flex-1 p-4 sm:p-8 flex items-center justify-center">
            <div className="bg-[#1E293B] border border-amber-500/30 rounded-2xl p-8 max-w-md w-full text-center space-y-4 shadow-xl">
              <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-white font-heading">
                {isSuspendedOrInactive ? 'Empresa No Disponible' : 'Información No Disponible'}
              </h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                {isSuspendedOrInactive
                  ? 'La cuenta corporativa asociada se encuentra inactiva o suspendida en la plataforma.'
                  : 'No se pudo acceder a los datos de la empresa vinculada a su cuenta.'}
              </p>
              <p className="text-[11px] text-slate-400">
                Comuníquese con el equipo de Soporte MotoJAT para regularizar el estado de su cuenta corporativa.
              </p>
            </div>
          </main>
        </DashboardLayoutClient>
      );
    }

    companyReportsEnabled = Boolean(company?.reports_enabled);
  }

  return (
    <DashboardLayoutClient
      role={role}
      userName={profile?.full_name || 'Usuario Empresa'}
      avatarUrl={profile?.avatar_url || ''}
      companyReportsEnabled={companyReportsEnabled}
      corporateRole={corporateRole}
    >
      <div className="flex-1 flex flex-col min-w-0">
        {children}
      </div>
    </DashboardLayoutClient>
  );
}
