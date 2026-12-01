import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { fetchParcelTracking } from '../../../../lib/sendcloud';

export const dynamic = 'force-dynamic';

function normaliseCarrierMessage(value: unknown) {
  return typeof value === 'string' ? value.toLowerCase().replace(/[^a-z]/g, '') : '';
}

export async function POST(request: Request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });

    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return NextResponse.json({ error: 'Login required' }, { status: 401 });

    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth.user) return NextResponse.json({ error: 'Invalid session' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const orderId = typeof body?.order_id === 'string' ? body.order_id : '';
    if (!orderId || orderId.length > 64) return NextResponse.json({ error: 'Valid order_id required' }, { status: 400 });

    const { data: order, error } = await admin.from('shop_orders')
      .select('id,creator_id,funds_status,sendcloud_parcel_id,seller_return_received_at')
      .eq('id', orderId).maybeSingle();
    if (error || !order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    if (order.creator_id !== auth.user.id) return NextResponse.json({ error: 'Only the seller can confirm receipt' }, { status: 403 });
    if (order.funds_status !== 'pending_creator') return NextResponse.json({ error: 'Order is not awaiting return settlement' }, { status: 409 });
    if (order.seller_return_received_at) return NextResponse.json({ received: true, already_confirmed: true });
    if (!order.sendcloud_parcel_id) return NextResponse.json({ error: 'No Sendcloud parcel is linked' }, { status: 409 });

    // Query Sendcloud directly. Never trust a client-provided tracking status.
    const result = await fetchParcelTracking(order.sendcloud_parcel_id);
    const tracking = result.tracking;
    const carrier = String(tracking?.carrier_code || '').toLowerCase();
    if (!result.trackingAvailable || String(tracking?.parcel_id || '') !== String(order.sendcloud_parcel_id) ||
        !carrier.startsWith('inpost') || !Array.isArray(tracking?.statuses)) {
      return NextResponse.json({ error: 'No verifiable InPost tracking history is available yet', code: 'RETURN_EVIDENCE_UNAVAILABLE' }, { status: 409 });
    }

    // InPost UK's "It's back" means delivered back to sender. "Uh oh" is only
    // a return-in-progress event and is intentionally not accepted.
    const returnEvent = tracking.statuses
      .filter((s: any) => normaliseCarrierMessage(s?.carrier_message) === 'itsback')
      .map((s: any) => ({ message: String(s.carrier_message), timestamp: Date.parse(String(s.carrier_update_timestamp || '')) }))
      .filter((s: any) => Number.isFinite(s.timestamp) && s.timestamp > 0)
      .sort((a: any, b: any) => b.timestamp - a.timestamp)[0];

    if (!returnEvent) {
      return NextResponse.json({ error: 'InPost has not confirmed that the parcel is back with the sender', code: 'RETURN_NOT_RECEIVED' }, { status: 409 });
    }

    const confirmedAt = new Date().toISOString();
    const { data: updated, error: updateError } = await admin.from('shop_orders').update({
      seller_return_received_at: confirmedAt,
      seller_return_received_by: auth.user.id,
      seller_return_carrier_event_at: new Date(returnEvent.timestamp).toISOString(),
      seller_return_carrier_message: returnEvent.message,
    }).eq('id', order.id).eq('creator_id', auth.user.id).eq('funds_status', 'pending_creator')
      .is('seller_return_received_at', null).select('id');

    if (updateError) {
      console.error('Seller return receipt confirmation failed', updateError.message);
      return NextResponse.json({ error: 'Could not record receipt confirmation' }, { status: 500 });
    }
    if (!updated?.length) return NextResponse.json({ error: 'Order changed before confirmation was saved' }, { status: 409 });

    return NextResponse.json({ received: true, carrier_event_at: new Date(returnEvent.timestamp).toISOString(), seller_confirmed_at: confirmedAt });
  } catch (error: any) {
    console.error('confirm-return-received failed', error?.message || error);
    return NextResponse.json({ error: 'Could not verify return receipt with Sendcloud' }, { status: 502 });
  }
}
