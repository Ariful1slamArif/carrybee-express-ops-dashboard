const dataFiles = ["customers", "riders", "orders", "order_logs"];
const state = { view: "overview", data: null, range: null };
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const fmt = (n) => new Intl.NumberFormat("en-US").format(n || 0);
const pct = (n) => `${(n * 100).toFixed(1)}%`;
const day = (value) => String(value || "").slice(0, 10);
const hours = (order) => (Date.parse(order.closedAt) - Date.parse(order.pickedAt)) / 36e5;
const csvCell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;

const sqlItems = [
  { title: "Delivery success, daily returns & SLA breaches", result: "67.6% delivered · 28.55% daily returns · 282 breaches", note: "Closed consignments only. Success rate is deliveries / all orders. Daily return ratio is averaged across active close dates. An order breaches when elapsed pickup-to-close time exceeds 24 hours on a same-city route or 48 hours across cities.", sql: `WITH totals AS (
  SELECT COUNT(*) AS all_orders,
         COUNT(*) FILTER (WHERE order_status = 'Delivery') AS delivered_orders,
         COUNT(*) FILTER (
           WHERE EXTRACT(EPOCH FROM (order_delivery_date - order_pickup_date)) / 3600
             > CASE WHEN pickup_city = delivery_city THEN 24 ELSE 48 END
         ) AS sla_breaches
  FROM orders
), daily AS (
  SELECT order_delivery_date::date AS close_date,
         COUNT(*) FILTER (WHERE order_status = 'Return')::numeric / COUNT(*) AS return_ratio
  FROM orders
  GROUP BY order_delivery_date::date
)
SELECT delivered_orders,
       ROUND(100.0 * delivered_orders / NULLIF(all_orders, 0), 1) AS success_rate_pct,
       (SELECT ROUND(100 * AVG(return_ratio), 2) FROM daily) AS average_daily_return_ratio_pct,
       sla_breaches
FROM totals;` },
  { title: "Repeat customers in the latest seven days", result: "22 customers", note: "The seven calendar dates ending on the dataset's maximum order_delivery_date. 'Received' means the final order status is Delivery; customers need at least two successful deliveries in that window.", sql: `WITH latest AS (
  SELECT MAX(order_delivery_date)::date AS max_day FROM orders
)
SELECT COUNT(*) AS repeat_customers
FROM (
  SELECT customer_id
  FROM orders CROSS JOIN latest
  WHERE order_status = 'Delivery'
    AND order_delivery_date::date BETWEEN max_day - 6 AND max_day
  GROUP BY customer_id
  HAVING COUNT(*) > 1
) AS repeats;` },
  { title: "Registered city vs delivery city", result: "66 customers", note: "Distinct customers with at least one completed delivery to a city different from the city at the end of their registered address (area, zone, city). Customer names and address detail are not needed for this comparison.", sql: `WITH customer_city AS (
  SELECT id AS customer_id,
         TRIM(SPLIT_PART(address, ',', 3)) AS registered_city
  FROM customers
)
SELECT COUNT(DISTINCT o.customer_id) AS customers_with_city_mismatch
FROM orders AS o
JOIN customer_city AS c USING (customer_id)
WHERE o.order_status = 'Delivery'
  AND LOWER(TRIM(o.delivery_city)) <> LOWER(c.registered_city);` },
  { title: "Top three riders in each delivery city", result: "Ranked by successful deliveries", note: "Only orders with final status Delivery are counted. Ties share a rank; alphabetical rider ID provides a stable display order.", sql: `WITH rider_city AS (
  SELECT o.delivery_city, o.delivery_man_id, dm.name AS delivery_man_name,
         COUNT(*) AS delivered_orders,
         DENSE_RANK() OVER (
           PARTITION BY o.delivery_city
           ORDER BY COUNT(*) DESC
         ) AS city_rank
  FROM orders AS o
  JOIN delivery_men AS dm ON dm.id = o.delivery_man_id
  WHERE o.order_status = 'Delivery'
  GROUP BY o.delivery_city, o.delivery_man_id, dm.name
)
SELECT delivery_city, delivery_man_id, delivery_man_name, delivered_orders
FROM rider_city
WHERE city_rank <= 3
ORDER BY delivery_city, city_rank, delivery_man_id;` },
  { title: "Riders with longer tenure & high return ratio", result: "32 riders", note: "Tenure is measured at the maximum order_delivery_date in the dataset. Return ratio = returned orders / all orders assigned to the rider. Both thresholds are strict: >30 days and >20%.", sql: `WITH latest AS (
  SELECT MAX(order_delivery_date)::date AS max_day FROM orders
), rider_stats AS (
  SELECT dm.id AS delivery_man_id, dm.name AS delivery_man_name,
         dm.working_area,
         (latest.max_day - dm.joining_date::date) AS tenure_days,
         COUNT(o.order_id) AS total_orders,
         COUNT(*) FILTER (WHERE o.order_status = 'Return') AS returned_orders,
         COUNT(*) FILTER (WHERE o.order_status = 'Return')::numeric
           / NULLIF(COUNT(o.order_id), 0) AS return_ratio
  FROM delivery_men AS dm CROSS JOIN latest
  LEFT JOIN orders AS o ON o.delivery_man_id = dm.id
  GROUP BY dm.id, dm.name, dm.working_area, dm.joining_date, latest.max_day
)
SELECT delivery_man_id, delivery_man_name, working_area, tenure_days,
       total_orders, returned_orders, ROUND(100 * return_ratio, 1) AS return_ratio_pct
FROM rider_stats
WHERE tenure_days > 30 AND return_ratio > 0.20
ORDER BY return_ratio DESC, total_orders DESC;` },
  { title: "City-change orders & final outcome", result: "111 orders · 26 returned", note: "One event per flagged order in the supplied logs. The reason is text after 'Reason:'. Aging uses pickup to final close. SLA uses the pickup/delivery cities in orders.xlsx; see the route-change detail for the source trail.", sql: `WITH city_changes AS (
  SELECT DISTINCT ON (order_id)
         order_id,
         NULLIF(BTRIM(SPLIT_PART(description, 'Reason:', 2)), '') AS city_change_reason
  FROM order_logs
  WHERE description ILIKE '%City Change processed.%'
  ORDER BY order_id, log_creation_time
)
SELECT o.order_id, cc.city_change_reason,
       o.order_status AS final_status,
       ROUND(EXTRACT(EPOCH FROM (o.order_delivery_date - o.order_pickup_date)) / 3600, 1) AS aging_hours,
       (EXTRACT(EPOCH FROM (o.order_delivery_date - o.order_pickup_date)) / 3600
         > CASE WHEN o.pickup_city = o.delivery_city THEN 24 ELSE 48 END) AS sla_breached
FROM city_changes AS cc
JOIN orders AS o USING (order_id)
ORDER BY o.order_id;

-- Count city-change orders ultimately returned:
WITH city_changes AS (
  SELECT DISTINCT order_id FROM order_logs
  WHERE description ILIKE '%City Change processed.%'
)
SELECT COUNT(*) AS returned_after_city_change
FROM city_changes AS cc JOIN orders AS o USING (order_id)
WHERE o.order_status = 'Return';` }
];

