// GET /api/get-dashboard-stats  — every dashboard aggregate in one round trip. Auth required.
// Revenue = NET GBP (total minus refunds) over statuses paid/settled/partially_refunded/refunded.
// Chargebacks, voids, pending and failed never count. Times bucketed in ADMIN_TZ (Europe/London).
const { q } = require("./_lib/db");
const { json } = require("./_lib/http");
const { isAuthed } = require("./_lib/auth");

const INCLUDED = ["paid", "settled", "partially_refunded", "refunded"];

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false, error: "Unauthorized" });
  const tz = process.env.ADMIN_TZ || "Europe/London";

  try {
    const [topline, byDay, byWeek, perProduct, attach] = await Promise.all([
      // revenue today / this week / this month + counts + AOV
      q(
        `with inc as (
           select total_gbp_minor - refunded_gbp_minor as net,
                  total_gbp_minor as gross,
                  (created_at at time zone $2) as local_ts
             from orders where status = any($1)
         )
         select
           coalesce(sum(net) filter (where local_ts::date = (now() at time zone $2)::date), 0)::bigint as revenue_today,
           coalesce(sum(net) filter (where date_trunc('week', local_ts) = date_trunc('week', now() at time zone $2)), 0)::bigint as revenue_week,
           coalesce(sum(net) filter (where date_trunc('month', local_ts) = date_trunc('month', now() at time zone $2)), 0)::bigint as revenue_month,
           coalesce(sum(net), 0)::bigint as revenue_all,
           count(*)::int as orders_all,
           (count(*) filter (where local_ts::date = (now() at time zone $2)::date))::int as orders_today,
           (count(*) filter (where date_trunc('month', local_ts) = date_trunc('month', now() at time zone $2)))::int as orders_month,
           case when count(*) > 0 then (sum(gross) / count(*))::bigint else 0 end as aov
         from inc`,
        [INCLUDED, tz]
      ),
      // daily net revenue + orders, last 30 days, zero-filled
      q(
        `select d.day::date as day,
                coalesce(sum(o.total_gbp_minor - o.refunded_gbp_minor), 0)::bigint as revenue,
                count(o.id)::int as orders
           from generate_series((now() at time zone $2)::date - 29, (now() at time zone $2)::date, '1 day') d(day)
           left join orders o on (o.created_at at time zone $2)::date = d.day and o.status = any($1)
          group by d.day order by d.day`,
        [INCLUDED, tz]
      ),
      // weekly net revenue + orders, last 12 ISO weeks, zero-filled
      q(
        `select w.week::date as week_start,
                coalesce(sum(o.total_gbp_minor - o.refunded_gbp_minor), 0)::bigint as revenue,
                count(o.id)::int as orders
           from generate_series(date_trunc('week', now() at time zone $2) - interval '11 weeks',
                                date_trunc('week', now() at time zone $2), '1 week') w(week)
           left join orders o on date_trunc('week', o.created_at at time zone $2) = w.week and o.status = any($1)
          group by w.week order by w.week`,
        [INCLUDED, tz]
      ),
      // units + net line revenue per product (all-time and last 30 days)
      q(
        `select oi.sku, oi.name,
                sum(oi.qty)::int as units_all,
                sum(oi.qty) filter (where o.created_at >= now() - interval '30 days')::int as units_30d,
                sum(oi.qty * oi.unit_price_gbp_minor)::bigint as revenue_all
           from order_items oi join orders o on o.id = oi.order_id
          where o.status = any($1)
          group by oi.sku, oi.name order by units_all desc`,
        [INCLUDED]
      ),
      // upsell attach rate: of orders containing a MAIN product, how many added an upsell item
      q(
        `with main_orders as (
           select distinct o.id, o.created_at
             from orders o
             join order_items oi on oi.order_id = o.id
             join products p on p.id = oi.product_id
            where o.status = any($1) and p.is_main
         ),
         upsold as (
           select distinct order_id from order_items where is_upsell
         )
         select count(*)::int as main_all,
                count(*) filter (where m.id in (select order_id from upsold))::int as attached_all,
                count(*) filter (where m.created_at >= now() - interval '30 days')::int as main_30d,
                count(*) filter (where m.created_at >= now() - interval '30 days'
                                   and m.id in (select order_id from upsold))::int as attached_30d
           from main_orders m`,
        [INCLUDED]
      ),
    ]);

    const t = topline.rows[0];
    const a = attach.rows[0];
    const rate = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null); // % to 1dp, null if no data

    return json(200, {
      ok: true,
      currency: "GBP",
      topline: {
        revenue_today_minor: Number(t.revenue_today),
        revenue_week_minor: Number(t.revenue_week),
        revenue_month_minor: Number(t.revenue_month),
        revenue_all_minor: Number(t.revenue_all),
        orders_today: t.orders_today,
        orders_month: t.orders_month,
        orders_all: t.orders_all,
        aov_minor: Number(t.aov),
        attach_rate_30d: rate(a.attached_30d, a.main_30d),
        attach_rate_all: rate(a.attached_all, a.main_all),
      },
      by_day: byDay.rows.map((r) => ({ day: r.day, revenue_minor: Number(r.revenue), orders: r.orders })),
      by_week: byWeek.rows.map((r) => ({ week_start: r.week_start, revenue_minor: Number(r.revenue), orders: r.orders })),
      per_product: perProduct.rows.map((r) => ({
        sku: r.sku, name: r.name,
        units_all: r.units_all, units_30d: r.units_30d || 0,
        revenue_all_minor: Number(r.revenue_all),
      })),
    });
  } catch (e) {
    console.error("get-dashboard-stats:", e);
    return json(500, { ok: false, error: "Stats query failed" });
  }
};
