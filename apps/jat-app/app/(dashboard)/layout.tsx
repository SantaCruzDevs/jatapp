import React from 'react';
import { redirect } from 'next/navigation';
import { getCurrentUserProfile } from '@/lib/services/auth-server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import DashboardLayoutClient from './DashboardLayoutClient';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, profile } = await getCurrentUserProfile();

  if (!user) {
    redirect('/login');
  }

  if (profile?.must_change_password) {
    redirect('/force-password-change');
  }

  const validRoles = ['SUPERADMIN', 'ADMIN', 'SUPERVISOR', 'OPERATOR', 'DRIVER', 'CLIENT_USER'];
  if (!profile?.role || !validRoles.includes(profile.role)) {
    redirect('/login?error=unauthorized_role');
  }

  const role = profile.role;
  const userName = profile?.full_name || user?.email || 'Usuario JAT';
  const avatarUrl = profile?.avatar_url || 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&q=80&w=200';

  let allowAdminBackup = false;
  if (role === 'ADMIN') {
    try {
      const supabase = await createServerClient();
      const { data: setting } = await supabase
        .from('system_settings')
        .select('value')
        .eq('key', 'ALLOW_ADMIN_BACKUP')
        .maybeSingle();

      allowAdminBackup = setting?.value === 'true';
    } catch {
      allowAdminBackup = false;
    }
  }

  return (
    <DashboardLayoutClient
      role={role}
      userName={userName}
      avatarUrl={avatarUrl}
      allowAdminBackup={allowAdminBackup}
    >
      {children}
    </DashboardLayoutClient>
  );
}