async function loadData() {
  let d = window.CARRYBEE_DATA;
  if (!d) {
    const entries = await Promise.all(dataFiles.map(async (name) => [name, await fetch(`data/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`${name}.json could not be loaded`);
      return r.json();
    })]));
    d = Object.fromEntries(entries);
  }
  const customers = new Map(d.customers.map((x) => [x.id, x]));
  const riders = new Map(d.riders.map((x) => [x.id, x]));
  const orders = d.orders.map((x) => ({ ...x, registeredCity: customers.get(x.customerId)?.registeredCity || "Unknown", rider: riders.get(x.riderId) }));
  const orderMap = new Map(orders.map((x) => [x.id, x]));
  const changes = d.order_logs.filter((x) => /city change processed\./i.test(x.description)).map((log) => {
    const order = orderMap.get(log.orderId);
    const reason = log.description.match(/Reason:\s*(.*)$/i)?.[1]?.trim() || "Reason not recorded";
    return { orderId: log.orderId, reason, status: order?.status || "Unknown", hours: order ? hours(order) : NaN,
      sla: order ? hours(order) > (order.pickupCity === order.deliveryCity ? 24 : 48) : false,
      pickupCity: order?.pickupCity || log.city, deliveryCity: order?.deliveryCity || "Unknown", closedAt: order?.closedAt || log.createdAt };
  }).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  state.data = { ...d, orders, changes };
  state.range = { from: orders.reduce((m, o) => day(o.closedAt) < m ? day(o.closedAt) : m, "9999-12-31"), to: orders.reduce((m, o) => day(o.closedAt) > m ? day(o.closedAt) : m, "0000-01-01") };
  initializeControls();
  renderAll();
}

function initializeControls() {
  const { data, range } = state;
  const select = $("#city-filter");
  [...new Set(data.orders.map((o) => o.deliveryCity))].sort().forEach((city) => select.add(new Option(city, city)));
  $("#from-date").value = range.from;
  $("#to-date").value = range.to;
  $("#from-date").min = $("#to-date").min = range.from;
  $("#from-date").max = $("#to-date").max = range.to;
  $("#as-of-label").textContent = `AS OF ${range.to}`;
  $("#range-readout").textContent = `${range.from} — ${range.to}`;
  $("#date-window").textContent = `${range.from} TO ${range.to}`;
  $("#city-change-count").textContent = fmt(data.changes.length);
}

function getOrders({ city = $("#city-filter").value, from = $("#from-date").value, to = $("#to-date").value } = {}) {
  return state.data.orders.filter((o) => (city === "all" || o.deliveryCity === city) && day(o.closedAt) >= from && day(o.closedAt) <= to);
}
function svgSpark(rows) {
  const values = rows.map((x) => x.total);
  const max = Math.max(1, ...values), width = 72, height = 24, step = width / Math.max(1, values.length - 1);
  const points = values.map((v, i) => `${i * step},${height - (v / max) * (height - 4)}`).join(" ");
  return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline points="${points}" fill="none" stroke="#e88d54" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
function dailyGroups(orders) {
  const by = new Map();
  orders.forEach((o) => {
    const key = day(o.closedAt);
    if (!by.has(key)) by.set(key, { date: key, Delivery: 0, Return: 0, Lost: 0, total: 0 });
    by.get(key)[o.status] = (by.get(key)[o.status] || 0) + 1;
    by.get(key).total++;
  });
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}
function renderOverview() {
  const orders = getOrders();
  const delivered = orders.filter((o) => o.status === "Delivery").length;
  const returned = orders.filter((o) => o.status === "Return").length;
  const lost = orders.filter((o) => o.status === "Lost").length;
  const breaches = orders.filter((o) => hours(o) > (o.pickupCity === o.deliveryCity ? 24 : 48)).length;
  const days = dailyGroups(orders);
  const dailyReturnRate = days.filter((x) => x.total).map((x) => x.Return / x.total);
  const avgReturns = dailyReturnRate.length ? dailyReturnRate.reduce((a, b) => a + b, 0) / dailyReturnRate.length : 0;
  $("#kpi-orders").textContent = fmt(orders.length);
  $("#kpi-success").innerHTML = `${pct(orders.length ? delivered / orders.length : 0).replace("%", "")}<small>%</small>`;
  $("#kpi-breaches").textContent = fmt(breaches);
  $("#kpi-returns").innerHTML = `${pct(avgReturns).replace("%", "")}<small>%</small>`;
  $("#kpi-delivered-count").textContent = `${fmt(delivered)} delivered`;
  $("#kpi-breach-rate").textContent = `${pct(orders.length ? breaches / orders.length : 0)} of orders`;
  $("#kpi-return-count").textContent = `${fmt(returned)} returns`;
  $("#kpi-order-note").textContent = `${fmt(days.length)} active days`;
  $("#success-progress").style.width = `${orders.length ? (delivered / orders.length) * 100 : 0}%`;
  $("#breach-progress").style.width = `${orders.length ? (breaches / orders.length) * 100 : 0}%`;
  $("#filter-result").textContent = `${fmt(orders.length)} consignments`;
  $("#spark-orders").innerHTML = svgSpark(days.slice(-12));
  $("#trend-total").textContent = `${fmt(delivered)} delivered · ${fmt(returned)} returned · ${fmt(lost)} lost`;
  renderTrend(days);
  renderMix(delivered, returned, lost);
  renderCities(orders);
  renderWatch(orders);
}

function renderTrend(days) {
  const wrap = $("#trend-chart");
  if (!days.length) { wrap.innerHTML = '<div class="city-empty">No orders match this date window.</div>'; return; }
  const width = Math.max(440, wrap.clientWidth || 600), height = 174, left = 31, right = 9, top = 8, bottom = 23;
  const plotW = width - left - right, plotH = height - top - bottom, max = Math.max(1, ...days.map((x) => x.total));
  const nTicks = 3, tickMax = Math.ceil(max / nTicks), chartMax = tickMax * nTicks;
  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily order volume by outcome">`;
  for (let i = 0; i <= nTicks; i++) {
    const value = i * tickMax, y = top + plotH - (value / chartMax) * plotH;
    svg += `<line class="chart-grid" x1="${left}" y1="${y}" x2="${width - right}" y2="${y}"/><text class="chart-tick" x="${left - 7}" y="${y + 3}" text-anchor="end">${value}</text>`;
  }
  const band = plotW / days.length, barW = Math.max(2, Math.min(12, band * .57));
  const colors = { Delivery: "#83b991", Return: "#e99b6d", Lost: "#bdc8c3" };
  days.forEach((d, i) => {
    const x = left + band * i + (band - barW) / 2;
    let yBottom = top + plotH;
    ["Delivery", "Return", "Lost"].forEach((key) => {
      const h = (d[key] / chartMax) * plotH;
      if (!h) return;
      yBottom -= h;
      svg += `<rect x="${x}" y="${yBottom}" width="${barW}" height="${Math.max(1, h)}" rx="${Math.min(2, barW / 3)}" fill="${colors[key]}"/>`;
    });
    svg += `<rect class="chart-hover" x="${left + band * i}" y="${top}" width="${band}" height="${plotH}" data-date="${d.date}" data-total="${d.total}" data-delivery="${d.Delivery}" data-return="${d.Return}" data-lost="${d.Lost}"/>`;
    if (days.length < 15 || i % Math.ceil(days.length / 8) === 0 || i === days.length - 1) {
      const label = new Date(`${d.date}T00:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
      svg += `<text class="chart-tick" x="${left + band * i + band / 2}" y="${height - 5}" text-anchor="middle">${label}</text>`;
    }
  });
  svg += "</svg><div class=\"chart-tooltip\"></div>";
  wrap.innerHTML = svg;
  const tip = $(".chart-tooltip", wrap);
  $$(".chart-hover", wrap).forEach((hit) => {
    hit.addEventListener("mousemove", (event) => {
      const r = wrap.getBoundingClientRect();
      tip.style.display = "block";
      tip.style.left = `${Math.min(r.width - 125, Math.max(5, event.clientX - r.left + 7))}px`;
      tip.style.top = `${Math.max(3, event.clientY - r.top - 31)}px`;
      tip.textContent = `${hit.dataset.date} · ${hit.dataset.delivery} delivered / ${hit.dataset.return} returns / ${hit.dataset.lost} lost`;
    });
    hit.addEventListener("mouseleave", () => tip.style.display = "none");
  });
}
function renderMix(delivered, returned, lost) {
  const total = delivered + returned + lost;
  const d = total ? delivered / total * 100 : 0, r = total ? returned / total * 100 : 0;
  $("#status-donut").style.background = `conic-gradient(#83ba91 0 ${d}%, #e89a68 ${d}% ${d + r}%, #b9c6bf ${d + r}% 100%)`;
  $("#donut-total").textContent = fmt(total);
  const items = [["Delivered", delivered, "#83ba91"], ["Returned", returned, "#e89a68"], ["Lost", lost, "#b9c6bf"]];
  $("#status-legend").innerHTML = items.map(([label, value, color]) => `<div class="mix-row"><i style="background:${color}"></i><span>${label}</span><b>${total ? pct(value / total) : "0.0%"}</b></div>`).join("");
  const headline = returned > delivered * .35 ? "Returns are running warm" : "Most parcels found home";
  const copy = returned > delivered * .35 ? `${fmt(returned)} returns in the current view. Check the rider and city boards for a route-level pattern.` : `${pct(total ? delivered / total : 0)} reached a successful delivery outcome in the current view.`;
  $("#mix-note-title").textContent = headline;
  $("#mix-note").textContent = copy;
}
function renderCities(orders) {
  const counts = new Map();
  orders.filter((o) => o.status === "Delivery").forEach((o) => counts.set(o.deliveryCity, (counts.get(o.deliveryCity) || 0) + 1));
  const rows = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const max = rows[0]?.[1] || 1;
  $("#city-chart").innerHTML = rows.slice(0, 9).map(([city, n], i) => `<div class="city-row"><span class="city-name">${city}</span><div class="city-track"><div class="city-fill ${i === 0 ? "top" : ""}" style="width:${n / max * 100}%"></div></div><span class="city-count">${n}</span></div>`).join("") || '<div class="city-empty">No deliveries in this scope.</div>';
}
function renderWatch(orders) {
  const currentIds = new Set(orders.map((o) => o.id));
  const changes = state.data.changes.filter((c) => currentIds.has(c.orderId));
  const mismatch = new Set(orders.filter((o) => o.status === "Delivery" && o.registeredCity.toLowerCase() !== o.deliveryCity.toLowerCase()).map((o) => o.customerId));
  const late = orders.filter((o) => hours(o) > (o.pickupCity === o.deliveryCity ? 24 : 48));
  const topLateCity = [...new Set(late.map((o) => o.deliveryCity))].map((city) => [city, late.filter((o) => o.deliveryCity === city).length]).sort((a, b) => b[1] - a[1])[0];
  const items = [
    ["01", "SLA misses in this view", `${fmt(late.length)} orders crossed their city allowance`, `${pct(orders.length ? late.length / orders.length : 0)}`],
    ["02", "Customers delivered out of city", `${fmt(mismatch.size)} distinct customer accounts`, "ADDRESS"],
    ["03", "City-change orders returned", `${fmt(changes.filter((c) => c.status === "Return").length)} of ${fmt(changes.length)} flagged consignments`, topLateCity ? `${topLateCity[0].toUpperCase()} / ${topLateCity[1]} LATE` : "ROUTE LOG"]
  ];
  $("#watch-list").innerHTML = items.map(([n, title, subtitle, value]) => `<div class="watch-item"><span class="watch-number">${n}</span><div><b>${title}</b><small>${subtitle}</small></div><strong>${value}</strong></div>`).join("");
}

function allRiderRows() {
  const orders = getOrders();
  const by = new Map();
  orders.forEach((o) => {
    if (!by.has(o.riderId)) by.set(o.riderId, { rider: o.rider, total: 0, delivered: 0, returned: 0, lost: 0 });
    const x = by.get(o.riderId); x.total++; x[o.status === "Delivery" ? "delivered" : o.status === "Return" ? "returned" : "lost"]++;
  });
  const latest = state.range.to;
  return [...by.values()].map((x) => ({ ...x, rate: x.total ? x.returned / x.total : 0, tenure: x.rider ? Math.floor((Date.parse(`${latest}T00:00:00`) - Date.parse(`${day(x.rider.joinedAt)}T00:00:00`)) / 864e5) : 0 }))
    .sort((a, b) => b.delivered - a.delivered || a.rider.name.localeCompare(b.rider.name));
}
function renderRiders() {
  const rows = allRiderRows(), high = rows.filter((x) => x.tenure > 30 && x.rate > .2);
  $("#rider-summary").innerHTML = `<div class="summary-tile"><span>RIDERS IN SCOPE</span><b>${fmt(rows.length)}</b><small>Assigned at least one order</small></div><div class="summary-tile"><span>DELIVERED ORDERS</span><b>${fmt(rows.reduce((s, r) => s + r.delivered, 0))}</b><small>Across selected cities and dates</small></div><div class="summary-tile"><span>WATCHLIST</span><b>${fmt(high.length)}</b><small>Tenure &gt;30 days · return ratio &gt;20%</small></div>`;
  const query = $("#rider-search").value.trim().toLowerCase();
  const visible = rows.filter((x) => `${x.rider.name} ${x.rider.id} ${x.rider.workingArea}`.toLowerCase().includes(query));
  $("#rider-table").innerHTML = visible.map((x) => `<tr><td><span class="rider-name">${x.rider.name}</span><span class="rider-id">#${x.rider.id}</span></td><td>${x.rider.workingArea}</td><td class="deliveries-cell">${fmt(x.delivered)}</td><td>${fmt(x.returned)}</td><td><span class="rate-chip ${x.rate > .2 ? "high" : ""}">${pct(x.rate)}</span></td><td>${fmt(x.tenure)} days</td></tr>`).join("") || '<tr class="empty-row"><td colspan="6">No riders match that search.</td></tr>';
  $("#rider-count").textContent = `${fmt(visible.length)} RIDERS`;
}
function renderChanges() {
  const query = $("#change-search").value.trim().toLowerCase(), status = $("#change-status").value;
  const changes = state.data.changes;
  const returned = changes.filter((c) => c.status === "Return").length;
  const breached = changes.filter((c) => c.sla).length;
  $("#exception-summary").innerHTML = `<div class="summary-tile"><span>CITY-CHANGE ORDERS</span><b>${fmt(changes.length)}</b><small>Unique orders flagged in logs</small></div><div class="summary-tile"><span>ULTIMATELY RETURNED</span><b>${fmt(returned)}</b><small>${pct(changes.length ? returned / changes.length : 0)} of city-change orders</small></div><div class="summary-tile"><span>ALSO BREACHED SLA</span><b>${fmt(breached)}</b><small>Using pickup to final close</small></div>`;
  const visible = changes.filter((c) => (status === "all" || c.status === status) && `${c.orderId} ${c.reason} ${c.pickupCity} ${c.deliveryCity}`.toLowerCase().includes(query));
  $("#change-table").innerHTML = visible.map((c) => `<tr><td class="deliveries-cell">#${c.orderId}</td><td>${c.reason}</td><td><span class="rate-chip ${c.status === "Return" || c.status === "Lost" ? "high" : ""}">${c.status}</span></td><td>${Number.isFinite(c.hours) ? `${c.hours.toFixed(1)} h` : "—"}</td><td><span class="rate-chip ${c.sla ? "high" : ""}">${c.sla ? "BREACH" : "WITHIN SLA"}</span></td></tr>`).join("") || '<tr class="empty-row"><td colspan="5">No city-change orders match those filters.</td></tr>';
}
function renderSql() {
  $("#sql-cards").innerHTML = sqlItems.map((item, i) => `<article class="sql-card"><div class="sql-head"><span class="sql-number">${String(i + 1).padStart(2, "0")}</span><span class="sql-title">${item.title}</span><span class="sql-result">${item.result}</span></div><div class="sql-body"><div class="sql-code"><button class="sql-copy" data-copy="${i}">COPY</button><pre>${escapeHtml(item.sql)}</pre></div><div class="sql-note"><b>ASSUMPTION / RESULT</b>${item.note}</div></div></article>`).join("");
}
function escapeHtml(value) { return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function renderAll() { if (!state.data) return; renderOverview(); renderRiders(); renderChanges(); renderSql(); }
function showView(name) {
  state.view = name;
  $$(".view").forEach((x) => x.classList.toggle("active", x.id === `view-${name}`));
  $$(".nav-item").forEach((x) => x.classList.toggle("active", x.dataset.view === name));
  const titles = { overview: "Dispatch overview", riders: "Rider board", exceptions: "City changes", sql: "SQL notebook" };
  $("#crumb-title").textContent = titles[name];
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (name === "overview") requestAnimationFrame(() => state.data && renderTrend(dailyGroups(getOrders())));
}
let toastTimer;
function toast(message) { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2200); }
async function copySql(index) { try { await navigator.clipboard.writeText(sqlItems[index].sql); toast("Query copied to clipboard"); } catch { toast("Clipboard access is unavailable in this browser"); } }
function downloadCsv(name, rows) {
  const text = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name }); a.click(); URL.revokeObjectURL(url);
}
function exportOrders() {
  const orders = getOrders();
  const headers = ["order_id", "order_status", "customer_id", "delivery_man_id", "pickup_city", "delivery_city", "order_pickup_date", "order_delivery_date", "aging_hours", "sla_breached"];
  downloadCsv("carrybee-filtered-orders.csv", [headers, ...orders.map((o) => [o.id, o.status, o.customerId, o.riderId, o.pickupCity, o.deliveryCity, o.pickedAt, o.closedAt, hours(o).toFixed(2), hours(o) > (o.pickupCity === o.deliveryCity ? 24 : 48)])]);
}
function exportChanges() {
  const rows = state.data.changes.filter((c) => $("#change-status").value === "all" || c.status === $("#change-status").value).filter((c) => `${c.orderId} ${c.reason}`.toLowerCase().includes($("#change-search").value.trim().toLowerCase()));
  downloadCsv("carrybee-city-changes.csv", [["order_id", "city_change_reason", "final_status", "aging_hours", "sla_breached"], ...rows.map((c) => [c.orderId, c.reason, c.status, c.hours.toFixed(2), c.sla])]);
}

document.addEventListener("click", (event) => {
  const nav = event.target.closest("[data-view]"); if (nav) showView(nav.dataset.view);
  const jump = event.target.closest("[data-jump]"); if (jump) { event.preventDefault(); showView(jump.dataset.jump); }
  const copy = event.target.closest("[data-copy]"); if (copy) copySql(Number(copy.dataset.copy));
});
$("#city-filter").addEventListener("change", renderAll);
$("#from-date").addEventListener("change", () => { if ($("#from-date").value > $("#to-date").value) $("#to-date").value = $("#from-date").value; renderAll(); });
$("#to-date").addEventListener("change", () => { if ($("#to-date").value < $("#from-date").value) $("#from-date").value = $("#to-date").value; renderAll(); });
$("#reset-filters").addEventListener("click", () => { $("#city-filter").value = "all"; $("#from-date").value = state.range.from; $("#to-date").value = state.range.to; renderAll(); });
$("#rider-search").addEventListener("input", renderRiders);
$("#change-search").addEventListener("input", renderChanges);
$("#change-status").addEventListener("change", renderChanges);
$("#export-csv").addEventListener("click", exportOrders);
$("#export-changes").addEventListener("click", exportChanges);
new ResizeObserver(() => state.data && state.view === "overview" && renderTrend(dailyGroups(getOrders()))).observe($("#trend-chart"));
loadData().catch((error) => { console.error(error); $("#range-readout").textContent = "Data could not be loaded"; $("#filter-result").textContent = error.message; });
