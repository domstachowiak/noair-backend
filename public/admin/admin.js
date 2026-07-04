/* noair admin dashboard — zero dependencies. */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const API = "/api";

  /* ---------- utils ---------- */
  const SYM = { GBP: "£", USD: "$", CAD: "C$" };
  const money = (minor, ccy = "GBP") =>
    SYM[ccy] + (minor / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtDate = (iso) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

  let tT;
  function toast(m) {
    const t = $("#toast");
    t.textContent = m; t.classList.add("on");
    clearTimeout(tT); tT = setTimeout(() => t.classList.remove("on"), 2600);
  }

  async function api(path, opts = {}) {
    const res = await fetch(API + path, { credentials: "same-origin", ...opts });
    if (res.status === 401) { showLogin(); throw new Error("unauthorized"); }
    return res.json();
  }

  /* ---------- auth ---------- */
  function showLogin() { $("#login").classList.remove("hidden"); $("#app").classList.add("hidden"); }
  function showApp() { $("#login").classList.add("hidden"); $("#app").classList.remove("hidden"); }

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#loginBtn"); btn.disabled = true; $("#loginErr").classList.add("hidden");
    try {
      const r = await fetch(API + "/login", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("#pw").value }),
      }).then((r) => r.json());
      if (r.ok) { $("#pw").value = ""; showApp(); boot(); }
      else { $("#loginErr").textContent = r.error || "Wrong password"; $("#loginErr").classList.remove("hidden"); }
    } catch { $("#loginErr").textContent = "Network error"; $("#loginErr").classList.remove("hidden"); }
    btn.disabled = false;
  });

  $("#logoutBtn").addEventListener("click", async () => {
    await fetch(API + "/logout", { method: "POST", credentials: "same-origin" });
    showLogin();
  });

  /* ---------- stats + chart ---------- */
  let stats = null, chartMode = "day";

  function renderStats() {
    const t = stats.topline;
    $("#sToday").textContent = money(t.revenue_today_minor);
    $("#sTodayOrders").textContent = t.orders_today ? `${t.orders_today} order${t.orders_today === 1 ? "" : "s"}` : "";
    $("#sWeek").textContent = money(t.revenue_week_minor);
    $("#sMonth").textContent = money(t.revenue_month_minor);
    $("#sMonthOrders").textContent = t.orders_month ? `${t.orders_month} orders` : "";
    $("#sOrders").textContent = t.orders_all.toLocaleString("en-GB");
    $("#sAov").textContent = money(t.aov_minor);
    $("#sAttach").textContent = t.attach_rate_30d == null ? "—" : t.attach_rate_30d + "%";
    $("#sAttachAll").textContent = t.attach_rate_all == null ? "" : `all-time ${t.attach_rate_all}%`;
  }

  function renderChart() {
    const rows = chartMode === "day" ? stats.by_day : stats.by_week;
    const labels = rows.map((r, i) => {
      const d = new Date(chartMode === "day" ? r.day : r.week_start);
      const lbl = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
      return chartMode === "day" ? (i % 5 === 0 || i === rows.length - 1 ? lbl : "") : lbl;
    });
    const vals = rows.map((r) => r.revenue_minor);
    const W = 900, H = 260, padL = 10, padB = 26, padT = 24;
    const max = Math.max(...vals, 1);
    const bw = (W - padL * 2) / rows.length;
    let bars = "";
    rows.forEach((r, i) => {
      const h = Math.round(((H - padB - padT) * vals[i]) / max);
      const x = padL + i * bw, y = H - padB - h;
      const title = `${chartMode === "day" ? r.day : "wk " + r.week_start}: ${money(vals[i])} · ${r.orders} orders`;
      bars += `<rect class="bar" x="${(x + bw * 0.15).toFixed(1)}" y="${y}" width="${(bw * 0.7).toFixed(1)}" height="${Math.max(h, vals[i] > 0 ? 2 : 0)}" rx="3"><title>${esc(title)}</title></rect>`;
      if (labels[i]) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(labels[i])}</text>`;
      if (vals[i] > 0 && (chartMode === "week" || rows.length <= 14))
        bars += `<text class="val" x="${(x + bw / 2).toFixed(1)}" y="${y - 6}" text-anchor="middle">${esc(money(vals[i]).replace(".00", ""))}</text>`;
    });
    $("#chart").innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
        <defs><linearGradient id="sungrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#F08038"/><stop offset="1" stop-color="#C7551D"/>
        </linearGradient></defs>
        <line x1="${padL}" y1="${H - padB}" x2="${W - padL}" y2="${H - padB}" stroke="rgba(43,38,32,.2)"/>
        ${bars}
      </svg>`;
  }

  $("#chartToggle").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    chartMode = b.dataset.mode;
    $("#chartToggle").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    renderChart();
  });

  function renderProducts() {
    $("#prodTable tbody").innerHTML = stats.per_product.map((p) => `
      <tr><td>${esc(p.name)} <span class="muted">· ${esc(p.sku)}</span></td>
      <td class="num">${p.units_30d}</td><td class="num">${p.units_all}</td>
      <td class="num">${money(p.revenue_all_minor)}</td></tr>`).join("") ||
      `<tr><td colspan="4" class="muted">No sales yet</td></tr>`;
  }

  /* ---------- orders table ---------- */
  let page = 1, pages = 1;

  async function loadOrders() {
    const params = new URLSearchParams({ page, per: 25 });
    if ($("#fSearch").value.trim()) params.set("q", $("#fSearch").value.trim());
    if ($("#fStatus").value) params.set("status", $("#fStatus").value);
    if ($("#fFrom").value) params.set("from", $("#fFrom").value);
    if ($("#fTo").value) params.set("to", $("#fTo").value);
    const r = await api("/get-orders?" + params);
    if (!r.ok) return toast(r.error || "Failed to load orders");
    pages = r.pages;
    $("#pgInfo").textContent = `${r.page} / ${r.pages} — ${r.total} orders`;
    $("#pgPrev").disabled = r.page <= 1;
    $("#pgNext").disabled = r.page >= r.pages;
    $("#ordTable tbody").innerHTML = r.orders.map((o) => `
      <tr data-id="${o.id}">
        <td data-l="Ref" class="ref">${esc(o.order_ref)}</td>
        <td data-l="Date" class="muted">${fmtDate(o.created_at)}</td>
        <td data-l="Customer">${esc(o.email || "—")}</td>
        <td data-l="Status"><span class="badge ${esc(o.status)}">${esc(o.status.replace("_", " "))}</span></td>
        <td data-l="Items" class="num">${o.item_count}</td>
        <td data-l="Charged" class="num">${money(o.total_charged_minor, o.charged_currency)}</td>
        <td data-l="GBP" class="num">${money(o.total_gbp_minor - o.refunded_gbp_minor)}</td>
      </tr>`).join("") ||
      `<tr><td colspan="7" class="muted">No orders match</td></tr>`;
  }

  $("#fGo").addEventListener("click", () => { page = 1; loadOrders(); });
  $("#fSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") { page = 1; loadOrders(); } });
  $("#pgPrev").addEventListener("click", () => { if (page > 1) { page--; loadOrders(); } });
  $("#pgNext").addEventListener("click", () => { if (page < pages) { page++; loadOrders(); } });
  $("#ordTable").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr) openDetail(tr.dataset.id);
  });

  /* ---------- order detail + refund ---------- */
  function closeDetail() { $("#detail").classList.add("hidden"); $("#scrim").classList.add("hidden"); }
  $("#dClose").addEventListener("click", closeDetail);
  $("#scrim").addEventListener("click", closeDetail);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDetail(); });

  async function openDetail(id) {
    const r = await api("/get-order?id=" + id);
    if (!r.ok) return toast(r.error || "Failed to load order");
    const { order: o, items, refunds } = r;
    const ccy = o.charged_currency;
    const b = o.billing || {};
    const remaining = o.total_charged_minor - o.refunded_charged_minor;
    const refundable = ["paid", "settled", "partially_refunded"].includes(o.status) && remaining > 0;

    $("#dRef").textContent = o.order_ref;
    $("#dDate").textContent = fmtDate(o.created_at);
    $("#dBody").innerHTML = `
      <div class="d-sec"><h4>Status</h4>
        <span class="badge ${esc(o.status)}">${esc(o.status.replace("_", " "))}</span></div>

      <div class="d-sec"><h4>Items</h4>
        ${items.map((i) => `<div class="d-item"><span>${i.qty} × ${esc(i.name)}${i.is_upsell ? '<span class="up">upsell</span>' : ""}</span><span>${money(i.unit_price_charged_minor * i.qty, ccy)}</span></div>`).join("")}
      </div>

      <div class="d-sec"><h4>Amounts</h4>
        <div class="d-row"><span class="k">Subtotal</span><span class="v">${money(o.subtotal_charged_minor, ccy)}</span></div>
        <div class="d-row"><span class="k">Shipping</span><span class="v">${money(o.shipping_charged_minor, ccy)}</span></div>
        <div class="d-row"><span class="k">Tax</span><span class="v">${money(o.tax_charged_minor, ccy)}</span></div>
        <div class="d-row"><span class="k">Total charged</span><span class="v"><b>${money(o.total_charged_minor, ccy)}</b></span></div>
        <div class="d-row"><span class="k">GBP value</span><span class="v">${money(o.total_gbp_minor)}</span></div>
        ${o.refunded_charged_minor > 0 ? `<div class="d-row"><span class="k">Refunded</span><span class="v">−${money(o.refunded_charged_minor, ccy)}</span></div>` : ""}
      </div>

      <div class="d-sec"><h4>Customer</h4>
        <div class="d-row"><span class="k">Email</span><span class="v">${esc(o.email || "—")}</span></div>
        <div class="d-row"><span class="k">Name</span><span class="v">${esc(o.customer_name || "—")}</span></div>
        ${b.address1 ? `<div class="d-row"><span class="k">Address</span><span class="v">${esc([b.address1, b.address2, b.city, b.state, b.zip, b.country].filter(Boolean).join(", "))}</span></div>` : ""}
      </div>

      <div class="d-sec"><h4>Payment</h4>
        <div class="d-row"><span class="k">NMI txn</span><span class="v mono">${esc(o.nmi_transaction_id || "—")}</span></div>
        <div class="d-row"><span class="k">Auth code</span><span class="v mono">${esc(o.nmi_auth_code || "—")}</span></div>
        <div class="d-row"><span class="k">Currency</span><span class="v">${esc(ccy)}</span></div>
      </div>

      ${refunds.length ? `<div class="d-sec"><h4>Refund history</h4>
        ${refunds.map((rf) => `<div class="d-row"><span class="k">${fmtDate(rf.created_at)}</span><span class="v">−${money(rf.amount_charged_minor, ccy)}${rf.note ? ` · ${esc(rf.note)}` : ""}</span></div>`).join("")}</div>` : ""}

      ${refundable ? `<div class="d-sec"><h4>Refund</h4>
        <div class="d-actions">
          <input id="rfAmount" type="number" step="0.01" min="0.01" max="${(remaining / 100).toFixed(2)}"
                 placeholder="Amount (${SYM[ccy]}) — blank = full ${money(remaining, ccy)}">
          <button id="rfBtn" class="btn-sun danger">Refund this order</button>
        </div></div>` : ""}
    `;
    $("#detail").classList.remove("hidden");
    $("#scrim").classList.remove("hidden");

    const rfBtn = $("#rfBtn");
    if (rfBtn) rfBtn.addEventListener("click", async () => {
      const raw = $("#rfAmount").value.trim();
      const amountMinor = raw ? Math.round(parseFloat(raw) * 100) : remaining;
      if (!Number.isInteger(amountMinor) || amountMinor < 1 || amountMinor > remaining)
        return toast("Invalid refund amount");
      // confirm step
      if (!confirm(`Refund ${money(amountMinor, ccy)} to ${o.email || "customer"} on ${o.order_ref}?\nThis calls NMI and cannot be undone.`)) return;
      rfBtn.disabled = true; rfBtn.textContent = "Refunding…";
      try {
        const res = await api("/refund", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_id: o.id, amount_minor: amountMinor }),
        });
        if (res.ok) {
          toast(`Refunded ${money(res.refunded_minor, ccy)} — now ${res.status.replace("_", " ")}`);
          closeDetail(); loadOrders(); loadStats();
        } else {
          toast(res.error || "Refund failed");
          rfBtn.disabled = false; rfBtn.textContent = "Refund this order";
        }
      } catch {
        toast("Refund failed — network error");
        rfBtn.disabled = false; rfBtn.textContent = "Refund this order";
      }
    });
  }

  /* ---------- boot ---------- */
  async function loadStats() {
    const r = await api("/get-dashboard-stats");
    if (!r.ok) return toast(r.error || "Failed to load stats");
    stats = r; renderStats(); renderChart(); renderProducts();
  }
  async function boot() { await Promise.all([loadStats(), loadOrders()]); }

  // session probe: if the cookie is valid this succeeds silently
  api("/get-dashboard-stats")
    .then((r) => { if (r.ok) { stats = r; showApp(); renderStats(); renderChart(); renderProducts(); loadOrders(); } else showLogin(); })
    .catch(() => showLogin());
})();
