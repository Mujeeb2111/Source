/**
 * Gigaplug live end-to-end test suite.
 * Run from the gigaplug/ directory: node test-live.mjs
 */
import 'dotenv/config';

const BASE = 'http://localhost:5000';
const TEST_EMAIL = `testuser_${Date.now()}@gigaplug-test.invalid`;
const TEST_PASS  = 'LiveTest@9921';

let passed = 0, failed = 0;

function ok(label, cond, detail = '') {
  if (cond) { console.log(`  ✅ ${label}`); passed++; }
  else       { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failed++; }
}

async function api(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json;
  try { json = await res.json(); } catch { json = {}; }
  return { status: res.status, json };
}

// ── 1. Health ────────────────────────────────────────────────
console.log('\n── 1. Health');
{
  const { status, json } = await api('GET', '/api/healthz');
  ok('GET /api/healthz → 200', status === 200, `status=${status}`);
  ok('body.status = "ok"', json.status === 'ok', JSON.stringify(json));
}

// ── 2. Public endpoints ──────────────────────────────────────
console.log('\n── 2. Public endpoints');
{
  const { status, json } = await api('GET', '/api/data-plans');
  ok('GET /api/data-plans → 200', status === 200, `status=${status}`);
  ok('Returns plans array', Array.isArray(json.plans) && json.plans.length > 0,
     `count=${json.plans?.length}`);
  if (json.plans?.length) {
    const p = json.plans[0];
    console.log(`     First plan: ${p.network} ${p.name} @ ₦${p.price} (cost ₦${p.costPrice})`);
    ok('Plans have price > costPrice', json.plans.every(p => p.price >= p.costPrice));
  }

  const { status: cs, json: cj } = await api('GET', '/api/otp-countries');
  ok('GET /api/otp-countries → 200', cs === 200, `status=${cs}`);
  const countries = cj.countries ?? cj;
  ok('Returns countries object', typeof countries === 'object' && Object.keys(countries).length > 0,
     `count=${Object.keys(countries).length}`);
  console.log(`     Sample countries: ${Object.keys(countries).slice(0,5).join(', ')}`);

  const { status: as, json: aj } = await api('GET', '/api/otp-apps');
  ok('GET /api/otp-apps → 200', as === 200, `status=${as}`);
  const apps = aj.apps ?? aj;
  console.log(`     Sample apps: ${Object.keys(apps ?? {}).slice(0,5).join(', ')}`);
}

