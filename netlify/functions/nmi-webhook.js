// POST /api/nmi-webhook  — receiver for NMI merchant-defined webhooks.
// Configure in NMI portal (Settings → Webhooks): point at this URL, subscribe to
// sale/settlement/refund/void/chargeback events, and copy the SIGNING KEY into
// NMI_WEBHOOK_SIGNING_KEY.
//
// Signature: header `webhook-signature: t=<timestamp>,s=<hmac>` where
// hmac = HMAC-SHA256(signing_key, `${timestamp}.${raw_body}`). Fails closed.
const crypto = require("crypto");
const { q } = require("./_lib/db");
const { json, rawBody } = require("./_lib/http");

function verifySignature(event, raw) {
  const key = process.env.NMI_WEBHOOK_SIGNING_KEY;
  if (!key) return false; // fail closed — set the key
  const header = event.headers["webhook-signature"] || event.headers["Webhook-Signature"] || "";
  const m = header.match(/t=([^,]+),\s*s=([0-9a-f]+)/i);
  if (!m) return false;
  const expected = crypto.createHmac("sha256", key).update(`${m[1]}.${raw}`).digest("hex");
  const a = Buffer.from(m[2].toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Map NMI event types onto our order statuses. Uses substring matching so minor
// naming differences across NMI event catalogs don't silently drop events.
function mapStatus(eventType) {
  const t = (eventType || "").toLowerCase();
  if (t.includes("chargeback") || t.includes("dispute")) return "chargeback";
  if (t.includes("refund")) return "refunded";
  if (t.includes("void")) return "voided";
  if (t.includes("settle")) return "settled";
  if (t.includes("sale") && t.includes("success")) return "paid"; // reconciliation only
  return null;
}

// Guard rails: which transitions a webhook may perform.
const ALLOWED = {
  paid:       ["pending"],                                    // reconcile a stuck pending
  settled:    ["paid"],
  // note: partially_refunded is admin-managed (refund endpoint knows exact amounts);
  // webhook refund events only act on orders we haven't refunded ourselves.
  refunded:   ["paid", "settled"],
  voided:     ["pending", "paid"],
  chargeback: ["paid", "settled", "partially_refunded", "refunded"],
};

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  const raw = rawBody(event);
  if (!verifySignature(event, raw)) return json(401, { error: "Invalid signature" });

  let payload;
  try { payload = JSON.parse(raw); } catch { return json(400, { error: "Invalid JSON" }); }

  const eventId = payload.event_id || payload.id || null;
  const eventType = payload.event_type || payload.type || "";
  const eb = payload.event_body || payload.data || payload;
  const txnId = eb.transaction_id || eb.transactionid || eb.id || null;
  const orderRef = eb.order_id || eb.orderid || null; // we send order_ref as NMI orderid

  try {
    // store + dedupe
    const ins = await q(
      `insert into webhook_events (event_id, event_type, nmi_transaction_id, payload)
       values ($1,$2,$3,$4) on conflict (event_id) do nothing returning id`,
      [eventId, eventType, txnId, raw]
    );
    if (eventId && ins.rows.length === 0) return json(200, { ok: true, duplicate: true });

    const newStatus = mapStatus(eventType);
    if (!newStatus) return json(200, { ok: true, ignored: eventType });

    const res = await q(
      `update orders set status = $1, updated_at = now(),
              nmi_transaction_id = coalesce(nmi_transaction_id, $2)
        where (nmi_transaction_id = $2 or order_ref = $3)
          and status = any($4)
        returning id`,
      [newStatus, txnId, orderRef, ALLOWED[newStatus]]
    );

    if (ins.rows.length)
      await q(`update webhook_events set processed = true where id = $1`, [ins.rows[0].id]);

    return json(200, { ok: true, matched: res.rowCount, status: newStatus });
  } catch (e) {
    console.error("nmi-webhook:", e);
    return json(500, { error: "Webhook processing failed" }); // NMI will retry
  }
};
