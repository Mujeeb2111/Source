import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';
import supabase from '../lib/supabase.js';
import { encrypt, decrypt, generateOtpCode } from '../lib/crypto.js';
import { sendOtpEmail } from '../lib/email.js';

// signInWithPassword stores the user JWT in the client's in-memory session,
// which would then be used for subsequent DB calls — corrupting the service-role
// singleton. Use a fresh throw-away client per login so the singleton stays clean.
function makeFreshClient() {
  return createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

const router = Router();

// POST /api/auth/signup
// Generates a 6-digit OTP, stores encrypted password, sends OTP to email.
router.post('/signup', async (req, res) => {
  try {
    const { email, password, confirmPassword } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const otp = generateOtpCode();
    const encryptedPassword = encrypt(password);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 min

    // Upsert pending verification (replaces any previous attempt for this email)
    const { error: upsertError } = await supabase
      .from('pending_verifications')
      .upsert(
        { email: email.toLowerCase(), encrypted_password: encryptedPassword, otp_code: otp, expires_at: expiresAt },
        { onConflict: 'email' }
      );

    if (upsertError) {
      console.error('signup upsert error:', JSON.stringify(upsertError));
      return res.status(500).json({ error: 'Failed to create verification record' });
    }

    await sendOtpEmail(email.toLowerCase(), otp);

    res.json({ message: 'Verification code sent to your email. It expires in 10 minutes.' });
  } catch (err) {
    console.error('signup error:', err);
    res.status(500).json({ error: 'Signup failed' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' });
    }

    // Admin check — server-side only against env vars, never hardcoded in frontend
    if (
      email.toLowerCase() === (process.env.ADMIN_EMAIL || '').toLowerCase() &&
      password === process.env.ADMIN_PASSWORD
    ) {
      const token = jwt.sign(
        { userId: 'admin', email: email.toLowerCase(), role: 'admin' },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );
      return res.json({ token, role: 'admin' });
    }

    // Regular Supabase user login — use a fresh client so the user JWT
    // returned by signInWithPassword never pollutes the service-role singleton.
    const authClient = makeFreshClient();
    const { data, error } = await authClient.auth.signInWithPassword({
      email: email.toLowerCase(),
      password,
    });

    if (error || !data.user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = jwt.sign(
      { userId: data.user.id, email: email.toLowerCase(), role: 'user' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({ token, role: 'user' });
  } catch (err) {
    console.error('login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

export default router;

// Named export so server.js can mount verify-otp at /api/verify-otp (not /api/auth/verify-otp)
export async function verifyOtpHandler(req, res) {
  try {
    const { email, code } = req.body;
    if (!email || !code) {
      return res.status(400).json({ error: 'email and code are required' });
    }

    const { data: pending, error: fetchError } = await supabase
      .from('pending_verifications')
      .select('*')
      .eq('email', email.toLowerCase())
      .single();

    if (fetchError || !pending) {
      return res.status(400).json({ error: 'No pending verification for this email' });
    }

    if (new Date(pending.expires_at) < new Date()) {
      return res.status(400).json({ error: 'Verification code has expired. Please sign up again.' });
    }

    if (pending.otp_code !== String(code).trim()) {
      return res.status(400).json({ error: 'Incorrect verification code' });
    }

    // Decrypt the password at the last possible moment
    let plainPassword;
    try {
      plainPassword = decrypt(pending.encrypted_password);
    } catch {
      return res.status(500).json({ error: 'Failed to process credentials' });
    }

    // Create the real Supabase Auth user
    const { data: authData, error: createError } = await supabase.auth.admin.createUser({
      email: email.toLowerCase(),
      password: plainPassword,
      email_confirm: true,
    });

    plainPassword = null; // clear ASAP

    if (createError || !authData || !authData.user) {
      return res.status(500).json({ error: createError?.message || 'Failed to create account' });
    }

    const userId = authData.user.id;

    // Create profile row — must succeed before wallet (FK dependency)
    const { error: profileErr } = await supabase
      .from('profiles')
      .insert({ id: userId, email: email.toLowerCase(), role: 'user' });

    if (profileErr) {
      console.error('verify-otp profile insert error:', JSON.stringify(profileErr));
      // Roll back auth user so the user can retry signup
      await supabase.auth.admin.deleteUser(userId);
      return res.status(500).json({ error: 'Failed to create user profile' });
    }

    // Create wallet with a generated virtual account number
    const virtualAccountNumber = '01' + Math.floor(Math.random() * 9000000000 + 1000000000).toString();
    const { error: walletErr } = await supabase.from('wallets').insert({
      user_id: userId,
      balance: 0,
      account_number: virtualAccountNumber,
      bank_name: 'Gigaplug Virtual Bank',
    });

    if (walletErr) {
      console.error('verify-otp wallet insert error:', JSON.stringify(walletErr));
      // Non-fatal: user can still log in; wallet can be recreated by admin
    }

    // Clean up pending record
    await supabase.from('pending_verifications').delete().eq('email', email.toLowerCase());

    const token = jwt.sign(
      { userId, email: email.toLowerCase(), role: 'user' },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({ token, role: 'user' });
  } catch (err) {
    console.error('verify-otp error:', err);
    res.status(500).json({ error: 'Verification failed' });
  }
}
