alter table public.horeb_night_closings
  alter column counted_cash_cents drop not null,
  alter column counted_cash_cents drop default;
