import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import authRouter, { verifyOtpHandler } from './routes/auth.js';
import walletRouter from './routes/wallet.js';
import dataRouter from './routes/data.js';
import otpRouter from './routes/otp.js';
import adminRouter from './routes/admin.js';
import { squadcoWebhookHandler } from './routes/webhooks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Read the HTML once at startup — co-located in the same directory.
// Using fs.readFileSync (not express.static, not import attributes).
const htmlTemplate = readFileSync(join(__dirname, 'index.html'), 'utf-8');
// Inject the SquadCo public key so the frontend can initialise the payment widget.
// Only the PUBLIC key is injected — the secret key never leaves the server.
const html = htmlTemplate.replace(
  '{{SQUADCO_PUBLIC_KEY}}',
  process.env.SQUADCO_PUBLIC_KEY || ''
);

const app = express();

app.use(cors());

// ─── Webhook route MUST be registered before express.json() ─────────────────
// Once express.json() consumes the request body, the raw bytes needed for
// HMAC-SHA512 signature verification are gone. express.raw() buffers the
// body as a Buffer without parsing, so our webhook handler can verify it.
app.post(
  '/api/webhooks/squadco',
  express.raw({ type: '*/*' }),
  squadcoWebhookHandler
);

// ─── Global JSON parser (after webhook routes) ───────────────────────────────
app.use(express.json());

// ─── Health check (no database call required) ────────────────────────────────
app.get('/api/healthz', (_req, res) => res.json({ status: 'ok' }));

// ─── Auth routes ─────────────────────────────────────────────────────────────
// /api/auth/signup and /api/auth/login live in the auth router.
// /api/verify-otp is mounted separately (spec requires this exact path).
app.use('/api/auth', authRouter);
app.post('/api/verify-otp', verifyOtpHandler);

// ─── Wallet routes ────────────────────────────────────────────────────────────
app.use('/api/wallet', walletRouter);

// ─── Data plans ───────────────────────────────────────────────────────────────
app.use('/api/data-plans', dataRouter);

// ─── OTP routes (countries, apps, pricing-tiers, rent, check) ────────────────
app.use('/api', otpRouter);

// ─── Admin routes ─────────────────────────────────────────────────────────────
app.use('/api/admin', adminRouter);

// ─── Frontend (all other GET requests) ───────────────────────────────────────
// Serve the single index.html for every non-API route.
app.get('*', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

// ─── Global error handler ─────────────────────────────────────────────────────
// Ensures every unhandled exception returns JSON, never a blank or HTML response.
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

export default app;

// Listen only when NOT running as a Vercel serverless function.
// Vercel imports the exported `app` object and manages its own listener.
// Render and Railway call `npm start` which runs this file directly, so we
// must listen here for them.
if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Gigaplug running on port ${port}`));
}
