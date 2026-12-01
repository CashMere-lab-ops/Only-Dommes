import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getXidentResult, mapXidentStatus, verifyXidentWebhook } from '../../../../lib/xident';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get('x-xident-signature') || '';
  const webhookSecret = process.env.XIDENT_WEBHOOK_SECRET;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!webhookSecret || !supabaseUrl || !serviceKey) {
    return NextResponse.json({ error: 'Webhook is not configured' }, { status: 503 });
  }
  if (!verifyXidentWebhook(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 400 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const eventId = request.headers.get('x-xident-delivery') || event.id;
  const eventType = request.headers.get('x-xident-event') || event.type;
  if (!eventId || !eventType || event.id && event.id !== eventId || event.type && event.type !== eventType) {
    return NextResponse.json({ error: 'Invalid event identity' }, { status: 400 });
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const payloadHash = createHash('sha256').update(rawBody).digest('hex');

  const { error: eventInsertError } = await admin.from('xident_webhook_events').insert({
    event_id: eventId,
    event_type: eventType,
    xident_session_id: null,
    payload_sha256: payloadHash,
    processing_status: 'received',
  });

  if (eventInsertError) {
    const { data: existing } = await admin.from('xident_webhook_events')
      .select('event_id,processing_status').eq('event_id', eventId).maybeSingle();
    if (existing && ['processed', 'ignored'].includes(existing.processing_status)) {
      return NextResponse.json({ received: true, duplicate: true });
    }
    if (existing?.processing_status === 'failed') {
      const { error: retryError } = await admin.from('xident_webhook_events')
        .update({ processing_status: 'received', processed_at: null, payload_sha256: payloadHash })
        .eq('event_id', eventId)
        .eq('processing_status', 'failed');
      if (retryError) {
        console.error('Could not reopen failed Xident webhook event', retryError);
        return NextResponse.json({ error: 'Could not retry webhook' }, { status: 500 });
      }
    } else if (existing) {
      return NextResponse.json({ received: true, duplicate: true, processing: true });
    } else {
      console.error('Xident webhook event insert failed', eventInsertError);
      return NextResponse.json({ error: 'Could not record webhook' }, { status: 500 });
    }
  }

  const markEvent = async (processing_status: 'processed' | 'ignored' | 'failed') => {
    const { error } = await admin.from('xident_webhook_events').update({
      processing_status,
      processed_at: new Date().toISOString(),
    }).eq('event_id', eventId);
    if (error) console.error('Could not update Xident webhook event record', error);
  };

  try {
    if (eventType === 'test') {
      await markEvent('ignored');
      return NextResponse.json({ received: true });
    }

    const webhookResult = event?.data;
    const token = webhookResult?.token;
    const externalUserId = webhookResult?.external_user_id || webhookResult?.externalUserId;
    if (typeof token !== 'string' || !/^xtk_[A-Za-z0-9_-]+$/.test(token) ||
        typeof externalUserId !== 'string' || !externalUserId) {
      await markEvent('ignored');
      return NextResponse.json({ received: true, ignored: true });
    }

    // Never grant access from the webhook body alone. Fetch the tenant result
    // directly from Xident, which also makes webhook-first delivery safe.
    const result = await getXidentResult(token);
    const resultUserId = result.external_user_id || result.externalUserId;
    if (result.token !== token || resultUserId !== externalUserId) {
      throw new Error('Xident result does not match the signed webhook event');
    }

    const isSandboxFailure = resultUserId.endsWith('+fail') && process.env.VERCEL_ENV === 'preview' && process.env.XIDENT_SECRET_KEY?.startsWith('sk_test_');
    const databaseUserId = isSandboxFailure ? resultUserId.slice(0, -5) : resultUserId;
    let { data: verification, error: lookupError } = await admin
      .from('xident_creator_verifications')
      .select('id,user_id,status,xident_result_token')
      .eq('xident_result_token', token)
      .maybeSingle();

    if (!verification && !lookupError) {
      // The browser callback may not have run yet. The database constraint
      // guarantees at most one pending verification for this Creator.
      const pendingLookup = await admin.from('xident_creator_verifications')
        .select('id,user_id,status,xident_result_token')
        .eq('user_id', databaseUserId)
        .eq('status', 'pending')
        .maybeSingle();
      verification = pendingLookup.data;
      lookupError = pendingLookup.error;
    }

    if (lookupError) throw lookupError;
    if (!verification || verification.user_id !== databaseUserId) {
      console.warn('Ignoring Xident event with no matching pending Creator verification', {
        eventId,
        externalUserId: resultUserId,
      });
      await markEvent('ignored');
      return NextResponse.json({ received: true, ignored: true });
    }

    const status = mapXidentStatus(result);
    // A delayed non-terminal event must never downgrade a completed result.
    if (verification.status !== 'pending' && status === 'pending') {
      await markEvent('ignored');
      return NextResponse.json({ received: true, ignored: true });
    }

    const { error: updateError } = await admin.from('xident_creator_verifications').update({
      xident_result_token: token,
      status,
      provider_status: result.status || eventType,
      failure_code: status === 'rejected' ? (result.reason || 'verification_failed') : null,
      completed_at: result.completed_at || result.completedAt ||
        (status === 'pending' ? null : new Date().toISOString()),
      expires_at: result.expires_at || result.expiresAt || null,
      updated_at: new Date().toISOString(),
    }).eq('id', verification.id);

    if (updateError) throw updateError;
    await markEvent('processed');
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Xident webhook processing failed', error);
    await markEvent('failed');
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
