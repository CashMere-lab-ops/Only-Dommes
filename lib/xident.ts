import { createHmac, timingSafeEqual } from 'node:crypto';

const XIDENT_API = 'https://api.xident.io';

export type XidentResult = {
  token?: string;
  status?: string;
  verified?: boolean;
  external_user_id?: string;
  externalUserId?: string;
  createdAt?: string;
  completedAt?: string | null;
  completed_at?: string | null;
  expiresAt?: string | null;
  expires_at?: string | null;
  reason?: string;
};

function secretKey() {
  const key = process.env.XIDENT_SECRET_KEY;
  if (!key) throw new Error('Xident is not configured');
  return key;
}

async function xidentRequest(path: string, init?: RequestInit) {
  const response = await fetch(`${XIDENT_API}${path}`, {
    ...init,
    headers: {
      'X-API-Key': secretKey(),
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || payload?.error || 'Xident request failed';
    throw new Error(typeof message === 'string' ? message : 'Xident request failed');
  }
  return payload?.data ?? payload;
}

export async function createXidentVerification(userId: string, callbackUrl: string) {
  const result = await xidentRequest('/verify/v1/init', {
    method: 'POST',
    body: JSON.stringify({
      user_id: userId,
      purpose: 'id_verification',
      verification_mode: 'document',
      callback_url: callbackUrl,
    }),
  });
  const token = result?.token;
  const verifyUrl = result?.verify_url || result?.verifyUrl;
  if (typeof token !== 'string' || !token.startsWith('xit_') ||
      typeof verifyUrl !== 'string' || !verifyUrl.startsWith('https://')) {
    throw new Error('Xident returned an invalid verification session');
  }
  return { token, verifyUrl, expiresAt: result?.expires_at || result?.expiresAt || null };
}

export async function getXidentResult(token: string): Promise<XidentResult> {
  if (!/^xtk_[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid Xident result token');
  return await xidentRequest(`/verify/v1/result/${encodeURIComponent(token)}`);
}

export function verifyXidentWebhook(rawBody: string, signature: string, secret: string) {
  const parts = Object.fromEntries(signature.split(',').map((part) => {
    const index = part.indexOf('=');
    return index < 0 ? [part, ''] : [part.slice(0, index), part.slice(index + 1)];
  }));
  const timestamp = parts.t;
  const supplied = parts.v1;
  if (!timestamp || !/^\d+$/.test(timestamp) || !supplied || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest();
  const actual = Buffer.from(supplied, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function mapXidentStatus(result: XidentResult) {
  const status = String(result.status || '').toLowerCase();
  if (result.verified === true) return 'approved';
  if (['failed', 'rejected'].includes(status)) return 'rejected';
  if (status === 'canceled' || status === 'cancelled') return 'canceled';
  if (status === 'expired') return 'expired';
  return 'pending';
}
