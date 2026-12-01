import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 256 * 1024;

function verifySendcloudSignature(rawBody: string, signature: string, secret: string) {
  // Sendcloud signs the exact raw request body with HMAC-SHA256.
  const supplied = signature.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied)) return false;

  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  const actual = Buffer.from(supplied, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function asOptionalUnixTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(Math.trunc(value)) || value <= 0) {
    return null;
  }
  return Math.trunc(value);
}

export async function POST(request: Request) {
  const signature = request.headers.get('sendcloud-signature') || '';
  const webhookSecret =
    process.env.SENDCLOUD_WEBHOOK_SECRET || process.env.SENDCLOUD_SECRET_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!webhookSecret || !supabaseUrl || !serviceRoleKey) {
    return NextResponse.json({ error: 'Sendcloud webhook is not configured' }, { status: 503 });
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Webhook body too large' }, { status: 413 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Webhook body too large' }, { status: 413 });
  }

  if (!verifySendcloudSignature(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: 'Invalid Sendcloud signature' }, { status: 401 });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (event?.action !== 'parcel_status_changed') {
    // Sendcloud may send integration/test events to the same configured URL.
    return NextResponse.json({ received: true, ignored: true });
  }

  const parcel = event?.parcel;
  const parcelIdValue = parcel?.id;
  const parcelId =
    typeof parcelIdValue === 'string' || typeof parcelIdValue === 'number'
      ? String(parcelIdValue)
      : '';
  const statusIdValue = parcel?.status?.id;
  const statusId =
    typeof statusIdValue === 'string' || typeof statusIdValue === 'number'
      ? String(statusIdValue)
      : null;
  const statusMessage =
    typeof parcel?.status?.message === 'string'
      ? parcel.status.message.slice(0, 500)
      : null;
  const eventTimestamp = asOptionalUnixTimestamp(event?.timestamp);
  const carrierTimestamp = asOptionalUnixTimestamp(event?.carrier_status_change_timestamp);

  if (!parcelId || !eventTimestamp || !statusId) {
    return NextResponse.json({ error: 'Invalid parcel status event' }, { status: 400 });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Match the exact Sendcloud parcel ID stored when the label was created.
  // If it is ambiguous or not yet linked, retain no order association and
  // do not update any order. A later webhook/reconciliation can resolve it.
  const { data: matches, error: lookupError } = await admin
    .from('shop_orders')
    .select('id,sendcloud_status_timestamp')
    .eq('sendcloud_parcel_id', parcelId)
    .limit(2);

  if (lookupError) {
    console.error('Sendcloud order lookup failed', lookupError.message);
    return NextResponse.json({ error: 'Could not match parcel' }, { status: 500 });
  }

  const order = matches?.length === 1 ? matches[0] : null;
  const eventKey = createHash('sha256')
    .update(['parcel_status_changed', parcelId, statusId, String(eventTimestamp)].join('|'))
    .digest('hex');

  const { error: insertError } = await admin.from('sendcloud_webhook_events').insert({
    event_key: eventKey,
    order_id: order?.id || null,
    parcel_id: parcelId,
    action: 'parcel_status_changed',
    status_id: statusId,
    status_message: statusMessage,
    event_timestamp: eventTimestamp,
    carrier_status_change_timestamp: carrierTimestamp,
  });

  if (insertError) {
    // A unique-key conflict means Sendcloud retried an already recorded event.
    const { data: existing, error: duplicateLookupError } = await admin
      .from('sendcloud_webhook_events')
      .select('id')
      .eq('event_key', eventKey)
      .maybeSingle();

    if (existing && !duplicateLookupError) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    console.error('Could not record Sendcloud webhook event', insertError.message);
    return NextResponse.json({ error: 'Could not record parcel event' }, { status: 500 });
  }

  if (!order) {
    // Never guess an order based on tracking number, customer data or order number.
    return NextResponse.json({
      received: true,
      matched: false,
      ambiguous: (matches?.length || 0) > 1,
    });
  }

  const previousTimestamp = Number(order.sendcloud_status_timestamp || 0);
  if (eventTimestamp <= previousTimestamp) {
    return NextResponse.json({ received: true, stale: true });
  }

  const { data: updated, error: updateError } = await admin
    .from('shop_orders')
    .update({
      sendcloud_status_id: statusId,
      sendcloud_status_message: statusMessage,
      sendcloud_status_timestamp: eventTimestamp,
      sendcloud_status_updated_at: new Date().toISOString(),
    })
    .eq('id', order.id)
    .or(`sendcloud_status_timestamp.is.null,sendcloud_status_timestamp.lt.${eventTimestamp}`)
    .select('id');

  if (updateError) {
    console.error('Could not apply Sendcloud status to order', updateError.message);
    return NextResponse.json({ error: 'Could not update order tracking status' }, { status: 500 });
  }

  return NextResponse.json({
    received: true,
    matched: true,
    applied: Boolean(updated?.length),
  });
}
