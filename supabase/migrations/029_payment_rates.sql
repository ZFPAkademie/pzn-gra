-- ═══════════════════════════════════════════════════════════════════
-- MIGRACE 029 — Sazby a platební podmínky rezervací
-- Projekt: Pod Zlatým návrším
-- Datum: 2026-12-08 (DEC-046)
--
-- Tři režimy (lib/booking-engine/rates.ts):
--   standard      příjezd za 15+ dnů, zrušení zdarma a splatnost 14 dnů před příjezdem
--   nonrefundable příjezd za 15+ dnů, o X % levnější, platba do 24 h, bez vrácení
--                 (jen když ji má apartmán zapnutou)
--   last_minute   příjezd za 3–14 dnů, standardní cena, platba do 24 h, bez vrácení
-- Příjezd do 2 dnů se online nerezervuje (telefon / e-mail).
--
-- Rezervace si ukládá otisk podmínek v okamžiku objednávky — pozdější změna
-- procenta u apartmánu staré rezervace neovlivní.
-- ═══════════════════════════════════════════════════════════════════

-- 1) Nastavení apartmánu (admin → Apartmány → detail → Sazby)
ALTER TABLE public.apartments
  ADD COLUMN IF NOT EXISTS nonrefundable_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS nonrefundable_discount_pct numeric(4,1) NOT NULL DEFAULT 12;

DO $$ BEGIN
  ALTER TABLE public.apartments ADD CONSTRAINT apartments_nonrefundable_pct_check
    CHECK (nonrefundable_discount_pct >= 1 AND nonrefundable_discount_pct <= 50);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN public.apartments.nonrefundable_enabled IS 'Nabízet na webu nevratnou sazbu (platba ihned)';
COMMENT ON COLUMN public.apartments.nonrefundable_discount_pct IS 'O kolik % je nevratná sazba levnější než standardní (cena z FDM)';

-- 2) Otisk sazby u rezervace
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS rate_type text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS discount_pct numeric(4,1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS list_amount_cents int,               -- cena před slevou (standardní)
  ADD COLUMN IF NOT EXISTS payment_due_at timestamptz,          -- splatnost; null = starší rezervace bez lhůty
  ADD COLUMN IF NOT EXISTS free_cancellation_until date,        -- poslední den bezplatného storna; null = nevratná
  ADD COLUMN IF NOT EXISTS payment_reminders_sent text[] NOT NULL DEFAULT '{}';  -- '7d', '1d', 'overdue'

DO $$ BEGIN
  ALTER TABLE public.bookings ADD CONSTRAINT bookings_rate_type_check
    CHECK (rate_type IN ('standard', 'nonrefundable', 'last_minute'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN public.bookings.rate_type IS 'standard | nonrefundable | last_minute (DEC-046)';
COMMENT ON COLUMN public.bookings.payment_reminders_sent IS 'Odeslané upomínky platby (cron payment-reminders)';

-- Cron hledá nezaplacené rezervace se splatností
CREATE INDEX IF NOT EXISTS bookings_payment_due_idx
  ON public.bookings (payment_due_at)
  WHERE status = 'pending' AND paid_at IS NULL AND payment_due_at IS NOT NULL;

-- Granty: obě tabulky čte a zapisuje server přes service_role (sloupcové granty
-- pro anon/authenticated z migrace 011 nové sloupce záměrně nezahrnují).
GRANT ALL ON public.bookings TO service_role;
GRANT ALL ON public.apartments TO service_role;

-- overeni: select count(*) from information_schema.columns where table_schema='public' and ((table_name='apartments' and column_name like 'nonrefundable%') or (table_name='bookings' and column_name in ('rate_type','discount_pct','list_amount_cents','payment_due_at','free_cancellation_until','payment_reminders_sent')));  -- čeká se 8
