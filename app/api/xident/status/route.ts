import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const match = (request.headers.get('authorization') || '').match(/^Bearer\\s+(.+)$/i);
  if (!match) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return NextResponse.json({ error: 'Verification status unavailable' }, { status: 503 });

  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: { user }, error } = await admin.auth.getUser(match[1]);
  if (error || !user) return NextResponse.json({ error: 'Invalid session' }, { status: 401 });

  const { data: profile, error: profileError } = await admin.from('profiles')
    .select('account_type, age_verified_at').eq('id', user.id).maybeSingle();
  if (profileError || !profile) return NextResponse.json({ error: 'Could not load account' }, { status: 500 });
  if (profile.account_type !== 'creator') return NextResponse.json({ error: 'Creator account required' }, { status: 403 });

  const { data: verification, error: verificationError } = await admin.from('xident_creator_verifications')
    .select('status,provider_status,created_at,updated_at,completed_at')
    .eq('user_id', user.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (verificationError) return NextResponse.json({ error: 'Could not load verification status' }, { status: 500 });

  return NextResponse.json({
    ageVerified: Boolean(profile.age_verified_at),
    verification: verification || null,
  });
}
