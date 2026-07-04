// POST /api/refund  { order_id, amount_minor?, note? }  — auth required.
// amount_minor is in the CHARGED currency; omit for a full (remaining) refund.
// GBP bookkeeping is proportional: refund_gbp = refund_charged × total_gbp / total_charged.
const { q, tx } = require("./_lib/db");
const { json, readJson } = require("./_lib/http");
const { isAuthed } = require("./_lib/auth");
const nmi = require("./_lib/nmi");

const REFUNDABLE = ["paid", "settled", "partially_refunded"];

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false, error: "Unauthorized" });
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  const body = readJson(event) || {};
  const orderId = parseInt(body.order_id, 10);
  if (!orderId) return json(400, { ok: false, error: "Missing order_id" });

  try {
    const o = await q(`select * from orders where id = $1`, [orderId]);
    if (!o.rows.length) return json(404, { ok: false, error: "Order not found" });
    const order = o.rows[0];

    if (!REFUNDABLE.includes(order.status))
      return json(400, { ok: false, error: `Order is ${order.status} — not refundable` });
    if (!order.nmi_transaction_id)
      return json(400, { ok: false, error: "Order has no NMI transaction id" });

    const remaining = order.total_charged_minor - order.refunded_charged_minor;
    const amount = body.amount_minor != null ? parseInt(body.amount_minor, 10) : remaining;
    if (!Number.isInteger(amount) || amount < 1 || amount > remaining)
      return json(400, { ok: false, error: `Refund must be between 1 and ${remaining} (minor units)` });

    // ---- call NMI ----
    const gw = await nmi.refund({
      transactionId: order.nmi_transaction_id,
      amount: (amount / 100).toFixed(2),
    });
    if (gw.response !== "1")
      return json(502, { ok: false, error: `NMI refund failed: ${gw.responsetext || "unknown error"}` });

    // ---- bookkeeping ----
    const gbpAmount = Math.round((amount * order.total_gbp_minor) / order.total_charged_minor);
    const fullyRefunded = order.refunded_charged_minor + amount >= order.total_charged_minor;

    await tx(async (c) => {
      await c.query(
        `insert into refunds (order_id, amount_charged_minor, amount_gbp_minor, nmi_refund_transaction_id, note)
         values ($1,$2,$3,$4,$5)`,
        [orderId, amount, gbpAmount, gw.transactionid || null, (body.note || "").slice(0, 500) || null]
      );
      await c.query(
        `update orders set refunded_charged_minor = refunded_charged_minor + $2,
                           refunded_gbp_minor = least(refunded_gbp_minor + $3, total_gbp_minor),
                           status = $4, updated_at = now()
          where id = $1`,
        [orderId, amount, gbpAmount, fullyRefunded ? "refunded" : "partially_refunded"]
      );
    });

    return json(200, {
      ok: true,
      refunded_minor: amount,
      refunded_gbp_minor: gbpAmount,
      status: fullyRefunded ? "refunded" : "partially_refunded",
      nmi_refund_transaction_id: gw.transactionid || null,
    });
  } catch (e) {
    console.error("refund:", e);
    return json(500, { ok: false, error: "Refund failed" });
  }
};
