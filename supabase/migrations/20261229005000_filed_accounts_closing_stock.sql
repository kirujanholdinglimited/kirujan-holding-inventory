-- Unsold stock inside the filed year-end balance. The next year opens with exactly this stock figure.
alter table public.filed_accounts add column if not exists closing_stock numeric;
update public.filed_accounts set closing_stock = 3215.86, notes = 'Current assets in the accounts filed with HMRC: bank 6,278.43 (including money paid back after 6 April 2025), owed by Amazon 499.71, unsold stock 3,215.86.' where tax_year = '2024-2025';
