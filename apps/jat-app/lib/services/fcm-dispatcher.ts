import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

export type OutboxEventType =
  | 'RIDE_ASSIGNED'
  | 'RIDE_REASSIGNED_AWAY'
  | 'RIDE_CANCELLED'
  | 'SURCHARGE_RESOLVED';

export interface ClaimedOutboxRow {
  id: string;
  event_key: string;
  target_profile_id: string;
  event_type: OutboxEventType;
  payload: Record<string, unknown>;
  attempt_count: number;
  max_attempts: number;
  lock_token: string;
  created_at: string;
}

export interface FcmSendPayload {
  token: string;
  data: Record<string, string>;
  notification?: {
    title: string;
    body: string;
  };
}

export type FcmSendFn = (message: FcmSendPayload) => Promise<void>;

export interface DispatchBatchOptions {
  batchSize?: number;
  lockToken?: string;
  sendMessage?: FcmSendFn;
}

export interface DispatchBatchResult {
  ok: boolean;
  configured: boolean;
  claimed: number;
  sent: number;
  failed: number;
  deactivatedTokens: number;
  error?: string;
}

export function isValidCronSecret(
  authHeader: string | null,
  cronSecret: string | undefined
): boolean {
  if (!cronSecret || !authHeader) return false;
  const expected = `Bearer ${cronSecret}`;
  const actualBuf = Buffer.from(authHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

function isValidServiceAccountFields(
  projectId: string | undefined,
  clientEmail: string | undefined,
  privateKey: string | undefined
): boolean {
  if (!projectId || !clientEmail || !privateKey) return false;
  if (!clientEmail.includes('@')) return false;
  if (!privateKey.includes('BEGIN PRIVATE KEY') || !privateKey.includes('END PRIVATE KEY')) return false;
  return true;
}

function resolveFirebaseServiceAccount(): ServiceAccount | null {
  const jsonRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (jsonRaw) {
    try {
      const parsed = JSON.parse(jsonRaw) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      const projectId = parsed.project_id?.trim();
      const clientEmail = parsed.client_email?.trim();
      const privateKey = parsed.private_key?.replace(/\\n/g, '\n').trim();
      if (isValidServiceAccountFields(projectId, clientEmail, privateKey)) {
        return {
          projectId: projectId!,
          clientEmail: clientEmail!,
          privateKey: privateKey!,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();

  if (!isValidServiceAccountFields(projectId, clientEmail, privateKey)) {
    return null;
  }

  return { projectId: projectId!, clientEmail: clientEmail!, privateKey: privateKey! };
}

export function isFirebaseAdminConfigured(): boolean {
  return resolveFirebaseServiceAccount() !== null;
}

function getFirebaseMessagingInstance() {
  const account = resolveFirebaseServiceAccount();
  if (!account) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }

  const app = getApps().length > 0 ? getApp() : initializeApp({ credential: cert(account) });
  return getMessaging(app);
}

async function defaultFcmSend(message: FcmSendPayload): Promise<void> {
  const messaging = getFirebaseMessagingInstance();
  await messaging.send({
    token: message.token,
    data: message.data,
    notification: message.notification,
    android: {
      priority: 'high',
    },
  });
}

function isUnregisteredTokenError(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null ? (err as { code?: string }).code : undefined;
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token'
  );
}

function buildNotificationText(eventType: OutboxEventType, payload: Record<string, unknown>): {
  title: string;
  body: string;
} {
  switch (eventType) {
    case 'RIDE_ASSIGNED':
      return {
        title: 'Nueva carrera asignada',
        body: 'Central te asignó una nueva carrera. Abre JAT Driver para ver los detalles.',
      };
    case 'RIDE_REASSIGNED_AWAY':
      return {
        title: 'Carrera reasignada',
        body: 'Una carrera fue reasignada a otro móvil por Central.',
      };
    case 'RIDE_CANCELLED':
      return {
        title: 'Carrera cancelada',
        body: 'Una carrera asignada fue cancelada.',
      };
    case 'SURCHARGE_RESOLVED': {
      const status = payload.surcharge_status === 'approved' ? 'aprobado' : 'rechazado';
      return {
        title: 'Resolución de sobrecargo',
        body: `Tu solicitud de sobrecargo fue ${status}.`,
      };
    }
  }
}

function stringifyDataPayload(
  event: ClaimedOutboxRow
): Record<string, string> {
  const data: Record<string, string> = {
    event_key: event.event_key,
    event_type: event.event_type,
  };

  for (const [k, v] of Object.entries(event.payload || {})) {
    if (v !== null && v !== undefined) {
      data[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
  }

  return data;
}

export async function dispatchNotificationOutboxBatch(
  supabaseAdmin: SupabaseClient,
  options: DispatchBatchOptions = {}
): Promise<DispatchBatchResult> {
  const sendMessage = options.sendMessage ?? defaultFcmSend;

  if (!options.sendMessage && !isFirebaseAdminConfigured()) {
    return {
      ok: false,
      configured: false,
      claimed: 0,
      sent: 0,
      failed: 0,
      deactivatedTokens: 0,
      error: 'Credenciales de Firebase Admin no configuradas en el servidor.',
    };
  }

  const batchSize = Math.min(Math.max(Number(options.batchSize ?? 25) || 25, 1), 25);
  const lockToken = options.lockToken ?? randomUUID();

  const { data: claimedRows, error: claimErr } = await supabaseAdmin.rpc(
    'claim_notification_outbox_batch',
    {
      p_batch_size: batchSize,
      p_lock_token: lockToken,
    }
  );

  if (claimErr) {
    return {
      ok: false,
      configured: true,
      claimed: 0,
      sent: 0,
      failed: 0,
      deactivatedTokens: 0,
      error: claimErr.message,
    };
  }

  const rows = (claimedRows ?? []) as ClaimedOutboxRow[];
  let sent = 0;
  let failed = 0;
  let deactivatedTokens = 0;

  for (const event of rows) {
    // SR-02: Verificar elegibilidad del perfil destinatario antes de despachar
    const { data: profile, error: profErr } = await supabaseAdmin
      .from('profiles')
      .select('id, is_active, token_valid_after')
      .eq('id', event.target_profile_id)
      .maybeSingle();

    if (profErr) {
      failed += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: false,
        p_error: profErr.message,
      });
      continue;
    }

    if (!profile || profile.is_active !== true) {
      sent += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: true,
        p_error: null,
      });
      continue;
    }

    const { data: tokens, error: tokenErr } = await supabaseAdmin
      .from('user_device_tokens')
      .select('id, fcm_token, last_seen_at')
      .eq('profile_id', event.target_profile_id)
      .eq('is_active', true);

    if (tokenErr) {
      failed += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: false,
        p_error: tokenErr.message,
      });
      continue;
    }

    const cutoffMs = profile.token_valid_after
      ? Date.parse(profile.token_valid_after)
      : Number.NEGATIVE_INFINITY;
    const rawTokens = (tokens ?? []) as Array<{
      id: string;
      fcm_token: string;
      last_seen_at?: string | null;
    }>;
    const activeTokens: Array<{ id: string; fcm_token: string }> = [];

    for (const tok of rawTokens) {
      const seenMs = tok.last_seen_at ? Date.parse(tok.last_seen_at) : 0;
      if (Number.isFinite(cutoffMs) && cutoffMs >= seenMs) {
        deactivatedTokens += 1;
        await supabaseAdmin
          .from('user_device_tokens')
          .update({
            is_active: false,
            revoked_at: new Date().toISOString(),
            revocation_reason: 'GLOBAL_LOGOUT',
            updated_at: new Date().toISOString(),
          })
          .eq('id', tok.id);
        continue;
      }
      activeTokens.push({ id: tok.id, fcm_token: tok.fcm_token });
    }

    if (activeTokens.length === 0) {
      sent += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: true,
        p_error: null,
      });
      continue;
    }

    const data = stringifyDataPayload(event);
    const notification = buildNotificationText(event.event_type, event.payload || {});

    let deliveredCount = 0;
    let unregisteredCount = 0;
    const errors: string[] = [];

    for (const tokenRow of activeTokens) {
      try {
        await sendMessage({
          token: tokenRow.fcm_token,
          data,
          notification,
        });
        deliveredCount += 1;
      } catch (err) {
        if (isUnregisteredTokenError(err)) {
          unregisteredCount += 1;
          deactivatedTokens += 1;
          await supabaseAdmin
            .from('user_device_tokens')
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq('id', tokenRow.id);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(msg);
        }
      }
    }

    const allHandledWithoutTransientFailure =
      deliveredCount > 0 || (errors.length === 0 && unregisteredCount === activeTokens.length);

    if (allHandledWithoutTransientFailure) {
      sent += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: true,
        p_error: null,
      });
    } else {
      failed += 1;
      await supabaseAdmin.rpc('mark_notification_outbox_result', {
        p_id: event.id,
        p_lock_token: event.lock_token,
        p_success: false,
        p_error: errors.join('; ') || 'FCM delivery failed',
      });
    }
  }

  return {
    ok: true,
    configured: true,
    claimed: rows.length,
    sent,
    failed,
    deactivatedTokens,
  };
}
