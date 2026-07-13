import { Router } from 'express';

const router = Router();

// Simple in-memory cache: { plans: [], fetchedAt: timestamp }
let cache = { plans: [], fetchedAt: 0 };
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// GET /api/data-plans
router.get('/', async (req, res) => {
  try {
    const now = Date.now();
    if (cache.plans.length > 0 && now - cache.fetchedAt < CACHE_TTL_MS) {
      return res.json({ plans: cache.plans, cached: true });
    }

    const userId = process.env.CLUBKONNECT_USERID;
    const apiKey = process.env.CLUBKONNECT_API_KEY;

    if (!userId || !apiKey) {
      // Return hardcoded sample plans for local dev when keys not configured
      return res.json({ plans: getSamplePlans(), cached: false, demo: true });
    }

    const networks = ['MTN', 'GLO', 'AIRTEL', '9MOBILE'];
    const networkIds = { MTN: '1', GLO: '2', AIRTEL: '3', '9MOBILE': '4' };
    const allPlans = [];

    await Promise.all(
      networks.map(async (network) => {
        try {
          const url = new URL('https://www.clubkonnect.com/api/v1/data-plans');
          url.searchParams.set('UserID', userId);
          url.searchParams.set('APIKey', apiKey);
          url.searchParams.set('networkid', networkIds[network]);

          const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
          if (!resp.ok) return;

          const json = await resp.json();
          const plans = Array.isArray(json) ? json : json.data || json.plans || [];

          plans.forEach(plan => {
            const cost = parseFloat(plan.Amount || plan.price || plan.Cost || 0);
            const markup = cost * 0.20; // 20% flat markup
            allPlans.push({
              id: plan.PlanID || plan.id || plan.DataPlan,
              network,
              planCode: plan.PlanID || plan.DataPlan || plan.id,
              name: plan.DataPlan || plan.name || plan.PlanName,
              size: plan.DataSize || plan.size,
              validity: plan.Validity || plan.validity,
              costPrice: cost,
              price: parseFloat((cost + markup).toFixed(2)),
            });
          });
        } catch (networkErr) {
          console.error(`ClubKonnect fetch failed for ${network}:`, networkErr.message);
        }
      })
    );

    if (allPlans.length > 0) {
      cache = { plans: allPlans, fetchedAt: Date.now() };
      return res.json({ plans: allPlans, cached: false });
    }

    // All network fetches failed — return sample plans as fallback
    return res.json({ plans: getSamplePlans(), cached: false, demo: true });
  } catch (err) {
    console.error('data-plans error:', err);
    res.status(500).json({ error: 'Failed to fetch data plans' });
  }
});

function getSamplePlans() {
  return [
    { id: 'mtn-1gb-30d', network: 'MTN', planCode: 'mtn-1gb-30d', name: '1GB - 30 Days', size: '1GB', validity: '30 Days', costPrice: 300, price: 360 },
    { id: 'mtn-2gb-30d', network: 'MTN', planCode: 'mtn-2gb-30d', name: '2GB - 30 Days', size: '2GB', validity: '30 Days', costPrice: 550, price: 660 },
    { id: 'mtn-5gb-30d', network: 'MTN', planCode: 'mtn-5gb-30d', name: '5GB - 30 Days', size: '5GB', validity: '30 Days', costPrice: 1200, price: 1440 },
    { id: 'mtn-10gb-30d', network: 'MTN', planCode: 'mtn-10gb-30d', name: '10GB - 30 Days', size: '10GB', validity: '30 Days', costPrice: 2200, price: 2640 },
    { id: 'glo-1gb-30d', network: 'GLO', planCode: 'glo-1gb-30d', name: '1GB - 30 Days', size: '1GB', validity: '30 Days', costPrice: 280, price: 336 },
    { id: 'glo-2gb-30d', network: 'GLO', planCode: 'glo-2gb-30d', name: '2GB - 30 Days', size: '2GB', validity: '30 Days', costPrice: 500, price: 600 },
    { id: 'glo-5gb-30d', network: 'GLO', planCode: 'glo-5gb-30d', name: '5GB - 30 Days', size: '5GB', validity: '30 Days', costPrice: 1100, price: 1320 },
    { id: 'airtel-1gb-30d', network: 'AIRTEL', planCode: 'airtel-1gb-30d', name: '1GB - 30 Days', size: '1GB', validity: '30 Days', costPrice: 300, price: 360 },
    { id: 'airtel-5gb-30d', network: 'AIRTEL', planCode: 'airtel-5gb-30d', name: '5GB - 30 Days', size: '5GB', validity: '30 Days', costPrice: 1200, price: 1440 },
    { id: '9mobile-1gb-30d', network: '9MOBILE', planCode: '9mobile-1gb-30d', name: '1GB - 30 Days', size: '1GB', validity: '30 Days', costPrice: 290, price: 348 },
  ];
}

export default router;
