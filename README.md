# noair backend

Custom ecommerce backend for noair — **Netlify Functions + NMI (Collect.js) + Postgres**.
No cart platform. You own all of it.

```
noair-backend/
├── db/
│   ├── schema.sql            # products, customers, orders, order_items, refunds, webhook_events
│   └── seed.sql              # noair catalog (⚠️ placeholder prices — edit before launch)
├── netlify/functions/
│   ├── _lib/                 # shared: db pool, auth (HMAC JWT), NMI client, http helpers
│   ├── create-transaction.js # public — charge a Collect.js token, write the order
│   ├── nmi-webhook.js        # public — NMI events (settled/refund/chargeback), signature-verified
│   ├── login.js / logout.js  # admin session (HttpOnly cookie, 7d)
│   ├── get-orders.js         # admin — paginated + filtered orders
│   ├── get-order.js          # admin — full order detail
│   ├── get-dashboard-stats.js# admin — all aggregates in one call
│   └── refund.js             # admin — NMI refund + bookkeeping
├── public/admin/             # dashboard (plain HTML/JS, no build step, mobile-responsive)
└── netlify.toml              # /api/* → functions, publish = public/
```

## Design decisions worth knowing

- **Money is integer minor units** (pence/cents) everywhere in the DB and API. Decimals only exist at the NMI boundary and in the UI.
- **Prices are server-authoritative.** The frontend sends SKUs + quantities only; `create-transaction` prices them from the `products` table. A tampered client can't change what's charged.
- **Currency:** products carry fixed GBP/USD/CAD price lists (set them per market — no FX API). Every order stores both the charged-currency amounts *and* the GBP-list value of the same items, so all reporting is honest GBP.
- **Double-charge safety:** a `pending` order (carrying the client's idempotency key) is written *before* the NMI call, then flipped to `paid`/`failed`. A retry with the same key returns the stored outcome instead of re-charging. Generate a **new key per attempt**; reuse it only for network-level retries of the same attempt.
- **Upsell tracking:** each order line has `is_upsell` (set by your checkout when the customer accepts an add-on). Products flagged `is_main` (device/bundle) define the attach-rate denominator: *of orders containing a main product, % that include ≥1 upsell line*.
- **Order statuses:** `pending → paid → settled`, with `failed`, `partially_refunded`, `refunded`, `voided`, `chargeback`. Revenue stats count paid/settled/partially_refunded/refunded net of refunds; pending/failed/voided/chargeback never count.

## Environment variables

| Var | What |
|---|---|
| `DATABASE_URL` | Postgres connection string. **Neon: use the pooled (`-pooler`) string.** Supabase: use the transaction-pooler string (port 6543). |
| `NMI_SECURITY_KEY` | NMI **private** security key (Settings → Security Keys). Never in frontend code. |
| `NMI_WEBHOOK_SIGNING_KEY` | From NMI Settings → Webhooks. Webhook endpoint **rejects everything** until set. |
| `ADMIN_PASSWORD` | Your dashboard password. Long + random. |
| `JWT_SECRET` | Session signing key. `openssl rand -hex 32` |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed to call `create-transaction` (your storefront + `http://localhost:8888` for dev). |
| `NMI_API_URL` | Optional. Defaults to `https://secure.nmi.com/api/transact.php`. |
| `SHIPPING_FLAT_GBP_MINOR` / `_USD_` / `_CAD_` | Optional flat shipping per currency, minor units. Default 0. |
| `TAX_RATE_BP` | Optional tax **added on top**, basis points (2000 = 20%). UK VAT is normally price-inclusive → leave 0. |
| `ADMIN_TZ` | Reporting timezone. Default `Europe/London`. |

The Collect.js **tokenization key** (public) lives in your storefront, not here.

## Run locally

```bash
npm install
npm install -g netlify-cli

# database (Neon or Supabase — paste your connection string)
export DATABASE_URL='postgres://…'
npm run db:schema
npm run db:seed          # ⚠️ then EDIT prices — seed values are placeholders

cp .env.example .env     # fill in values
netlify dev              # http://localhost:8888  →  /admin, /api/*
```

Netlify production: set the same env vars in Site settings → Environment variables, connect the repo, deploy. `netlify.toml` handles routing.

## Wire the storefront checkout

Collect.js (in your frontend, with your **public** tokenization key):

```html
<script src="https://secure.nmi.com/token/Collect.js" data-tokenization-key="YOUR_PUBLIC_KEY"></script>
```

On payment token callback:

```js
const res = await fetch("https://YOUR-BACKEND.netlify.app/api/create-transaction", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    payment_token: token,                 // from Collect.js
    currency: "GBP",                      // GBP | USD | CAD (detect by region)
    idempotency_key: crypto.randomUUID(), // NEW uuid per attempt
    items: [
      { sku: "na01-device", qty: 1 },                   // main purchase
      { sku: "adapter-2pk", qty: 1, is_upsell: true },  // accepted at checkout
    ],
    customer: { email, first_name, last_name, address1, city, zip, country },
  }),
});
const data = await res.json();
// data.ok → show order confirmation (data.order_ref)
// !data.ok → show data.error (clean, customer-safe decline copy)
```

## NMI setup checklist

1. Security key: Options → Settings → Security Keys → create **private** API key → `NMI_SECURITY_KEY`.
2. Collect.js: create a **public tokenization** key → goes in the storefront.
3. Webhooks: Settings → Webhooks → add endpoint `https://YOUR-BACKEND.netlify.app/api/nmi-webhook`, subscribe to sale, settlement, refund, void, chargeback events → copy signing key to `NMI_WEBHOOK_SIGNING_KEY`. (Handler matches event types by substring, so catalog naming differences won't drop events; every event is stored raw in `webhook_events`.)
4. Multi-currency: confirm with your NMI/processor rep that USD + CAD are enabled on the merchant account; otherwise charge GBP only until they are.

## ⚠️ Before going live

- **3DS / SCA:** UK + EU issuers require 3-D Secure on most e-commerce card payments. Collect.js supports it via NMI's **Gateway.js three-step / 3DS integration** — add it to the storefront checkout before real UK traffic, or expect soft declines. This backend needs no change (it still receives a token).
- **Seed prices are placeholders** — your two static pages disagreed (index.html glass £15 vs shop.html glass $60). Fix `products` rows.
- Set a strong `ADMIN_PASSWORD` + fresh `JWT_SECRET`.
- Webhook endpoint fails closed: no `NMI_WEBHOOK_SIGNING_KEY`, no processed webhooks.
- Test the full loop in NMI's test mode (test security key) first: sale → webhook settle → refund from the dashboard.

## Admin dashboard

`/admin` — password login, then: revenue today/week/month cards, orders count, AOV,
30-day upsell attach rate, day/week revenue chart, per-product units, searchable/filterable
orders table, order drill-in (items with upsell tags, customer, amounts in both currencies,
NMI txn id), and per-order refunds (full or partial, with confirm) that call NMI live.
Fully responsive — table collapses to cards on phones.
