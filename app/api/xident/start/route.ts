import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { createXidentVerification } from '../../../../lib/xident';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const match = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
    if (!match) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey || !process.env.XIDENT_SECRET_KEY) {
      return NextResponse.json({ error: 'Creator verification is not configured' }, { status: 503 });
    }

    const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: { user }, error } = await admin.auth.getUser(match[1]);
    if (error || !user) return NextResponse.json({ error: 'Invalid session' }, { status: 401 });

    const { data: profile, error: profileError } = await admin
      .from('profiles').select('account_type, age_verified_at').eq('id', user.id).maybeSingle();
    if (profileError || !profile) return NextResponse.json({ error: 'Could not load account' }, { status: 500 });
    if (profile.account_type !== 'creator') return NextResponse.json({ error: 'Creator account required' }, { status: 403 });
    if (!profile.age_verified_at) return NextResponse.json({ error: 'Complete age verification first' }, { status: 403 });

    // Refuse a second attempt before contacting Xident. The partial unique index
    // remains the race-condition backstop if two requests arrive simultaneously.
    const { data: pending, error: pendingError } = await admin
      .from('xident_creator_verifications')
      .select('id')
      .eq('user_id', user.id)
      .eq('status', 'pending')
      .maybeSingle();
    if (pendingError) return NextResponse.json({ error: 'Could not check existing verification' }, { status: 500 });
    if (pending) return NextResponse.json({ error: 'A Creator identity verification is already in progress' }, { status: 409 });

    const body = await request.json().catch(() => ({}));
    const sandboxFailureTest = body?.sandboxFailureTest === true;
    if (sandboxFailureTest && (process.env.VERCEL_ENV !== 'preview' || !process.env.XIDENT_SECRET_KEY?.startsWith('sk_test_'))) {
      return NextResponse.json({ error: 'Sandbox failure test is only available on Preview with an Xident test key' }, { status: 403 });
    }
    const callbackUrl = new URL('/api/xident/callback', request.url).toString();
    const providerUserId = sandboxFailureTest ? `${user.id}+fail` : user.id;
    const session = await createXidentVerification(providerUserId, callbackUrl);
    const { error: insertError } = await admin.from('xident_creator_verifications').insert({
      user_id: user.id,
      xident_session_id: session.token,
      xident_init_token: session.token,
      status: 'pending',
      provider_status: 'initialized',
      expires_at: session.expiresAt,
    });
    if (insertError) {
      console.error('Xident verification record insert failed', insertError);
      return NextResponse.json({ error: 'Could not save verification session' }, { status: 500 });
    }
    return NextResponse.json({ verifyUrl: session.verifyUrl });
  } catch (error) {
    console.error('Xident start failed', error);
    return NextResponse.json({ error: 'Could not start Creator verification' }, { status: 500 });
  }
}
