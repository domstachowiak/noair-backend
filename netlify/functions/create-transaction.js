// POST /api/create-transaction
// Body: {
//   payment_token: "<Collect.js token>",
//   currency: "GBP" | "USD" | "CAD",
//   items: [{ sku, qty, is_upsell? }],
//   customer: { email, first_name?, last_name?, address1?, address2?, city?, state?, zip?, country?, phone? },
//   idempotency_key: "<uuid — generate a NEW one per attempt, reuse only on network retry>"
// }
//
// Flow (double-charge safe):
//   1. price the cart server-side (client prices are never trusted)
//   2. insert a PENDING order carrying the idempotency key
//   3. charge NMI
//   4. flip the order to paid / failed
// A retry with the same key after a crash returns the stored order instead of re-charging.
const crypto = require("crypto");
const { q, tx } = require("./_lib/db");
const { json, readJson, corsHeaders } = require("./_lib/http");
const nmi = require("./_lib/nmi");

const CURRENCIES = ["GBP", "USD", "CAD"];
const PRICE_COL = { GBP: "price_gbp_minor", USD: "price_usd_minor", CAD: "price_cad_minor" };

const toDecimal = (minor) => (minor / 100).toFixed(2);

function orderRef() {
  const ymd = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase().slice(0, 4);
  return `NO-${ymd}-${rand}`;
}

