import crypto from 'crypto';
import supabase from '../lib/supabase.js';

/**
 * SquadCo webhook handler.
 * Exported as a plain async function so server.js can mount it with
 * express.raw() BEFORE any express.json() middleware runs.
 * Raw body (Buffer) is required for HMAC-SHA512 signature verification.
 */
export async function squadcoWebhookHandler(req, res) {
  try {
    const rawBody = req.body; // Buffer — set by express.raw() in server.js
    const signature = (req.headers['x-squadco-signature'] || req.headers['x-squad-encrypted-body'] || '').toLowerCase();
    const secret = process.env.SQUADCO_SECRET_KEY;

    if (!secret) {
      console.error('SQUADCO_SECRET_KEY not configured');
      return res.status(500).json({ error: 'Webhook not configured' });
    }

    if (!signature) {
      console.warn('SquadCo webhook: missing signature header');
      return res.status(401).json({ error: 'Missing signature header' });
    }

    // Compute expected HMAC-SHA512 using the raw request body bytes
    const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex').toLowerCase();

    // Constant-time comparison to prevent timing attacks
    const expectedBuf = Buffer.from(expected, 'utf8');
    const sigBuf = Buffer.from(signature.padEnd(expected.length, '\0'), 'utf8');
    const valid = expectedBuf.length === Buffer.from(signature, 'utf8').length &&
                  crypto.timingSafeEqual(expectedBuf, Buffer.from(signature, 'utf8'));

    if (!valid) {
      console.warn('SquadCo webhook: invalid signature — payload rejected');
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }

    // Normalise event name across SquadCo API versions
    const event = payload.Event || payload.event || '';
    if (!['charge_successful', 'payment.success', 'CHARGE_SUCCESSFUL'].includes(event)) {
      return res.status(200).json({ received: true, ignored: event });
    }

    const body = payload.Body || payload.body || payload;
    const reference = payload.TransactionRef || body.transaction_ref || body.reference || '';
    const amountRaw = body.amount ?? payload.amount ?? 0;
    // SquadCo sends amount in kobo (smallest unit); convert to NGN
    const amountNGN = parseFloat(amountRaw) / 100;
    const customerEmail = (body.email || payload.email || '').toLowerCase();

    if (!reference) return res.status(400).json({ error: 'Missing transaction reference' });
    if (amountNGN <= 0) return res.status(400).json({ error: 'Invalid payment amount' });
    if (!customerEmail) return res.status(400).json({ error: 'Missing customer email' });

    // Idempotency — prevent double-crediting on retried webhook deliveries
    const { data: existingTx } = await supabase
      .from('transactions')
      .select('id')
      .eq('reference', reference)
      .maybeSingle();

    if (existingTx) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    // Look up user profile by email
    const { data: profile } = await supabase
      .from('profiles')
      .select('id')
      .eq('email', customerEmail)
      .maybeSingle();

    if (!profile) {
      console.error(`Webhook: no profile found for ${customerEmail}`);
      return res.status(200).json({ received: true, warning: 'User not found' });
    }

    // Credit the wallet
    const { data: wallet } = await supabase
      .from('wallets')
      .select('id, balance')
      .eq('user_id', profile.id)
      .maybeSingle();

    if (!wallet) {
      console.error(`Webhook: no wallet for user ${profile.id}`);
      return res.status(200).json({ received: true, warning: 'Wallet not found' });
    }

    const newBalance = parseFloat(wallet.balance) + amountNGN;

    await supabase
      .from('wallets')
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq('id', wallet.id);

    await supabase.from('transactions').insert({
      user_id: profile.id,
      type: 'fund',
      amount: amountNGN,
      profit: 0,
      status: 'success',
      reference,
      service: 'squadco_payment',
      details: { event, customerEmail, rawAmountKobo: amountRaw },
    });

    res.status(200).json({ received: true });
  } catch (err) {
    console.error('squadco webhook error:', err);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
}
