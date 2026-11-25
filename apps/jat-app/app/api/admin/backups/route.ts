import { NextResponse, type NextRequest } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { assertSafeSupabaseUrl } from '@/lib/supabase/env-guard';
import { assertBackupAccess } from '@/lib/services/backup-access';

export async function GET(req: NextRequest) {
  try {
    const authResult = await assertBackupAccess();

    if (!authResult.authorized) {
      const statusCode = authResult.role === 'ANONYMOUS' ? 401 : 403;
      return NextResponse.json(
        { success: false, error: authResult.error || 'Acceso denegado.' },
        { status: statusCode }
      );
    }

    // Original: const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL; (sin validación de entorno, permitía conexión administrativa accidental a Producción)
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? assertSafeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, 'api/admin/backups') : undefined;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json({ success: false, error: 'Credenciales del servidor no configuradas.' }, { status: 500 });
    }

    const supabaseAdmin = createAdminClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Query system_backups ordered by created_at desc
    const url = new URL(req.url);
    const limit = parseInt(url.searchParams.get('limit') || '50', 10);
    const offset = parseInt(url.searchParams.get('offset') || '0', 10);
    const typeFilter = url.searchParams.get('type');
    const statusFilter = url.searchParams.get('status');

    let query = supabaseAdmin
      .from('system_backups')
      .select('*, profiles:created_by(email, full_name, role)', { count: 'exact' });

    if (typeFilter) {
      query = query.eq('backup_type', typeFilter);
    }

    if (statusFilter) {
      query = query.eq('status', statusFilter);
    }

    query = query.order('created_at', { ascending: false }).range(offset, offset + limit - 1);

    const { data: backups, count, error: fetchErr } = await query;

    if (fetchErr) {
      console.error('Error fetching system_backups:', fetchErr);
      return NextResponse.json({ success: false, error: fetchErr.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      backups: backups || [],
      total: count || 0,
      userRole: authResult.role,
    });
  } catch (err: unknown) {
    const errorMsg = (err as Error).message || 'Error del servidor.';
    return NextResponse.json({ success: false, error: errorMsg }, { status: 500 });
  }
}
