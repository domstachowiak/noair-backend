-- noair product catalog seed.
-- ⚠️ PRICES ARE PLACEHOLDERS — your two static pages disagree (index.html: glass £15 single;
-- shop.html: glass $60). GBP comes from index.html where it exists; USD from shop.html where
-- it exists; everything else is a sensible estimate. EDIT BEFORE LAUNCH.
-- Amounts are integer minor units: £89.00 → 8900.

insert into products (sku, name, variant_label, is_main, price_gbp_minor, price_usd_minor, price_cad_minor) values
  ('na01-bundle',     'NA-01 Herb Bundle',   'Complete kit',   true,  15900, 19900, 27500),
  ('na01-device',     'noair NA-01',         'Device only',    true,   8900, 12000, 16500),
  ('na01-device-adp', 'noair NA-01',         '+ Adapter',      true,   9900, 13400, 18400),
  ('adapter-single',  'Dry Herb Adapter',    'Single',         false,  2000,  2600,  3600),
  ('adapter-2pk',     'Dry Herb Adapters',   '2-pack',         false,  3600,  4600,  6400),
  ('glass-single',    'Replacement Glass',   'Single',         false,  1500,  2000,  2800),
  ('glass-2pk',       'Replacement Glass',   '2-pack',         false,  2700,  3600,  5000)
on conflict (sku) do nothing;
