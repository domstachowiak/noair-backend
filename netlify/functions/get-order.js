// GET /api/get-order?id=123  — full order detail for the dashboard drill-in. Auth required.
const { q } = require("./_lib/db");
const { json } = require("./_lib/http");
const { isAuthed } = require("./_lib/auth");

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false, error: "Unauthorized" });

  const id = parseInt((event.queryStringParameters || {}).id || "", 10);
  if (!id) return json(400, { ok: false, error: "Missing id" });

  try {
    const o = await q(
      `select o.*, c.email, c.name as customer_name
         from orders o left join customers c on c.id = o.customer_id
        where o.id = $1`,
      [id]
    );
    if (!o.rows.length) return json(404, { ok: false, error: "Not found" });

    const items = await q(
      `select sku, name, qty, unit_price_charged_minor, unit_price_gbp_minor, is_upsell
         from order_items where order_id = $1 order by id`,
      [id]
    );
    const refunds = await q(
      `select amount_charged_minor, amount_gbp_minor, nmi_refund_transaction_id, note, created_at
         from refunds where order_id = $1 order by created_at`,
      [id]
    );

    const { nmi_raw, idempotency_key, ...order } = o.rows[0]; // keep response lean
    return json(200, { ok: true, order, items: items.rows, refunds: refunds.rows });
  } catch (e) {
    console.error("get-order:", e);
    return json(500, { ok: false, error: "Query failed" });
  }
};
