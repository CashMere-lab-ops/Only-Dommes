import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { getXidentResult, mapXidentStatus } from '../../../../lib/xident';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const returnedUserId = url.searchParams.get('user_id') || '';
  const dashboard = new URL('/dashboard?creator_verification=checking', request.url);
  const fail = () => {
    dashboard.searchParams.set('creator_verification', 'failed');
    return NextResponse.redirect(dashboard, 303);
  };

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey || !/^xtk_[A-Za-z0-9_-]+$/.test(token) || !returnedUserId) return fail();

  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  try {
    const result = await getXidentResult(token);
    const externalUserId = result.external_user_id || result.externalUserId;
    if (externalUserId !== returnedUserId || result.token !== token) return fail();

    const { data: pending, error: lookupError } = await admin
      .from('xident_creator_verifications')
      .select('id,user_id')
      .eq('user_id', externalUserId)
      .eq('xident_init_token', url.searchParams.get('init_token') || '')
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    // Some Xident callback configurations return only token and user_id.
    // In that case, correlate to the latest pending session for that exact user.
    let record = pending;
    if (!record && !lookupError) {
      const { data } = await admin.from('xident_creator_verifications')
        .select('id,user_id').eq('user_id', externalUserId).eq('status', 'pending')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      record = data;
    }
    if (lookupError || !record || record.user_id !== externalUserId) return fail();

    const status = mapXidentStatus(result);
    const { error: updateError } = await admin.from('xident_creator_verifications').update({
      xident_result_token: token,
      status,
      provider_status: result.status || 'unknown',
      failure_code: status === 'rejected' ? (result.reason || 'verification_failed') : null,
      completed_at: result.completed_at || (status === 'pending' ? null : new Date().toISOString()),
      expires_at: result.expires_at || null,
      updated_at: new Date().toISOString(),
    }).eq('id', record.id);
    if (updateError) {
      console.error('Xident callback update failed', updateError);
      return fail();
    }

    dashboard.searchParams.set('creator_verification', status === 'approved' ? 'approved' : status);
    return NextResponse.redirect(dashboard, 303);
  } catch (error) {
    console.error('Xident callback validation failed', error);
    return fail();
  }
}
