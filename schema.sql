-- Gigaplug Database Schema
-- Paste this entire file into Supabase SQL Editor and click Run.
-- All statements use IF NOT EXISTS / ON CONFLICT DO NOTHING, so it is safe to re-run.

-- 1. profiles (extends Supabase auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id          UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       TEXT        NOT NULL,
  role        TEXT        NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_profiles" ON public.profiles;
CREATE POLICY "service_role_only_profiles"
  ON public.profiles
  USING (false);

-- 2. pending_verifications (transient - OTP signup flow; password stored AES-256-GCM encrypted)
CREATE TABLE IF NOT EXISTS public.pending_verifications (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  email               TEXT        NOT NULL UNIQUE,
  encrypted_password  TEXT        NOT NULL,
  otp_code            TEXT        NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.pending_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_pending" ON public.pending_verifications;
CREATE POLICY "service_role_only_pending"
  ON public.pending_verifications
  USING (false);

-- 3. wallets
CREATE TABLE IF NOT EXISTS public.wallets (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID         NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  balance        NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  account_number TEXT,
  bank_name      TEXT,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_wallets" ON public.wallets;
CREATE POLICY "service_role_only_wallets"
  ON public.wallets
  USING (false);

-- 4. transactions
CREATE TABLE IF NOT EXISTS public.transactions (
  id         UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID         NOT NULL REFERENCES public.profiles(id),
  type       TEXT         NOT NULL CHECK (type IN ('fund', 'data_purchase', 'otp_rental', 'refund')),
  amount     NUMERIC(15,2) NOT NULL,
  profit     NUMERIC(15,2) NOT NULL DEFAULT 0,
  status     TEXT         NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed', 'refunded')),
  reference  TEXT         UNIQUE,
  service    TEXT,
  details    JSONB,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_transactions" ON public.transactions;
CREATE POLICY "service_role_only_transactions"
  ON public.transactions
  USING (false);

CREATE INDEX IF NOT EXISTS idx_transactions_user_id  ON public.transactions (user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_reference ON public.transactions (reference);

-- 5. otp_rentals
CREATE TABLE IF NOT EXISTS public.otp_rentals (
  id                UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID         NOT NULL REFERENCES public.profiles(id),
  country           TEXT         NOT NULL,
  app               TEXT         NOT NULL,
  price             NUMERIC(10,2) NOT NULL,
  number            TEXT,
  code              TEXT,
  provider_order_id TEXT         UNIQUE,
  expires_at        TIMESTAMPTZ,
  status            TEXT         NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received', 'expired', 'cancelled')),
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE public.otp_rentals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_otp_rentals" ON public.otp_rentals;
CREATE POLICY "service_role_only_otp_rentals"
  ON public.otp_rentals
  USING (false);

CREATE INDEX IF NOT EXISTS idx_otp_rentals_user_id           ON public.otp_rentals (user_id);
CREATE INDEX IF NOT EXISTS idx_otp_rentals_provider_order_id ON public.otp_rentals (provider_order_id);

-- 6. pricing_tiers (admin-configurable markup)
CREATE TABLE IF NOT EXISTS public.pricing_tiers (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name           TEXT         NOT NULL UNIQUE,
  markup_percent NUMERIC(6,2) NOT NULL DEFAULT 20,
  base_cost      NUMERIC(10,2),
  description    TEXT,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE public.pricing_tiers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_only_pricing" ON public.pricing_tiers;
CREATE POLICY "service_role_only_pricing"
  ON public.pricing_tiers
  USING (false);

-- Seed default pricing tier
INSERT INTO public.pricing_tiers (name, markup_percent, description)
VALUES ('Standard', 20, 'Default markup for data bundles')
ON CONFLICT (name) DO NOTHING;
