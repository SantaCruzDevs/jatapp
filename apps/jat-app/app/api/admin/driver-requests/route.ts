import { NextRequest, NextResponse } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';
import { canAccessUserManagement } from '@/lib/rbac/user-management';

const ALLOWED_STATUSES = new Set(['PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'ALL']);

/**
 * GET /api/admin/driver-requests
 * Bandeja administrativa paginada de solicitudes de registro de motoqueros.
 * RBAC: SUPERADMIN, ADMIN, SUPERVISOR.
 */
export async function GET(req: NextRequest) {
  const auth = await requireActiveApiUser('api/admin/driver-requests', req);
  if (!auth.ok) return auth.response;

  const { ctx, supabaseAdmin } = auth;
  if (!canAccessUserManagement(ctx.role)) {
    return NextResponse.json(
      { error: 'Permiso denegado: Su rol no tiene acceso a solicitudes de motoqueros.' },
      { status: 403 }
    );
  }

  const sp = req.nextUrl.searchParams;
  const rawStatus = (sp.get('status') || 'PENDING').trim().toUpperCase();
  const statusFilter = ALLOWED_STATUSES.has(rawStatus) ? rawStatus : 'PENDING';
  const search = (sp.get('search') || '').trim().replace(/[,%()]/g, '');
  const sort = sp.get('sort') === 'desc' ? false : true;
  const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
  const pageSize = Math.min(50, Math.max(5, Number.parseInt(sp.get('pageSize') || '15', 10) || 15));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabaseAdmin
    .from('driver_registration_requests')
    .select(
      'id, user_id, attempt_number, status, full_name, national_id, phone, moto_brand, moto_model, moto_plate, submitted_at, reviewed_at, assigned_movil_number, created_at',
      { count: 'exact' }
    );

  if (statusFilter === 'ALL') {
    query = query.in('status', ['PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED']);
  } else {
    query = query.eq('status', statusFilter);
  }

  if (search.length > 0) {
    query = query.or(
      `full_name.ilike.%${search}%,national_id.ilike.%${search}%,phone.ilike.%${search}%,moto_plate.ilike.%${search}%`
    );
  }

  query = query
    .order('submitted_at', { ascending: sort, nullsFirst: false })
    .order('created_at', { ascending: sort })
    .range(from, to);

  const [{ data, count, error }, { data: zoneRows }] = await Promise.all([
    query,
    supabaseAdmin.from('drivers').select('zone').not('zone', 'is', null),
  ]);

  if (error) {
    return NextResponse.json(
      { error: 'No se pudo consultar la bandeja de solicitudes.' },
      { status: 500 }
    );
  }

  const availableZones = Array.from(
    new Set(
      (zoneRows || [])
        .map((r) => (typeof r.zone === 'string' ? r.zone.trim() : ''))
        .filter((z) => z.length >= 2)
    )
  ).sort((a, b) => a.localeCompare(b, 'es'));

  return NextResponse.json({
    requests: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
    availableZones,
  });
}
