// GET /api/get-orders?page=1&per=25&status=paid&from=2026-07-01&to=2026-07-31&q=NO-2607
// Auth required. q searches order_ref, customer email, and NMI transaction id.
const { q } = require("./_lib/db");
const { json } = require("./_lib/http");
const { isAuthed } = require("./_lib/auth");

const STATUSES = ["pending", "failed", "paid", "settled", "partially_refunded", "refunded", "voided", "chargeback"];

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false, error: "Unauthorized" });

  const p = event.queryStringParameters || {};
  const page = Math.max(1, parseInt(p.page || "1", 10) || 1);
  const per = Math.min(100, Math.max(1, parseInt(p.per || "25", 10) || 25));
  const status = STATUSES.includes(p.status) ? p.status : null;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(p.from || "") ? p.from : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(p.to || "") ? p.to : null;
  const search = (p.q || "").trim() || null;
  const tz = process.env.ADMIN_TZ || "Europe/London";

  try {
    const rows = await q(
      `select o.id, o.order_ref, o.status, o.charged_currency,
              o.total_charged_minor, o.total_gbp_minor, o.refunded_gbp_minor,
              o.nmi_transaction_id, o.created_at,
              c.email, c.name,
              (select count(*)::int from order_items oi where oi.order_id = o.id) as item_count,
              count(*) over()::int as total_count
         from orders o
         left join customers c on c.id = o.customer_id
        where ($1::text is null or o.status = $1)
          and ($2::date is null or (o.created_at at time zone $6)::date >= $2)
          and ($3::date is null or (o.created_at at time zone $6)::date <= $3)
          and ($4::text is null or o.order_ref ilike '%'||$4||'%'
                                or c.email ilike '%'||$4||'%'
                                or o.nmi_transaction_id ilike '%'||$4||'%')
        order by o.created_at desc
        limit $5 offset ${(page - 1) * per}`,
      [status, from, to, search, per, tz]
    );

    const total = rows.rows[0]?.total_count || 0;
    return json(200, {
      ok: true,
      page, per, total, pages: Math.max(1, Math.ceil(total / per)),
      orders: rows.rows.map(({ total_count, ...r }) => r),
    });
  } catch (e) {
    console.error("get-orders:", e);
    return json(500, { ok: false, error: "Query failed" });
  }
};
