# Gigaplug — Nigeria Data & OTP Verification Platform

A platform for buying Nigerian mobile data bundles and renting virtual phone numbers for SMS/OTP verification.

## Quick Start

```bash
cd gigaplug
npm install
cp .env.example .env  # fill in all values
npm start             # runs on http://localhost:3000
```

If `SMTP_*` vars are not set, OTP codes are printed to the console — useful for local testing.

---

## Environment Variables

Copy `.env.example` to `.env` and fill in every value. Never commit the real `.env` file.

| Variable | Where to get it |
|---|---|
| `SUPABASE_URL` | Supabase dashboard → Project Settings → API |
| `SUPABASE_KEY` | **service_role** key (not the anon key) — same location |
| `JWT_SECRET` | Generate with: `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` |
| `OTP_ENCRYPTION_KEY` | Generate with: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ADMIN_EMAIL` | Any email you choose — used only for the admin login |
| `ADMIN_PASSWORD` | Any strong password you choose |
| `CLUBKONNECT_USERID` | [clubkonnect.com](https://www.clubkonnect.com) → Account Settings |
| `CLUBKONNECT_API_KEY` | Same location |
| `5SIM_API_KEY` | [5sim.net](https://5sim.net) → Profile → API key |
| `SQUADCO_PUBLIC_KEY` | [squadco.com](https://squadco.com) → Dashboard → API Keys |
| `SQUADCO_SECRET_KEY` | Same location — **never expose to frontend** |
| `SMTP_HOST` | `smtp-relay.brevo.com` (Brevo) |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | Your Brevo account email |
| `SMTP_PASS` | Brevo → SMTP & API → SMTP Keys → Generate SMTP Key |
| `SMTP_FROM` | Your verified sender email in Brevo |

---

## Supabase Setup

1. Create a new Supabase project at [supabase.com](https://supabase.com).
2. Go to the **SQL Editor** and run the entire contents of `schema.sql`.
3. Copy the **Project URL** and **service_role** API key into your `.env`.
4. Confirm Row Level Security is enabled on all tables (the schema does this automatically).

> **Important:** Use the `service_role` key, not the `anon` key. The service role bypasses RLS and is required for the backend. Never expose it to the browser.

---

## Deploy to Vercel

1. Push the `gigaplug/` folder contents (or the repo root if gigaplug is at root) to GitHub.
2. Import the repo on [vercel.com](https://vercel.com).
3. Set **Root Directory** to `gigaplug` (if not at repo root).
4. Add all environment variables from `.env.example` in **Project Settings → Environment Variables**.
5. Deploy — `vercel.json` handles the routing automatically.

Configure the SquadCo webhook URL as: `https://your-vercel-domain.vercel.app/api/webhooks/squadco`

---

## Deploy to Render

1. Create a new **Web Service** on [render.com](https://render.com).
2. Connect your GitHub repo and set the root to `gigaplug/`.
3. Build command: `npm install`  
   Start command: `npm start`
4. Add all environment variables in the Render dashboard.

`render.yaml` is included for blueprint-based deploys if you prefer.

---

## Deploy to Railway

1. Create a new project on [railway.app](https://railway.app).
2. Connect your GitHub repo.
3. Set the root directory to `gigaplug/` if needed.
4. Add environment variables in Railway's **Variables** tab.

`railway.json` configures the build and health check automatically.

---

## SquadCo Webhook Setup

After deploying, configure the SquadCo payment webhook:

1. Go to SquadCo dashboard → **Webhooks**.
2. Set the URL to `https://your-domain.com/api/webhooks/squadco`.
3. The webhook verifies the `x-squadco-signature` HMAC-SHA512 header using your `SQUADCO_SECRET_KEY`.
4. Duplicate webhook deliveries are rejected automatically using the transaction reference.

---

## Testing Locally

```bash
# Health check
curl http://localhost:3000/api/healthz

# Sign up (OTP will be printed to console if SMTP not configured)
curl -s -X POST http://localhost:3000/api/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@example.com","password":"password123"}' | jq

# Verify OTP
curl -s -X POST http://localhost:3000/api/verify-otp \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@example.com","code":"123456"}' | jq

# Login
curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"test@example.com","password":"password123"}' | jq

# Admin login
curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | jq

# Protected route with wrong token (should return 401)
curl -s http://localhost:3000/api/wallet/balance \
  -H 'Authorization: Bearer wrong-token' | jq

# Forged webhook (no signature — should return 401)
curl -s -X POST http://localhost:3000/api/webhooks/squadco \
  -H 'Content-Type: application/json' \
  -d '{"Event":"charge_successful","Body":{"email":"test@example.com","amount":10000}}' | jq
```

---

## Architecture Notes

- **No plaintext passwords stored** — pending signup passwords are encrypted with AES-256-GCM before touching any database.
- **Webhook signature verified** — the raw request body bytes are kept for HMAC-SHA512 verification before any JSON parsing. The webhook route is mounted before `express.json()`.
- **Idempotent payments** — duplicate SquadCo webhook deliveries are detected by `reference` and silently acknowledged without double-crediting.
- **No fake OTP codes** — `/api/otp/rent` always returns `code: null`; the frontend polls `/api/otp/check/:orderId` until the SMS actually arrives.
- **Admin-only funding** — `/api/wallet/fund` requires an admin JWT. User-accessible endpoints never credit a wallet.
- **Multi-platform deploy** — `app.listen()` is guarded by `!process.env.VERCEL` so the same file works as both a Vercel serverless function (exports `app`) and a traditional server on Render/Railway (calls `listen()`).
