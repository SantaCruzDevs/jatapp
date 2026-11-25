import { UserPermission } from '@/types/database.types';

export async function getUserPermissions(profileId: string): Promise<UserPermission[]> {
  const res = await fetch(`/api/admin/permissions?profile_id=${encodeURIComponent(profileId)}`, {
    cache: 'no-store',
  });

  const data = await res.json();

  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Error al cargar los permisos del usuario.');
  }

  return (data.permissions as UserPermission[]) || [];
}

export async function grantPermission(profileId: string, permissionKey: string): Promise<UserPermission> {
  const res = await fetch('/api/admin/permissions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile_id: profileId, permission_key: permissionKey }),
  });

  const data = await res.json();

  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Error al conceder el permiso.');
  }

  return data.permission as UserPermission;
}

export async function revokePermission(profileId: string, permissionKey: string): Promise<void> {
  const res = await fetch('/api/admin/permissions', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile_id: profileId, permission_key: permissionKey }),
  });

  const data = await res.json();

  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Error al revocar el permiso.');
  }
}
