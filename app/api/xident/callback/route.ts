import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { getXidentResult, mapXidentStatus } from '../../../../lib/xident';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  // Some link-opening clients strip generic `token` query parameters. Accept a
  // purpose-specific name for the controlled recovery link while retaining the
  // provider's standard callback parameter.
  const token = url.searchParams.get('result_token') || url.searchParams.get('token') || '';
  const returnedUserId = url.searchParams.get('user_id') || '';
  const dashboard = new URL('/dashboard?creator_verification=checking', request.url);
  const fail = () => {
    dashboard.searchParams.set('creator_verification', 'failed');
    return NextResponse.redirect(dashboard, 303);
  };

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const tokenValid = /^xtk_[A-Za-z0-9_-]+$/.test(token);
  const userIdPresent = Boolean(returnedUserId);

  if (!supabaseUrl || !serviceKey) {
    console.warn('Xident callback preflight validation failed', {
      reason: 'supabase_configuration_missing',
      hasSupabaseUrl: Boolean(supabaseUrl),
      hasServiceRoleKey: Boolean(serviceKey),
    });
    return fail();
  }

  if (!tokenValid || !userIdPresent) {
    console.warn('Xident callback preflight validation failed', {
      reason: 'callback_parameters_invalid',
      hasToken: Boolean(token),
      tokenValid,
      userIdPresent,
    });
    return fail();
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  try {
    const result = await getXidentResult(token);
    const externalUserId = result.external_user_id || result.externalUserId;
    const isSandboxFailure = typeof externalUserId === 'string' && externalUserId.endsWith('+fail') && process.env.VERCEL_ENV === 'preview' && process.env.XIDENT_SECRET_KEY?.startsWith('sk_test_');
    const databaseUserId = isSandboxFailure ? externalUserId.slice(0, -5) : externalUserId;
    // Keep provider-result correlation strict, but log only safe diagnostics so
    // sandbox response-shape mismatches can be diagnosed without exposing tokens or IDs.
    if (externalUserId !== returnedUserId || result.token !== token) {
      console.warn('Xident callback result correlation failed', {
        hasExternalUserId: Boolean(externalUserId),
        externalUserIdMatches: externalUserId === returnedUserId,
        hasResultToken: Boolean(result.token),
        resultTokenMatches: result.token === token,
        resultKeys: Object.keys(result || {}),
        verified: result.verified === true,
        providerStatus: result.status || null,
      });
      return fail();
    }

    // Xident echoes the opaque user_id supplied at init in both the callback
    // and authoritative result. Match it to the pending record for that account.
    // Webhooks can arrive before the browser returns, so accept an already
    // processed record only when its stored result token exactly matches this
    // authoritative Xident result. This makes the callback idempotent.
    const { data: record, error: lookupError } = await admin.from('xident_creator_verifications')
      .select('id,user_id,status,xident_result_token')
      .eq('user_id', databaseUserId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lookupError) return fail();

    const status = mapXidentStatus(result);
    if (!record) {
      const { data: completedRecord, error: completedLookupError } = await admin
        .from('xident_creator_verifications')
        .select('id,user_id,status,xident_result_token')
        .eq('user_id', databaseUserId)
        .eq('xident_result_token', token)
        .maybeSingle();
      if (completedLookupError || !completedRecord ||
          completedRecord.user_id !== databaseUserId ||
          completedRecord.status === 'pending') {
        return fail();
      }
      dashboard.searchParams.set(
        'creator_verification',
        completedRecord.status === 'approved' ? 'approved' : completedRecord.status
      );
      return NextResponse.redirect(dashboard, 303);
    }
    if (record.user_id !== databaseUserId) return fail();
    const { error: updateError } = await admin.from('xident_creator_verifications').update({
      xident_result_token: token,
      status,
      provider_status: result.status || 'unknown',
      failure_code: status === 'rejected' ? (result.reason || 'verification_failed') : null,
      completed_at: result.completedAt || (status === 'pending' ? null : new Date().toISOString()),
      expires_at: result.expiresAt || null,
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
