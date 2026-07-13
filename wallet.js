import { Router } from 'express';
import supabase from '../lib/supabase.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

// GET /api/wallet/balance
router.get('/balance', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('wallets')
      .select('balance, account_number, bank_name')
      .eq('user_id', req.user.userId)
      .single();

    if (error || !data) {
      return res.status(404).json({ error: 'Wallet not found' });
    }

    res.json({
      balance: parseFloat(data.balance),
      accountNumber: data.account_number,
      bankName: data.bank_name,
    });
  } catch (err) {
    console.error('balance error:', err);
    res.status(500).json({ error: 'Failed to fetch wallet balance' });
  }
});

// POST /api/wallet/deduct
// Used for data purchases. Deducts from wallet, calls ClubKonnect, records transaction.
router.post('/deduct', requireAuth, async (req, res) => {
  try {
    const { amount, service, details } = req.body;
    if (!amount || amount <= 0 || !service) {
      return res.status(400).json({ error: 'amount and service are required' });
    }

    const amountNum = parseFloat(amount);

    // Fetch wallet
    const { data: wallet, error: walletErr } = await supabase
      .from('wallets')
      .select('id, balance')
      .eq('user_id', req.user.userId)
      .single();

    if (walletErr || !wallet) return res.status(404).json({ error: 'Wallet not found' });
    if (parseFloat(wallet.balance) < amountNum) {
      return res.status(400).json({ error: 'Insufficient wallet balance' });
    }

    // For data purchases, call ClubKonnect before deducting
    let providerResult = null;
    if (service === 'data' && details) {
      providerResult = await purchaseDataBundle(details, amountNum);
      if (!providerResult.success) {
        return res.status(502).json({ error: providerResult.error || 'Data purchase failed with provider. Not charged.' });
      }
    }

    // Deduct wallet
    const newBalance = parseFloat(wallet.balance) - amountNum;
    const { error: updateErr } = await supabase
      .from('wallets')
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq('id', wallet.id);

    if (updateErr) {
      return res.status(500).json({ error: 'Failed to deduct from wallet' });
    }

    // Record transaction
    const reference = `GIG-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    await supabase.from('transactions').insert({
      user_id: req.user.userId,
      type: service === 'data' ? 'data_purchase' : 'otp_rental',
      amount: amountNum,
      profit: amountNum * 0.15, // approximate margin
      status: 'success',
      reference,
      service,
      details: { ...details, providerResult },
    });

    res.json({
      success: true,
      newBalance,
      reference,
      providerResult,
    });
  } catch (err) {
    console.error('deduct error:', err);
    res.status(500).json({ error: 'Deduction failed' });
  }
});

// POST /api/wallet/fund — ADMIN ONLY
// Manual wallet credit. Real credits from payments come only via the webhook.
router.post('/fund', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { userId, amount, note } = req.body;
    if (!userId || !amount || amount <= 0) {
      return res.status(400).json({ error: 'userId and a positive amount are required' });
    }

    const amountNum = parseFloat(amount);

    const { data: wallet, error: walletErr } = await supabase
      .from('wallets')
      .select('id, balance')
      .eq('user_id', userId)
      .single();

    if (walletErr || !wallet) return res.status(404).json({ error: 'Wallet not found for that user' });

    const newBalance = parseFloat(wallet.balance) + amountNum;
    await supabase
      .from('wallets')
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq('id', wallet.id);

    const reference = `ADMIN-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    await supabase.from('transactions').insert({
      user_id: userId,
      type: 'fund',
      amount: amountNum,
      profit: 0,
      status: 'success',
      reference,
      service: 'manual_admin',
      details: { note: note || 'Manual admin credit', adminEmail: req.user.email },
    });

    res.json({ success: true, newBalance, reference });
  } catch (err) {
    console.error('fund error:', err);
    res.status(500).json({ error: 'Funding failed' });
  }
});

// ── ClubKonnect data purchase helper ──────────────────────────────────────────
async function purchaseDataBundle(details, amount) {
  const { phone, planCode, network } = details;
  if (!phone || !planCode || !network) {
    return { success: false, error: 'Missing phone, planCode, or network in purchase details' };
  }

  const userId = process.env.CLUBKONNECT_USERID;
  const apiKey = process.env.CLUBKONNECT_API_KEY;

  if (!userId || !apiKey) {
    return { success: false, error: 'Data provider not configured' };
  }

  try {
    const url = new URL('https://www.clubkonnect.com/api/v1/data');
    url.searchParams.set('UserID', userId);
    url.searchParams.set('APIKey', apiKey);
    url.searchParams.set('MobileNumber', phone);
    url.searchParams.set('NetworkID', network);
    url.searchParams.set('DataPlan', planCode);

    const resp = await fetch(url.toString());
    if (!resp.ok) {
      return { success: false, error: `Provider HTTP ${resp.status}` };
    }

    const json = await resp.json();

    // ClubKonnect returns status == '200' or similar on success
    if (json.status === '200' || json.Status === 'Successful' || json.success) {
      return { success: true, reference: json.Reference || json.TransactionID };
    }
    return { success: false, error: json.message || json.Message || 'Provider rejected the request' };
  } catch (err) {
    console.error('ClubKonnect fetch error:', err);
    return { success: false, error: 'Failed to reach data provider' };
  }
}

export default router;
