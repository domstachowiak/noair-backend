-- noair backend — Postgres schema (Neon / Supabase compatible)
-- All money is stored in INTEGER MINOR UNITS (pence / cents). Never floats.

create table if not exists products (
  id              serial primary key,
  sku             text unique not null,
  name            text not null,
  variant_label   text,                          -- e.g. "Single", "2-pack", "Device only"
  is_main         boolean not null default false, -- main product (device/bundle) vs accessory — drives attach rate
  active          boolean not null default true,
  price_gbp_minor integer not null check (price_gbp_minor >= 0),
  price_usd_minor integer not null check (price_usd_minor >= 0),
  price_cad_minor integer not null check (price_cad_minor >= 0),
  created_at      timestamptz not null default now()
);

create table if not exists customers (
  id         serial primary key,
  email      text unique not null,
  name       text,
  country    text,
  created_at timestamptz not null default now()
);

create table if not exists orders (
  id                      serial primary key,
  order_ref               text unique not null,           -- human-friendly, e.g. NO-260704-8F3K
  customer_id             integer references customers(id),
  -- pending: created before the charge attempt (idempotency anchor)
  -- failed:  gateway declined/errored — kept for visibility, excluded from revenue
  status                  text not null default 'pending'
                          check (status in ('pending','failed','paid','settled','partially_refunded','refunded','voided','chargeback')),

  -- what the customer was charged, in their currency
  charged_currency        text not null check (charged_currency in ('GBP','USD','CAD')),
  subtotal_charged_minor  integer not null,
  shipping_charged_minor  integer not null default 0,
  tax_charged_minor       integer not null default 0,
  total_charged_minor     integer not null,

  -- the same order valued off the GBP price list (settlement/reporting currency)
  subtotal_gbp_minor      integer not null,
  shipping_gbp_minor      integer not null default 0,
  tax_gbp_minor           integer not null default 0,
  total_gbp_minor         integer not null,

  -- running refund totals (partial refunds accumulate here)
  refunded_charged_minor  integer not null default 0,
  refunded_gbp_minor      integer not null default 0,

  -- NMI
  nmi_transaction_id      text unique,
  nmi_auth_code           text,
  nmi_raw                 jsonb,                           -- full gateway response, for audit

  idempotency_key         text unique,                     -- client-generated; dedupes double-submits
  billing                 jsonb,                           -- name/address snapshot at time of sale
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists orders_created_idx on orders (created_at desc);
create index if not exists orders_status_idx  on orders (status);
create index if not exists orders_txn_idx     on orders (nmi_transaction_id);

create table if not exists order_items (
  id                       serial primary key,
  order_id                 integer not null references orders(id) on delete cascade,
  product_id               integer not null references products(id),
  sku                      text not null,                  -- snapshot: survives product edits
  name                     text not null,                  -- snapshot
  qty                      integer not null check (qty > 0),
  unit_price_charged_minor integer not null,               -- price at time of sale, charged currency
  unit_price_gbp_minor     integer not null,               -- price at time of sale, GBP list
  is_upsell                boolean not null default false  -- added at checkout (upsell) vs main purchase
);
create index if not exists order_items_order_idx   on order_items (order_id);
create index if not exists order_items_product_idx on order_items (product_id);

create table if not exists refunds (
  id                        serial primary key,
  order_id                  integer not null references orders(id),
  amount_charged_minor      integer not null check (amount_charged_minor > 0),
  amount_gbp_minor          integer not null,
  nmi_refund_transaction_id text,
  note                      text,
  created_at                timestamptz not null default now()
);
create index if not exists refunds_order_idx on refunds (order_id);

-- every webhook NMI sends us, verbatim — dedupe + audit trail
create table if not exists webhook_events (
  id                 serial primary key,
  event_id           text unique,          -- NMI event id (dedupe)
  event_type         text,
  nmi_transaction_id text,
  payload            jsonb not null,
  processed          boolean not null default false,
  created_at         timestamptz not null default now()
);
