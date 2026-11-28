import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next') || '/';

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=auth`);
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        },
      },
    }
  );

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    return NextResponse.redirect(`${origin}/login?error=auth`);
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('account_type, username, account_type_selected_at')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError) {
      console.error('Could not load profile after email confirmation', profileError);
      return NextResponse.redirect(`${origin}/login?error=profile_setup`);
    }

    const meta = user.user_metadata || {};
    const metaType = meta.account_type === 'creator' || meta.account_type === 'sub'
      ? meta.account_type
      : null;
    const metaName = typeof meta.username === 'string' ? meta.username : null;

    // The database trigger may create a default Fan profile. Complete the
    // user's chosen account type through the guarded RPC instead of a direct
    // table update that can be rejected by RLS.
    if (!profile?.account_type_selected_at && metaType && metaName) {
      const creatorConfirmed = metaType === 'creator' && meta.creator_confirmed === true;

      if (metaType === 'creator' && !creatorConfirmed) {
        return NextResponse.redirect(`${origin}/setup?type=creator&confirm_creator=1`);
      }

      const { error: setupError } = await supabase.rpc('complete_profile_setup', {
        p_username: metaName,
        p_account_type: metaType,
        p_age_confirmed: meta.age_confirmed === true,
        p_terms_accepted: Boolean(meta.terms_accepted_at),
        p_creator_confirmed: creatorConfirmed,
      });

      if (setupError) {
        console.error('Profile setup RPC failed after email confirmation', setupError);
        return NextResponse.redirect(`${origin}/setup?type=${metaType}&profile_setup=retry`);
      }
    } else if (!profile?.account_type) {
      return NextResponse.redirect(`${origin}/onboarding`);
    }
  }

  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/';
  return NextResponse.redirect(`${origin}${safeNext}`);
}
