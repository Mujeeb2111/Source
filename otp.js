import { Router } from 'express';
import supabase from '../lib/supabase.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

// Hardcoded fallback countries if 5sim is unreachable
const FALLBACK_COUNTRIES = {
  russia: { name: 'Russia', iso: 'ru', prefix: '+7' },
  ukraine: { name: 'Ukraine', iso: 'ua', prefix: '+380' },
  philippines: { name: 'Philippines', iso: 'ph', prefix: '+63' },
  indonesia: { name: 'Indonesia', iso: 'id', prefix: '+62' },
  india: { name: 'India', iso: 'in', prefix: '+91' },
  usa: { name: 'USA', iso: 'us', prefix: '+1' },
  england: { name: 'England', iso: 'gb', prefix: '+44' },
  nigeria: { name: 'Nigeria', iso: 'ng', prefix: '+234' },
};

const FALLBACK_APPS = ['google', 'telegram', 'whatsapp', 'facebook', 'instagram', 'twitter', 'tiktok', 'uber'];

// GET /api/otp-countries
router.get('/otp-countries', async (_req, res) => {
  try {
    const apiKey = process.env['5SIM_API_KEY'];
    if (!apiKey) {
      return res.json({ countries: FALLBACK_COUNTRIES, fallback: true });
    }

    const resp = await fetch('https://5sim.net/v1/guest/countries', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) {
      return res.json({ countries: FALLBACK_COUNTRIES, fallback: true });
    }

    const data = await resp.json();
    res.json({ countries: data, fallback: false });
  } catch {
    res.json({ countries: FALLBACK_COUNTRIES, fallback: true });
  }
});

// GET /api/otp-apps
router.get('/otp-apps', async (req, res) => {
  try {
    const { country = 'russia' } = req.query;
    const apiKey = process.env['5SIM_API_KEY'];

    if (!apiKey) {
      return res.json({ apps: FALLBACK_APPS, fallback: true });
    }

    const resp = await fetch(`https://5sim.net/v1/guest/products/${encodeURIComponent(country)}/any`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) {
      return res.json({ apps: FALLBACK_APPS, fallback: true });
    }

    const data = await resp.json();
    const apps = Object.keys(data);
    res.json({ apps, products: data, fallback: false });
  } catch {
    res.json({ apps: FALLBACK_APPS, fallback: true });
  }
});

// GET /api/otp-pricing-tiers
router.get('/otp-pricing-tiers', async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from('pricing_tiers')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) return res.status(500).json({ error: 'Failed to fetch pricing tiers' });
    res.json({ tiers: data });
  } catch (err) {
    console.error('pricing-tiers error:', err);
    res.status(500).json({ error: 'Failed to fetch pricing tiers' });
  }
});