exports.handler = async (event) => {
  const cors = corsHeaders(event);
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" }, cors);

  const body = readJson(event);
  if (!body) return json(400, { ok: false, error: "Invalid JSON" }, cors);
  const { payment_token, currency, items, customer = {}, idempotency_key } = body;

  // ---- validate ----
  if (!payment_token || typeof payment_token !== "string")
    return json(400, { ok: false, error: "Missing payment token" }, cors);
  if (!CURRENCIES.includes(currency))
    return json(400, { ok: false, error: "Unsupported currency" }, cors);
  if (!Array.isArray(items) || items.length === 0 || items.length > 20)
    return json(400, { ok: false, error: "Invalid cart" }, cors);
  for (const it of items) {
    if (!it.sku || !Number.isInteger(it.qty) || it.qty < 1 || it.qty > 20)
      return json(400, { ok: false, error: "Invalid cart line" }, cors);
  }
  const email = (customer.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return json(400, { ok: false, error: "Valid email required" }, cors);

  try {
    // ---- idempotency: same key → return the prior attempt's outcome, never re-charge ----
    if (idempotency_key) {
      const dup = await q(
        "select order_ref, status, nmi_raw->>'responsetext' as decline from orders where idempotency_key = $1",
        [idempotency_key]
      );
      if (dup.rows.length) {
        const d = dup.rows[0];
        if (d.status === "pending")
          return json(409, { ok: false, error: "A previous attempt is still processing. Please wait a moment." }, cors);
        if (d.status === "failed")
          return json(402, { ok: false, error: nmi.cleanDecline(d.decline) }, cors);
        return json(200, { ok: true, order_ref: d.order_ref, duplicate: true }, cors);
      }
    }

    // ---- price the cart server-side ----
    const skus = items.map((i) => i.sku);
    const prods = await q(
      `select id, sku, name, variant_label, ${PRICE_COL[currency]} as price_minor, price_gbp_minor
         from products where sku = any($1) and active`,
      [skus]
    );
    const bySku = Object.fromEntries(prods.rows.map((p) => [p.sku, p]));
    for (const it of items) {
      if (!bySku[it.sku]) return json(400, { ok: false, error: `Unknown product: ${it.sku}` }, cors);
    }

    let subtotalCharged = 0, subtotalGbp = 0;
    const lines = items.map((it) => {
      const p = bySku[it.sku];
      subtotalCharged += p.price_minor * it.qty;
      subtotalGbp += p.price_gbp_minor * it.qty;
      return {
        product_id: p.id, sku: p.sku,
        name: p.variant_label ? `${p.name} — ${p.variant_label}` : p.name,
        qty: it.qty,
        unit_charged: p.price_minor, unit_gbp: p.price_gbp_minor,
        is_upsell: !!it.is_upsell,
      };
    });

    const shipCharged = parseInt(process.env[`SHIPPING_FLAT_${currency}_MINOR`] || "0", 10);
    const shipGbp = parseInt(process.env.SHIPPING_FLAT_GBP_MINOR || "0", 10);
    const taxBp = parseInt(process.env.TAX_RATE_BP || "0", 10);
    const taxCharged = Math.round((subtotalCharged * taxBp) / 10000);
    const taxGbp = Math.round((subtotalGbp * taxBp) / 10000);
    const totalCharged = subtotalCharged + shipCharged + taxCharged;
    const totalGbp = subtotalGbp + shipGbp + taxGbp;

    const ref = orderRef();
    const billing = {
      email,
      first_name: customer.first_name || "", last_name: customer.last_name || "",
      address1: customer.address1 || "", address2: customer.address2 || "",
      city: customer.city || "", state: customer.state || "", zip: customer.zip || "",
      country: customer.country || "", phone: customer.phone || "",
      ip: event.headers["x-nf-client-connection-ip"] || "",
    };

    // ---- 2. pending order first (idempotency anchor) ----
    const orderId = await tx(async (c) => {
      const cust = await c.query(
        `insert into customers (email, name, country) values ($1, $2, $3)
         on conflict (email) do update set name = coalesce(nullif(excluded.name,''), customers.name),
                                           country = coalesce(nullif(excluded.country,''), customers.country)
         returning id`,
        [email, `${billing.first_name} ${billing.last_name}`.trim() || null, billing.country || null]
      );
      const o = await c.query(
        `insert into orders (order_ref, customer_id, status, charged_currency,
           subtotal_charged_minor, shipping_charged_minor, tax_charged_minor, total_charged_minor,
           subtotal_gbp_minor, shipping_gbp_minor, tax_gbp_minor, total_gbp_minor,
           idempotency_key, billing)
         values ($1,$2,'pending',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         returning id`,
        [ref, cust.rows[0].id, currency,
         subtotalCharged, shipCharged, taxCharged, totalCharged,
         subtotalGbp, shipGbp, taxGbp, totalGbp,
         idempotency_key || null, JSON.stringify(billing)]
      );
      for (const l of lines) {
        await c.query(
          `insert into order_items (order_id, product_id, sku, name, qty,
             unit_price_charged_minor, unit_price_gbp_minor, is_upsell)
           values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [o.rows[0].id, l.product_id, l.sku, l.name, l.qty, l.unit_charged, l.unit_gbp, l.is_upsell]
        );
      }
      return o.rows[0].id;
    });

    // ---- 3. charge ----
    const gw = await nmi.sale({
      paymentToken: payment_token,
      amount: toDecimal(totalCharged),
      currency,
      orderRef: ref,
      billing,
    });

    // ---- 4. record the outcome ----
    if (gw.response === "1") {
      await q(
        `update orders set status='paid', nmi_transaction_id=$2, nmi_auth_code=$3, nmi_raw=$4, updated_at=now()
          where id=$1`,
        [orderId, gw.transactionid, gw.authcode || null, JSON.stringify(gw)]
      );
      return json(200, { ok: true, order_ref: ref, transaction_id: gw.transactionid }, cors);
    }

    await q(`update orders set status='failed', nmi_raw=$2, updated_at=now() where id=$1`,
      [orderId, JSON.stringify(gw)]);

    if (gw.response === "2") return json(402, { ok: false, error: nmi.cleanDecline(gw.responsetext) }, cors);
    return json(502, { ok: false, error: "Payment could not be processed. You have not been charged." }, cors);
  } catch (e) {
    console.error("create-transaction:", e);
    return json(500, { ok: false, error: "Something went wrong. If you were charged, contact us with your email." }, cors);
  }
};
