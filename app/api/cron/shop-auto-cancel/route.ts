import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Uncollected InPost parcels must not be auto-cancelled or refunded at the
 * collection deadline. The parcel must first be returned and receipt by the
 * seller confirmed by carrier tracking.
 *
 * This job is intentionally paused until authenticated Sendcloud/InPost
 * tracking events and the return-received financial workflow are implemented.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;

  // Fail closed: require a configured secret and an exact bearer token.
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    processed: 0,
    paused: true,
    message:
      'Automatic uncollected-order cancellation is paused until carrier-confirmed return receipt is implemented.',
  });
}