// POST /api/otp/rent
// Rents a number from 5sim, deducts wallet, returns { number, orderId, code: null, expiresAt }
router.post('/otp/rent', requireAuth, async (req, res) => {
  try {
    const { country, app } = req.body;
    if (!country || !app) {
      return res.status(400).json({ error: 'country and app are required' });
    }

    const apiKey = process.env['5SIM_API_KEY'];
    if (!apiKey) {
      return res.status(503).json({ error: 'OTP rental service not configured' });
    }

    // Fetch price from 5sim before renting
    let price = 0;
    try {
      const priceResp = await fetch(
        `https://5sim.net/v1/guest/products/${encodeURIComponent(country)}/any`,
        { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }
      );
      if (priceResp.ok) {
        const priceData = await priceResp.json();
        const product = priceData[app];
        if (product) price = parseFloat(product.Price || product.price || 0);
      }
    } catch { /* ignore — will catch actual cost from rental response */ }

    // Fetch wallet and check balance
    const { data: wallet, error: walletErr } = await supabase
      .from('wallets')
      .select('id, balance')
      .eq('user_id', req.user.userId)
      .single();

    if (walletErr || !wallet) return res.status(404).json({ error: 'Wallet not found' });

    // Apply markup from first pricing tier (or 20% default)
    const { data: tiers } = await supabase.from('pricing_tiers').select('markup_percent').limit(1).single();
    const markupPct = tiers ? parseFloat(tiers.markup_percent) : 20;
    const finalPrice = price > 0 ? parseFloat((price * (1 + markupPct / 100)).toFixed(2)) : 50; // ₦50 floor

    if (parseFloat(wallet.balance) < finalPrice) {
      return res.status(400).json({ error: `Insufficient balance. Required: ₦${finalPrice}` });
    }

    // Rent the number — if this fails, do NOT charge the user
    const rentResp = await fetch(
      `https://5sim.net/v1/user/buy/activation/${encodeURIComponent(country)}/any/${encodeURIComponent(app)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!rentResp.ok) {
      const errText = await rentResp.text().catch(() => rentResp.status.toString());
      // Do NOT charge — real provider call failed
      return res.status(502).json({ error: `OTP provider error: ${errText}. You were not charged.` });
    }

    const rentData = await rentResp.json();

    // Validate the response contains a real number and order id
    if (!rentData.phone || !rentData.id) {
      return res.status(502).json({ error: 'OTP provider returned an invalid response. You were not charged.' });
    }

    // Now deduct wallet (provider call succeeded)
    const newBalance = parseFloat(wallet.balance) - finalPrice;
    await supabase
      .from('wallets')
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq('id', wallet.id);

    // Record OTP rental
    const { data: rental } = await supabase
      .from('otp_rentals')
      .insert({
        user_id: req.user.userId,
        country,
        app,
        price: finalPrice,
        number: rentData.phone,
        code: null, // code is null until SMS arrives
        provider_order_id: String(rentData.id),
        expires_at: rentData.expires || null,
        status: 'pending',
      })
      .select()
      .single();

    // Record transaction
    const reference = `OTP-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    await supabase.from('transactions').insert({
      user_id: req.user.userId,
      type: 'otp_rental',
      amount: finalPrice,
      profit: parseFloat((finalPrice - price).toFixed(2)),
      status: 'success',
      reference,
      service: '5sim',
      details: { country, app, phone: rentData.phone, orderId: rentData.id },
    });

    res.json({
      number: rentData.phone,
      orderId: String(rentData.id),
      rentalId: rental?.id,
      code: null,   // code is ALWAYS null at this stage — SMS hasn't arrived
      expiresAt: rentData.expires || null,
      newBalance,
    });
  } catch (err) {
    console.error('otp/rent error:', err);
    res.status(500).json({ error: 'OTP rental failed' });
  }
});

// GET /api/otp/check/:orderId
// Polls 5sim for the received SMS code. Frontend must call this repeatedly after renting.
router.get('/otp/check/:orderId', requireAuth, async (req, res) => {
  try {
    const { orderId } = req.params;
    const apiKey = process.env['5SIM_API_KEY'];

    if (!apiKey) {
      return res.status(503).json({ error: 'OTP service not configured' });
    }

    const checkResp = await fetch(
      `https://5sim.net/v1/user/check/${encodeURIComponent(orderId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!checkResp.ok) {
      return res.status(502).json({ error: `Provider check failed: ${checkResp.status}` });
    }

    const data = await checkResp.json();
    const sms = Array.isArray(data.sms) ? data.sms : [];
    const latestSms = sms.length > 0 ? sms[sms.length - 1] : null;
    const code = latestSms?.code || null;

    // Update our local record if code arrived
    if (code) {
      await supabase
        .from('otp_rentals')
        .update({ code, status: 'received' })
        .eq('provider_order_id', orderId)
        .eq('user_id', req.user.userId);
    }

    // Check expiry from our local record too
    const { data: rental } = await supabase
      .from('otp_rentals')
      .select('status, expires_at, number')
      .eq('provider_order_id', orderId)
      .eq('user_id', req.user.userId)
      .maybeSingle();

    res.json({
      orderId,
      status: data.status || rental?.status || 'pending',
      code,  // null until SMS arrives — frontend must keep polling
      phone: data.phone || rental?.number,
      expiresAt: data.expires || rental?.expires_at,
      smsCount: sms.length,
    });
  } catch (err) {
    console.error('otp/check error:', err);
    res.status(500).json({ error: 'Failed to check OTP status' });
  }
});

export default router;
