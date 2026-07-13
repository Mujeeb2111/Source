import { Router } from 'express';
import supabase from '../lib/supabase.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

// All admin routes require both auth and admin role
router.use(requireAuth, requireAdmin);

// GET /api/admin/users — list all users with balance and status
router.get('/users', async (_req, res) => {
  try {
    const { data: profiles, error } = await supabase
      .from('profiles')
      .select('id, email, role, created_at')
      .order('created_at', { ascending: false });

    if (error) return res.status(500).json({ error: 'Failed to fetch users' });

    // Fetch wallets for all users
    const userIds = profiles.map(p => p.id);
    const { data: wallets } = await supabase
      .from('wallets')
      .select('user_id, balance, account_number, bank_name')
      .in('user_id', userIds);

    const walletMap = Object.fromEntries((wallets || []).map(w => [w.user_id, w]));

    const users = profiles.map(p => ({
      id: p.id,
      email: p.email,
      role: p.role,
      createdAt: p.created_at,
      balance: parseFloat(walletMap[p.id]?.balance ?? 0),
      accountNumber: walletMap[p.id]?.account_number,
      bankName: walletMap[p.id]?.bank_name,
    }));

    res.json({ users });
  } catch (err) {
    console.error('admin/users error:', err);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// GET /api/admin/transactions — all transactions with profit calculations
router.get('/transactions', async (req, res) => {
  try {
    const { limit = 100, offset = 0 } = req.query;

    const { data, error, count } = await supabase
      .from('transactions')
      .select('*, profiles(email)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

    if (error) return res.status(500).json({ error: 'Failed to fetch transactions' });

    const transactions = (data || []).map(t => ({
      id: t.id,
      userEmail: t.profiles?.email,
      type: t.type,
      amount: parseFloat(t.amount),
      profit: parseFloat(t.profit || 0),
      status: t.status,
      reference: t.reference,
      service: t.service,
      details: t.details,
      createdAt: t.created_at,
    }));

    res.json({ transactions, total: count });
  } catch (err) {
    console.error('admin/transactions error:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

// GET /api/admin/stats — aggregate revenue, user count, profit
router.get('/stats', async (_req, res) => {
  try {
    const [usersResult, txResult, walletResult] = await Promise.all([
      supabase.from('profiles').select('id', { count: 'exact', head: true }),
      supabase.from('transactions').select('amount, profit, type, status'),
      supabase.from('wallets').select('balance'),
    ]);

    const totalUsers = usersResult.count || 0;
    const transactions = txResult.data || [];
    const wallets = walletResult.data || [];

    const successTx = transactions.filter(t => t.status === 'success');
    const totalRevenue = successTx.reduce((sum, t) => sum + parseFloat(t.amount), 0);
    const totalProfit = successTx.reduce((sum, t) => sum + parseFloat(t.profit || 0), 0);
    const totalFunded = successTx.filter(t => t.type === 'fund').reduce((sum, t) => sum + parseFloat(t.amount), 0);
    const totalWalletBalance = wallets.reduce((sum, w) => sum + parseFloat(w.balance), 0);

    res.json({
      totalUsers,
      totalTransactions: transactions.length,
      totalRevenue: parseFloat(totalRevenue.toFixed(2)),
      totalProfit: parseFloat(totalProfit.toFixed(2)),
      totalFunded: parseFloat(totalFunded.toFixed(2)),
      totalWalletBalance: parseFloat(totalWalletBalance.toFixed(2)),
    });
  } catch (err) {
    console.error('admin/stats error:', err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// PUT /api/admin/pricing-tiers — update pricing tiers
router.put('/pricing-tiers', async (req, res) => {
  try {
    const { tiers } = req.body;
    if (!Array.isArray(tiers) || tiers.length === 0) {
      return res.status(400).json({ error: 'tiers array is required' });
    }

    const updates = await Promise.all(
      tiers.map(async (tier) => {
        const { id, name, markup_percent, description } = tier;
        if (!id) return null;

        const { data, error } = await supabase
          .from('pricing_tiers')
          .update({
            ...(name && { name }),
            ...(markup_percent !== undefined && { markup_percent: parseFloat(markup_percent) }),
            ...(description !== undefined && { description }),
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .select()
          .single();

        return error ? null : data;
      })
    );

    const updated = updates.filter(Boolean);
    res.json({ updated, count: updated.length });
  } catch (err) {
    console.error('admin/pricing-tiers error:', err);
    res.status(500).json({ error: 'Failed to update pricing tiers' });
  }
});

export default router;
