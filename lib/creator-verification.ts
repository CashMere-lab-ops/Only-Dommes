import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Server-side gate for Creator publishing and live-host actions.
 * AgeGO is required for every account; Xident approval is an additional
 * identity check for Creators. Never trust client/dashboard state.
 */
export async function getCreatorVerificationGate(admin: SupabaseClient, userId: string) {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('account_type, age_verified_at')
    .eq('id', userId)
    .maybeSingle();

  if (profileError || !profile) {
    return { allowed: false as const, status: 500, code: 'PROFILE_UNAVAILABLE', error: 'Could not verify Creator account' };
  }
  if (profile.account_type !== 'creator') {
    return { allowed: false as const, status: 403, code: 'CREATOR_REQUIRED', error: 'Creator account required' };
  }
  if (!profile.age_verified_at) {
    return { allowed: false as const, status: 403, code: 'AGE_VERIFICATION_REQUIRED', error: 'Complete AgeGO age verification first' };
  }

  const { data: verification, error: verificationError } = await admin
    .from('xident_creator_verifications')
    .select('status')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (verificationError) {
    return { allowed: false as const, status: 500, code: 'IDENTITY_STATUS_UNAVAILABLE', error: 'Could not check Creator identity verification' };
  }
  if (verification?.status !== 'approved') {
    return { allowed: false as const, status: 403, code: 'XIDENT_VERIFICATION_REQUIRED', error: 'Complete Xident Creator identity verification before using Creator features' };
  }
  return { allowed: true as const };
}
