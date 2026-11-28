import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { mapXidentStatus, verifyXidentWebhook, type XidentResult } from '../../../../lib/xident';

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
  try { event = JSON.parse(rawBody); } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const eventId = request.headers.get('x-xident-delivery') || event.id;
  const eventType = request.headers.get('x-xident-event') || event.type;
  if (!eventId || !eventType) return NextResponse.json({ error: 'Missing event identity' }, { status: 400 });

  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const payloadHash = createHash('sha256').update(rawBody).digest('hex');
  const { error: eventInsertError } = await admin.from('xident_webhook_events').insert({
    event_id: eventId,
    event_type: eventType,
    xident_session_id: event?.data?.token || null,
    payload_sha256: payloadHash,
    processing_status: 'received',
  });
  if (eventInsertError) {
    // A duplicate delivery ID is already being processed or was processed.
    const { data: existing } = await admin.from('xident_webhook_events')
      .select('event_id').eq('event_id', eventId).maybeSingle();
    if (existing) return NextResponse.json({ received: true, duplicate: true });
    console.error('Xident webhook event insert failed', eventInsertError);
    return NextResponse.json({ error: 'Could not record webhook' }, { status: 500 });
  }

  try {
    if (eventType === 'test') {
      await admin.from('xident_webhook_events').update({ processing_status: 'ignored', processed_at: new Date().toISOString() }).eq('event_id', eventId);
      return NextResponse.json({ received: true });
    }

    const result = event.data as XidentResult;
    const token = result?.token;
    const externalUserId = result?.external_user_id || result?.externalUserId;
    if (!token || !externalUserId) throw new Error('Webhook result is missing correlation fields');

    const { data: verification, error } = await admin.from('xident_creator_verifications')
      .select('id,user_id').eq('xident_result_token', token).maybeSingle();
    if (error || !verification || verification.user_id !== externalUserId) {
      throw new Error('Webhook does not match a stored Creator verification');
    }

    const status = mapXidentStatus(result);
    const { error: updateError } = await admin.from('xident_creator_verifications').update({
      status,
      provider_status: result.status || eventType,
      failure_code: status === 'rejected' ? (result.reason || 'verification_failed') : null,
      completed_at: result.completed_at || (status === 'pending' ? null : new Date().toISOString()),
      expires_at: result.expires_at || null,
      updated_at: new Date().toISOString(),
    }).eq('id', verification.id);
    if (updateError) throw updateError;

    await admin.from('xident_webhook_events').update({
      processing_status: 'processed', processed_at: new Date().toISOString(),
    }).eq('event_id', eventId);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Xident webhook processing failed', error);
    await admin.from('xident_webhook_events').update({
      processing_status: 'failed', processed_at: new Date().toISOString(),
    }).eq('event_id', eventId);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