// ── 3. Auth: signup flow ─────────────────────────────────────
console.log('\n── 3. Auth — signup → OTP verify → login');
let userToken = null;
{
  // Bad signup (missing fields)
  const { status: bs } = await api('POST', '/api/auth/signup', { email: 'bad' });
  ok('Incomplete signup → 400', bs === 400, `status=${bs}`);

  // Password mismatch
  const { status: ms } = await api('POST', '/api/auth/signup',
    { email: TEST_EMAIL, password: TEST_PASS, confirmPassword: 'wrong' });
  ok('Password mismatch → 400', ms === 400, `status=${ms}`);

  // Good signup — creates pending_verifications row + sends OTP
  const { status, json } = await api('POST', '/api/auth/signup',
    { email: TEST_EMAIL, password: TEST_PASS, confirmPassword: TEST_PASS });
  ok('Valid signup → 200', status === 200, `${status} ${JSON.stringify(json)}`);
  ok('Signup returns message', typeof json.message === 'string', JSON.stringify(json));

  if (status === 200) {
    // Peek at the OTP via Supabase service-role client
    const { createClient } = await import('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY,
      { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: row } = await sb
      .from('pending_verifications')
      .select('otp_code')
      .eq('email', TEST_EMAIL)
      .single();

    ok('OTP row written to DB', !!row?.otp_code, JSON.stringify(row));

    if (row?.otp_code) {
      console.log(`     OTP (intercepted for test): ${row.otp_code}`);

      // Wrong OTP
      const { status: ws } = await api('POST', '/api/verify-otp',
        { email: TEST_EMAIL, code: '000000' });
      ok('Wrong OTP → 400', ws === 400, `status=${ws}`);

      // Correct OTP
      const { status: vs, json: vj } = await api('POST', '/api/verify-otp',
        { email: TEST_EMAIL, code: row.otp_code });
      ok('Correct OTP → 201 Created', vs === 201, `${vs} ${JSON.stringify(vj)}`);
      ok('Verify returns JWT', typeof vj.token === 'string', JSON.stringify(vj));
      userToken = vj.token;
    }
  }
}

// ── 4. Login ─────────────────────────────────────────────────
console.log('\n── 4. Login');
{
  const { status: ws, json: wj } = await api('POST', '/api/auth/login',
    { email: TEST_EMAIL, password: 'wrongpassword' });
  ok('Wrong password → 401', ws === 401, `${ws} ${JSON.stringify(wj)}`);

  if (userToken) {
    // Already have token from OTP verify; also test that login works for existing user
    const { status, json } = await api('POST', '/api/auth/login',
      { email: TEST_EMAIL, password: TEST_PASS });
    ok('Correct login → 200', status === 200, `${status} ${JSON.stringify(json)}`);
    ok('Login returns JWT', typeof json.token === 'string', JSON.stringify(json));
    if (json.token) userToken = json.token; // refresh
  }
}

// ── 5. Admin login ───────────────────────────────────────────
console.log('\n── 5. Admin login');
let adminToken = null;
{
  const { status, json } = await api('POST', '/api/auth/login',
    { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  ok('Admin login → 200', status === 200, `${status} ${JSON.stringify(json)}`);
  ok('Admin token has role=admin', json.role === 'admin', JSON.stringify(json));
  adminToken = json.token ?? null;
}

// ── 6. Wallet ────────────────────────────────────────────────
console.log('\n── 6. Wallet');
{
  // No token
  const { status: ns } = await api('GET', '/api/wallet/balance');
  ok('Balance without token → 401', ns === 401, `status=${ns}`);

  if (userToken) {
    const { status, json } = await api('GET', '/api/wallet/balance', null, userToken);
    ok('Balance with token → 200', status === 200, `${status} ${JSON.stringify(json)}`);
    ok('Balance is a number', typeof json.balance === 'number', JSON.stringify(json));
    console.log(`     Wallet balance: ₦${json.balance}`);
  }

  // Regular user cannot fund wallet
  if (userToken) {
    const { status } = await api('POST', '/api/wallet/fund',
      { userId: 'any', amount: 9999 }, userToken);
    ok('User cannot fund wallet → 403', status === 403, `status=${status}`);
  }

  // Admin can call fund (will fail gracefully without a real userId)
  if (adminToken) {
    const { status } = await api('POST', '/api/wallet/fund',
      { userId: '00000000-0000-0000-0000-000000000000', amount: 500 }, adminToken);
    ok('Admin fund with bad userId → 4xx (not 403)', status !== 403 && status >= 400, `status=${status}`);
  }
}

// ── 7. Admin routes ──────────────────────────────────────────
console.log('\n── 7. Admin routes');
{
  if (adminToken) {
    const { status, json } = await api('GET', '/api/admin/stats', null, adminToken);
    ok('Admin stats → 200', status === 200, `${status} ${JSON.stringify(json)}`);
    ok('Stats has totalUsers', typeof json.totalUsers === 'number', JSON.stringify(json));
    console.log(`     Stats: users=${json.totalUsers} revenue=₦${json.totalRevenue} funded=₦${json.totalFunded}`);

    const { status: us } = await api('GET', '/api/admin/users', null, adminToken);
    ok('Admin users → 200', us === 200, `status=${us}`);

    const { status: ts } = await api('GET', '/api/admin/transactions', null, adminToken);
    ok('Admin transactions → 200', ts === 200, `status=${ts}`);
  }

  // User cannot access admin routes
  if (userToken) {
    const { status } = await api('GET', '/api/admin/stats', null, userToken);
    ok('User blocked from admin stats → 403', status === 403, `status=${status}`);
  }
}

// ── 8. Webhook security ──────────────────────────────────────
console.log('\n── 8. Webhook security');
{
  const { status: ns } = await fetch(`${BASE}/api/webhooks/squadco`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Event: 'charge_successful', Body: { email: 'hacker@x.com', amount: 9999900 } }),
  }).then(r => ({ status: r.status }));
  ok('Webhook without signature → 401', ns === 401, `status=${ns}`);

  const { status: bs } = await fetch(`${BASE}/api/webhooks/squadco`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-squadco-signature': 'a'.repeat(128),
    },
    body: JSON.stringify({ Event: 'charge_successful', Body: { email: 'hacker@x.com', amount: 9999900 } }),
  }).then(r => ({ status: r.status }));
  ok('Webhook with bad HMAC → 401', bs === 401, `status=${bs}`);
}

// ── 9. Frontend HTML ─────────────────────────────────────────
console.log('\n── 9. Frontend');
{
  const res = await fetch(`${BASE}/`);
  const html = await res.text();
  ok('GET / → 200', res.status === 200, `status=${res.status}`);
  ok('Returns HTML', html.trim().startsWith('<!DOCTYPE html'), html.slice(0, 40));
  ok('SquadCo public key injected', !html.includes('{{SQUADCO_PUBLIC_KEY}}'),
     'placeholder still present in served HTML');
  ok('No secret key in HTML', !html.includes(process.env.SQUADCO_SECRET_KEY ?? 'NOTSET'));
}

// ── Summary ──────────────────────────────────────────────────
console.log(`\n${'─'.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}  Total: ${passed + failed}`);
if (failed > 0) process.exit(1);
