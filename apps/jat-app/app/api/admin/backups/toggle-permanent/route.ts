import { NextResponse, type NextRequest } from 'next/server';
import { requireActiveApiUser } from '@/lib/auth/require-active-user';

export async function POST(req: NextRequest) {
  try {
    const activeCheck = await requireActiveApiUser('api/admin/backups/toggle-permanent');
    if (!activeCheck.ok) {
      return activeCheck.response;
    }

    const userRole = activeCheck.ctx.role || 'CLIENT_USER';

    // ONLY SUPERADMIN is allowed to toggle permanent retention flag
    if (userRole !== 'SUPERADMIN') {
      return NextResponse.json(
        { success: false, error: 'Acceso denegado: Solo SUPERADMIN (Soporte) puede modificar la marca de retención permanente.' },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { id, is_permanent } = body;

    if (!id || typeof is_permanent !== 'boolean') {
      return NextResponse.json(
        { success: false, error: 'Se requieren los parámetros id (string) e is_permanent (boolean).' },
        { status: 400 }
      );
    }

    const supabaseAdmin = activeCheck.supabaseAdmin;

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('system_backups')
      .update({ is_permanent })
      .eq('id', id)
      .select('id, backup_code, is_permanent')
      .single();

    if (updateErr) {
      return NextResponse.json(
        { success: false, error: `Error actualizando marca de retención: ${updateErr.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      backup: updated,
    });
  } catch (err: unknown) {
    const errorMsg = (err as Error).message || 'Error del servidor.';
    return NextResponse.json({ success: false, error: errorMsg }, { status: 500 });
  }
}
