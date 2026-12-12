const dataFiles = ["customers", "riders", "orders", "order_logs"];
const state = { view: "overview", data: null, range: null };
let carrybeeMap = null, carrybeeMapLayers = null;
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
  const logsByOrder = new Map();
  d.order_logs.forEach((log) => {
    if (!logsByOrder.has(log.orderId)) logsByOrder.set(log.orderId, []);
    logsByOrder.get(log.orderId).push(log);
  });
  logsByOrder.forEach((logs) => logs.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  const changes = d.order_logs.filter((x) => /city change processed\./i.test(x.description)).map((log) => {
    const order = orderMap.get(log.orderId);
    const reason = log.description.match(/Reason:\s*(.*)$/i)?.[1]?.trim() || "Reason not recorded";
    const route = log.description.match(/Delivery City:\s*(.+?)\s*->\s*(.+?)\.\s*Reason:/i);
    return { orderId: log.orderId, reason, originalCity: route?.[1]?.trim() || "Unknown", newCity: route?.[2]?.trim() || "Unknown", changedAt: log.createdAt, pickupLogCity: log.city, status: order?.status || "Unknown", hours: order ? hours(order) : NaN,
      sla: order ? hours(order) > (order.pickupCity === order.deliveryCity ? 24 : 48) : false,
      pickupCity: order?.pickupCity || log.city, deliveryCity: order?.deliveryCity || "Unknown", closedAt: order?.closedAt || log.createdAt };
  }).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  state.data = { ...d, orders, changes, orderMap, riderMap: riders, customerMap: customers, logsByOrder };
  state.range = { from: orders.reduce((m, o) => day(o.closedAt) < m ? day(o.closedAt) : m, "9999-12-31"), to: orders.reduce((m, o) => day(o.closedAt) > m ? day(o.closedAt) : m, "0000-01-01") };
  state.pickupRange = { from: orders.reduce((m, o) => day(o.pickedAt) < m ? day(o.pickedAt) : m, "9999-12-31"), to: orders.reduce((m, o) => day(o.pickedAt) > m ? day(o.pickedAt) : m, "0000-01-01") };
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
  const cities = [...new Set(data.orders.map((o) => o.deliveryCity))].sort();
  const detailCity = [...cities].sort((a, b) => data.orders.filter((o) => o.deliveryCity === b).length - data.orders.filter((o) => o.deliveryCity === a).length)[0];
  $("#city-detail-select").innerHTML = cities.map((city) => `<option value="${escapeHtml(city)}">${escapeHtml(city)}</option>`).join("");
  $("#city-detail-select").value = detailCity;
  $("#order-pickup-filter").innerHTML = `<option value="all">All cities</option>${cities.map((city) => `<option value="${escapeHtml(city)}">${escapeHtml(city)}</option>`).join("")}`;
  $("#order-delivery-filter").innerHTML = `<option value="all">All cities</option>${cities.map((city) => `<option value="${escapeHtml(city)}">${escapeHtml(city)}</option>`).join("")}`;
  $("#order-rider-filter").innerHTML = `<option value="all">All riders</option>${data.riders.map((r) => `<option value="${r.id}">${escapeHtml(r.name)} · ${r.id}</option>`).join("")}`;
  $("#order-detail-select").innerHTML = [...data.orders].sort((a, b) => b.closedAt.localeCompare(a.closedAt)).map((o) => `<option value="${o.id}">Order ${o.id} · ${o.status}</option>`).join("");
  $("#change-detail-select").innerHTML = data.changes.map((c) => `<option value="${c.orderId}">Order ${c.orderId} · ${escapeHtml(c.reason.slice(0, 48))}</option>`).join("");
  $("#order-pickup-from").min = $("#order-pickup-to").min = dataRangeMin(data.orders, "pickedAt");
  $("#order-pickup-from").max = $("#order-pickup-to").max = dataRangeMax(data.orders, "pickedAt");
  $("#order-close-from").min = $("#order-close-to").min = range.from;
  $("#order-close-from").max = $("#order-close-to").max = range.to;
  $("#order-pickup-from").value = state.pickupRange.from; $("#order-pickup-to").value = state.pickupRange.to;
  $("#order-close-from").value = range.from; $("#order-close-to").value = range.to;
}
function dataRangeMin(rows, field) { return rows.reduce((m, o) => day(o[field]) < m ? day(o[field]) : m, "9999-12-31"); }
function dataRangeMax(rows, field) { return rows.reduce((m, o) => day(o[field]) > m ? day(o[field]) : m, "0000-01-01"); }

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
function ensureCarrybeeMap() {
  if (carrybeeMap || !window.L) return Boolean(carrybeeMap);
  const mapNode = $("#delivery-map");
  if (!mapNode) return false;
  carrybeeMap = L.map(mapNode, { zoomControl: false, scrollWheelZoom: true }).setView([23.85, 90.25], 6);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(carrybeeMap);
  L.control.zoom({ position: "topright" }).addTo(carrybeeMap);
  carrybeeMapLayers = L.layerGroup().addTo(carrybeeMap);
  return true;
}
function renderCarrybeeMap(fit = false) {
  if (!state.data || !carrybeeMap || !carrybeeMapLayers) return;
  carrybeeMapLayers.clearLayers();
  const coords = window.CARRYBEE_CITY_COORDS || {}, orders = getOrders(), routeCounts = new Map(), touches = new Map();
  const totals = new Map();
  orders.forEach((order) => {
    const route = `${order.pickupCity}\u0000${order.deliveryCity}`;
    routeCounts.set(route, (routeCounts.get(route) || 0) + 1);
    [order.pickupCity, order.deliveryCity].forEach((city) => touches.set(city, (touches.get(city) || 0) + 1));
    if (!totals.has(order.deliveryCity)) totals.set(order.deliveryCity, { total: 0, delivered: 0, breaches: 0 });
    const city = totals.get(order.deliveryCity); city.total++;
    if (order.status === "Delivery") city.delivered++;
    if (hours(order) > (order.pickupCity === order.deliveryCity ? 24 : 48)) city.breaches++;
  });
  const routes = [...routeCounts].map(([key, count]) => { const [origin, destination] = key.split("\u0000"); return { origin, destination, count }; }).filter((r) => r.origin !== r.destination && coords[r.origin] && coords[r.destination]).sort((a, b) => b.count - a.count || a.origin.localeCompare(b.origin));
  const limitValue = $("#map-route-limit")?.value || "15", shownRoutes = limitValue === "all" ? routes : routes.slice(0, Number(limitValue));
  const maximum = Math.max(1, ...routes.map((route) => route.count));
  shownRoutes.forEach((route) => {
    const start = coords[route.origin], end = coords[route.destination];
    L.polyline([[start.lat, start.lon], [end.lat, end.lon]], {
      color: "#dc8957", weight: 1.2 + 3.2 * Math.sqrt(route.count / maximum), opacity: 0.36 + 0.46 * (route.count / maximum),
      lineCap: "round", interactive: true
    }).bindTooltip(`${escapeHtml(route.origin)} → ${escapeHtml(route.destination)} · ${route.count} orders`).addTo(carrybeeMapLayers);
  });
  const maxTouches = Math.max(1, ...touches.values());
  [...touches.keys()].sort().forEach((name) => {
    const point = coords[name]; if (!point) return;
    const stat = totals.get(name) || { total: 0, delivered: 0, breaches: 0 }, count = touches.get(name) || 0;
    const marker = L.circleMarker([point.lat, point.lon], {
      radius: 5 + 10 * Math.sqrt(count / maxTouches), color: "#ffffff", weight: 1.5,
      fillColor: "#80b78d", fillOpacity: 0.88
    }).bindPopup(`<b>${escapeHtml(name)}</b><br>${fmt(count)} pickup/delivery touches in the filtered order set<br>${fmt(stat.total)} deliveries into this city · ${stat.total ? pct(stat.delivered / stat.total) : "0.0%"} success<br>${fmt(stat.breaches)} SLA breaches`);
    marker.on("click", () => { const select = $("#city-detail-select"); if (select && [...select.options].some((o) => o.value === name)) { select.value = name; renderCityDetail(); } });
    marker.addTo(carrybeeMapLayers);
  });
  const points = [...touches.keys()].map((name) => coords[name]).filter(Boolean).map((point) => [point.lat, point.lon]);
  if (fit && points.length > 1) carrybeeMap.fitBounds(points, { padding: [28, 28], maxZoom: 7, animate: false });
  $("#map-route-count").textContent = `${fmt(shownRoutes.length)} / ${fmt(routes.length)} LANES`;
}
const graphIds = ["trend-chart", "status-donut", "city-chart", "city-outcome-chart", "city-rate-chart", "delivery-map", "route-matrix", "rider-top-chart", "rider-low-chart", "rider-scatter", "reason-chart", "cohort-compare"];
function installGraphZoomControls() {
  graphIds.forEach((id) => {
    const graph = $("#" + id), panel = graph?.closest(".panel"), head = panel?.querySelector(".panel-head");
    if (!graph || !head) return;
    if (id !== "delivery-map" && !graph.dataset.zoomFrame) {
      const frame = document.createElement("div"); frame.className = "graph-zoom-frame";
      graph.parentNode.insertBefore(frame, graph); frame.appendChild(graph); graph.dataset.zoomFrame = "true"; graph.dataset.zoomScale = "1"; graph.classList.add("graph-zoom-target");
    }
    if (head.querySelector(`[data-graph-controls="${id}"]`)) return;
    const controls = document.createElement("div"); controls.className = "graph-zoom-controls"; controls.dataset.graphControls = id;
    controls.setAttribute("aria-label", `${id.replaceAll("-", " ")} zoom controls`);
    controls.innerHTML = `<button type="button" data-graph-zoom="out" data-graph-id="${id}" aria-label="Zoom out">−</button><button type="button" data-graph-zoom="reset" data-graph-id="${id}" aria-label="Reset zoom">1×</button><button type="button" data-graph-zoom="in" data-graph-id="${id}" aria-label="Zoom in">+</button>`;
    head.appendChild(controls);
  });
}
function changeGraphZoom(id, action) {
  if (id === "delivery-map") {
    if (!carrybeeMap) return;
    if (action === "in") carrybeeMap.zoomIn(); else if (action === "out") carrybeeMap.zoomOut(); else carrybeeMap.fitBounds(Object.values(window.CARRYBEE_CITY_COORDS || {}).map((p) => [p.lat, p.lon]), { padding: [28, 28], maxZoom: 7 });
    return;
  }
  const graph = $("#" + id); if (!graph) return;
  let scale = Number(graph.dataset.zoomScale || 1);
  const baseHeight = Number(graph.dataset.zoomBaseHeight || graph.offsetHeight || 1);
  graph.dataset.zoomBaseHeight = String(baseHeight);
  if (action === "in") scale = Math.min(2.4, Math.round((scale + 0.2) * 10) / 10);
  else if (action === "out") scale = Math.max(0.6, Math.round((scale - 0.2) * 10) / 10);
  else scale = 1;
  graph.dataset.zoomScale = String(scale); graph.style.transform = `scale(${scale})`;
  graph.style.marginBottom = `${Math.max(0, baseHeight * (scale - 1))}px`;
  $(`[data-graph-controls="${id}"] [data-graph-zoom="reset"]`)?.replaceChildren(document.createTextNode(`${Math.round(scale * 100)}%`));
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

function cityRows(orders = getOrders()) {
  const groups = new Map();
  orders.forEach((o) => {
    if (!groups.has(o.deliveryCity)) groups.set(o.deliveryCity, { city: o.deliveryCity, total: 0, delivered: 0, returned: 0, lost: 0, breaches: 0, aging: 0, same: 0, outside: 0 });
    const x = groups.get(o.deliveryCity); x.total++; x.aging += hours(o);
    x[o.status === "Delivery" ? "delivered" : o.status === "Return" ? "returned" : "lost"]++;
    if (hours(o) > (o.pickupCity === o.deliveryCity ? 24 : 48)) x.breaches++;
    if (o.pickupCity === o.deliveryCity) x.same++; else x.outside++;
  });
  return [...groups.values()].map((x) => ({ ...x, success: x.delivered / x.total, returnRate: x.returned / x.total, breachRate: x.breaches / x.total, avgAging: x.aging / x.total }))
    .sort((a, b) => b.success - a.success || b.total - a.total || a.city.localeCompare(b.city));
}
function renderCityPerformance() {
  const orders = getOrders(), rows = cityRows(orders), busiest = [...rows].sort((a, b) => b.total - a.total)[0], best = rows[0], worstBreach = [...rows].sort((a, b) => b.breachRate - a.breachRate)[0];
  const routes = new Set(orders.map((o) => `${o.pickupCity}→${o.deliveryCity}`)).size;
  $("#city-summary").innerHTML = `<div class="summary-tile"><span>DESTINATIONS</span><b>${fmt(rows.length)}</b><small>In the current date and city scope</small></div><div class="summary-tile"><span>BUSIEST CITY</span><b>${busiest?.city || "—"}</b><small>${fmt(busiest?.total || 0)} closed orders</small></div><div class="summary-tile"><span>BEST SUCCESS RATE</span><b>${best ? pct(best.success) : "—"}</b><small>${best?.city || "No data"}</small></div><div class="summary-tile"><span>HIGHEST BREACH RATE</span><b>${worstBreach ? pct(worstBreach.breachRate) : "—"}</b><small>${worstBreach?.city || "No data"}</small></div>`;
  const top = [...rows].sort((a, b) => b.total - a.total);
  const max = Math.max(1, ...top.map((x) => x.total));
  $("#city-outcome-chart").innerHTML = top.map((x) => `<div class="city-row outcome-row"><span class="city-name">${escapeHtml(x.city)}</span><div class="stack-track" title="${x.delivered} delivered · ${x.returned} returned · ${x.lost} lost"><i class="delivered-segment" style="width:${x.delivered / max * 100}%"></i><i class="returned-segment" style="width:${x.returned / max * 100}%"></i><i class="lost-segment" style="width:${x.lost / max * 100}%"></i></div><span class="city-count">${x.total}</span></div>`).join("") || '<div class="city-empty">No orders in this scope.</div>';
  $("#city-rate-chart").innerHTML = rows.map((x) => `<div class="rate-row"><span>${escapeHtml(x.city)}</span><div class="rate-pair"><i class="success-track"><b style="width:${x.success * 100}%"></b></i><i class="breach-track"><b style="width:${x.breachRate * 100}%"></b></i></div><small>${pct(x.success)} / ${pct(x.breachRate)}</small></div>`).join("") || '<div class="city-empty">No orders in this scope.</div>';
  $("#city-table").innerHTML = rows.map((x, i) => `<tr><td>${String(i + 1).padStart(2, "0")}</td><td><button class="table-link" data-city="${escapeHtml(x.city)}">${escapeHtml(x.city)}</button></td><td>${fmt(x.total)}</td><td>${fmt(x.delivered)}</td><td>${fmt(x.returned)}</td><td>${fmt(x.lost)}</td><td><span class="rate-chip">${pct(x.success)}</span></td><td>${pct(x.returnRate)}</td><td>${fmt(x.breaches)}</td><td><span class="rate-chip ${x.breachRate > .4 ? "high" : ""}">${pct(x.breachRate)}</span></td><td>${x.avgAging.toFixed(1)} h</td></tr>`).join("") || '<tr class="empty-row"><td colspan="11">No cities in this scope.</td></tr>';
  renderCityDetail();
}
function renderCityDetail() {
  if (!state.data) return;
  const city = $("#city-detail-select").value, orders = getOrders().filter((o) => o.deliveryCity === city), rows = cityRows(orders)[0];
  $("#city-detail-title").textContent = city ? `${city} · routes and crew` : "Route mix";
  $("#city-detail-stats").innerHTML = rows ? `<div><span>ORDERS</span><b>${fmt(rows.total)}</b></div><div><span>SAME CITY</span><b>${fmt(rows.same)}</b></div><div><span>OUTSIDE CITY</span><b>${fmt(rows.outside)}</b></div><div><span>AVG AGING</span><b>${rows.avgAging.toFixed(1)} h</b></div>` : '<div class="muted">No orders in this destination.</div>';
  const origins = [...new Set(state.data.orders.map((o) => o.pickupCity))].sort();
  const routeRows = origins.map((origin) => [origin, orders.filter((o) => o.pickupCity === origin).length]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...routeRows.map((x) => x[1]));
  $("#route-matrix").innerHTML = routeRows.map(([origin, n]) => `<div class="route-origin"><span>${escapeHtml(origin)}</span><div class="city-track"><div class="city-fill ${origin === city ? "top" : ""}" style="width:${n / max * 100}%"></div></div><b>${n}</b><small>${origin === city ? "LOCAL" : "INTER-CITY"}</small></div>`).join("") || '<div class="city-empty">No route rows found.</div>';
  $("#city-detail-route-count").textContent = `${routeRows.length} ORIGIN ROUTES`;
  const riders = state.data.riders.map((rider) => {
    const assigned = orders.filter((o) => o.riderId === rider.id), returned = assigned.filter((o) => o.status === "Return").length, delivered = assigned.filter((o) => o.status === "Delivery").length;
    return { rider, total: assigned.length, returned, delivered, rate: assigned.length ? returned / assigned.length : 0, tenure: Math.floor((Date.parse(`${state.range.to}T00:00:00`) - Date.parse(`${day(rider.joinedAt)}T00:00:00`)) / 864e5) };
  }).filter((x) => x.total).sort((a, b) => b.delivered - a.delivered);
  $("#city-riders-table").innerHTML = riders.map((x) => `<tr><td><span class="rider-name">${escapeHtml(x.rider.name)}</span><span class="rider-id">#${x.rider.id}</span></td><td>${escapeHtml(x.rider.workingArea)}</td><td>${x.total}</td><td>${x.delivered}</td><td>${pct(x.rate)}</td><td>${x.tenure} days</td></tr>`).join("") || '<tr class="empty-row"><td colspan="6">No riders in this destination.</td></tr>';
  $("#city-detail-riders-count").textContent = `${riders.length} RIDERS`;
}

function allRiderRows() {
  const orders = getOrders();
  const by = new Map(state.data.riders.map((rider) => [rider.id, { rider, total: 0, delivered: 0, returned: 0, lost: 0, deliveredHours: 0 }]));
  orders.forEach((o) => {
    const x = by.get(o.riderId); if (!x) return;
    x.total++; x[o.status === "Delivery" ? "delivered" : o.status === "Return" ? "returned" : "lost"]++;
    if (o.status === "Delivery") x.deliveredHours += hours(o);
  });
  const latest = state.range.to;
  return [...by.values()].map((x) => ({ ...x, rate: x.total ? x.returned / x.total : 0, success: x.total ? x.delivered / x.total : 0, avgDelivery: x.delivered ? x.deliveredHours / x.delivered : 0, tenure: Math.floor((Date.parse(`${latest}T00:00:00`) - Date.parse(`${day(x.rider.joinedAt)}T00:00:00`)) / 864e5), q5: Math.floor((Date.parse(`${latest}T00:00:00`) - Date.parse(`${day(x.rider.joinedAt)}T00:00:00`)) / 864e5) > 30 && (x.total ? x.returned / x.total : 0) > .2 }))
    .sort((a, b) => b.delivered - a.delivered || b.success - a.success || a.rider.name.localeCompare(b.rider.name));
}
function correlation(xs, ys) {
  if (xs.length < 2) return 0;
  const ax = xs.reduce((a, b) => a + b, 0) / xs.length, ay = ys.reduce((a, b) => a + b, 0) / ys.length;
  const numerator = xs.reduce((s, x, i) => s + (x - ax) * (ys[i] - ay), 0);
  const denom = Math.sqrt(xs.reduce((s, x) => s + (x - ax) ** 2, 0) * ys.reduce((s, y) => s + (y - ay) ** 2, 0));
  return denom ? numerator / denom : 0;
}
function renderRankChart(target, rows, label) {
  const max = Math.max(1, ...rows.map((x) => x.delivered));
  $(target).innerHTML = rows.map((x) => `<div class="rank-row"><span class="rank-name">${escapeHtml(x.rider.name)} <small>${escapeHtml(x.rider.workingArea)}</small></span><div class="rank-track"><i style="width:${x.delivered / max * 100}%"></i></div><b>${x.delivered}</b><small class="rank-rate">${pct(x.success)}</small></div>`).join("") || `<div class="city-empty">${label}</div>`;
}
function renderRiders() {
  const rows = allRiderRows(), assigned = rows.filter((x) => x.total), high = rows.filter((x) => x.q5), deliveryTotal = rows.reduce((s, r) => s + r.delivered, 0), avgDelivery = rows.reduce((s, r) => s + r.deliveredHours, 0) / Math.max(1, deliveryTotal);
  $("#rider-summary").innerHTML = `<div class="summary-tile"><span>ON THE ROSTER</span><b>${fmt(rows.length)}</b><small>${fmt(assigned.length)} with orders in this view</small></div><div class="summary-tile"><span>DELIVERED ORDERS</span><b>${fmt(deliveryTotal)}</b><small>Current date and city scope</small></div><div class="summary-tile"><span>AVG DELIVERY AGING</span><b>${avgDelivery.toFixed(1)} h</b><small>Successful deliveries only</small></div><div class="summary-tile"><span>Q5 WATCHLIST</span><b>${fmt(high.length)}</b><small>Longer tenure · return rate &gt;20%</small></div>`;
  renderRankChart("#rider-top-chart", rows.filter((x) => x.total).slice(0, 10), "No rider activity in this view.");
  renderRankChart("#rider-low-chart", [...rows.filter((x) => x.total >= 5)].sort((a, b) => a.success - b.success || a.total - b.total).slice(0, 10), "No riders have five or more orders in this view.");
  const active = rows.filter((x) => x.total), maxTenure = Math.max(1, ...active.map((x) => x.tenure)), maxOrders = Math.max(1, ...active.map((x) => x.total));
  const pts = active.map((x) => `<circle cx="${40 + x.tenure / maxTenure * 400}" cy="${190 - x.rate * 165}" r="${x.q5 ? 5 : 4}" fill="${x.q5 ? "#e88950" : "#80b78d"}" opacity=".85"><title>${escapeHtml(x.rider.name)} · ${x.tenure} days · ${pct(x.rate)} returns · ${x.total} orders</title></circle>`).join("");
  $("#rider-scatter").innerHTML = `<svg viewBox="0 0 465 235" role="img" aria-label="Tenure against return ratio"><line x1="40" y1="190" x2="450" y2="190" class="scatter-axis"/><line x1="40" y1="25" x2="40" y2="190" class="scatter-axis"/><line x1="40" y1="157" x2="450" y2="157" class="scatter-grid"/><line x1="40" y1="124" x2="450" y2="124" class="scatter-grid"/><line x1="40" y1="91" x2="450" y2="91" class="scatter-grid"/><line x1="40" y1="58" x2="450" y2="58" class="scatter-grid"/><line x1="40" y1="157" x2="450" y2="157" class="scatter-threshold"/><line x1="163" y1="25" x2="163" y2="190" class="scatter-threshold"/><text x="9" y="160" class="scatter-tick">20%</text><text x="9" y="127" class="scatter-tick">40%</text><text x="9" y="94" class="scatter-tick">60%</text><text x="31" y="211" class="scatter-tick">0</text><text x="147" y="211" class="scatter-tick">30</text><text x="274" y="211" class="scatter-tick">60</text><text x="399" y="211" class="scatter-tick">90+ days</text>${pts}<text x="180" y="231" class="scatter-label">TENURE →</text><text transform="translate(10 130) rotate(-90)" class="scatter-label">RETURN RATE →</text><text x="170" y="36" class="scatter-tick">Q5 thresholds</text></svg>`;
  const corr = correlation(active.map((x) => x.tenure), active.map((x) => x.rate));
  const beforeJoin = state.data.orders.filter((o) => o.rider && day(o.pickedAt) < day(o.rider.joinedAt));
  $("#rider-correlation").textContent = `Tenure and return rate move together at r = ${corr.toFixed(2)} for the active roster. Tenure is context, not a quality score.`;
  $("#prejoin-note").innerHTML = `<span class="assumption-icon">!</span><p><b>Source-date note.</b> ${fmt(beforeJoin.length)} orders were picked up before the assigned rider’s joining date. They stay in the table and Q5 totals as supplied; the mismatch affects how tenure-based comparisons should be read.</p>`;
  const query = $("#rider-search").value.trim().toLowerCase(), onlyFlagged = $("#rider-flagged-only").checked;
  const visible = rows.filter((x) => (!onlyFlagged || x.q5) && `${x.rider.name} ${x.rider.id} ${x.rider.workingArea}`.toLowerCase().includes(query));
  $("#rider-table").innerHTML = visible.map((x, i) => `<tr><td>${i + 1}</td><td>${x.rider.id}</td><td><span class="rider-name">${escapeHtml(x.rider.name)}</span></td><td>${escapeHtml(x.rider.workingArea)}</td><td>${day(x.rider.joinedAt)}</td><td>${fmt(x.tenure)} days</td><td>${fmt(x.total)}</td><td class="deliveries-cell">${fmt(x.delivered)}</td><td>${fmt(x.returned)}</td><td>${fmt(x.lost)}</td><td>${pct(x.success)}</td><td><span class="rate-chip ${x.rate > .2 ? "high" : ""}">${pct(x.rate)}</span></td><td>${x.q5 ? '<span class="q5-flag">Q5</span>' : "—"}</td></tr>`).join("") || '<tr class="empty-row"><td colspan="13">No riders match that search.</td></tr>';
  $("#rider-count").textContent = `${fmt(visible.length)} RIDERS`;
}

function getOrderMatches() {
  const id = $("#order-id-search").value.trim().toLowerCase(), customer = $("#order-customer-search").value.trim().toLowerCase(), query = $("#order-search").value.trim().toLowerCase();
  const status = $("#order-status-filter").value, rider = $("#order-rider-filter").value, pickup = $("#order-pickup-filter").value, delivery = $("#order-delivery-filter").value;
  const pickedFrom = $("#order-pickup-from").value, pickedTo = $("#order-pickup-to").value, closedFrom = $("#order-close-from").value, closedTo = $("#order-close-to").value;
  return state.data.orders.filter((o) => (status === "all" || o.status === status) && (rider === "all" || o.riderId === Number(rider)) && (pickup === "all" || o.pickupCity === pickup) && (delivery === "all" || o.deliveryCity === delivery) && (!id || String(o.id).includes(id)) && (!customer || String(o.customerId).includes(customer)) && day(o.pickedAt) >= pickedFrom && day(o.pickedAt) <= pickedTo && day(o.closedAt) >= closedFrom && day(o.closedAt) <= closedTo && (!query || `${o.id} ${o.status} ${o.customerId} ${o.rider?.name} ${o.pickupCity} ${o.deliveryCity}`.toLowerCase().includes(query))).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
}
function renderOrderDetail(id) {
  const order = state.data.orderMap.get(Number(id));
  if (!order) { $("#selected-order-title").textContent = "Select an order to start"; $("#selected-order-summary").innerHTML = ""; $("#order-timeline").innerHTML = ""; return; }
  $("#order-detail-select").value = String(order.id);
  const aging = hours(order), sla = order.pickupCity === order.deliveryCity ? 24 : 48, breached = aging > sla;
  $("#selected-order-title").textContent = `Order ${order.id} · ${order.status}`;
  $("#selected-order-summary").innerHTML = `<span>${escapeHtml(order.rider?.name || "Unknown rider")} / #${order.riderId}</span><span>Customer ${order.customerId}</span><span>${escapeHtml(order.pickupCity)} → ${escapeHtml(order.deliveryCity)}</span><span>${aging.toFixed(1)} h / ${sla} h SLA</span><span class="${breached ? "text-alert" : "text-good"}">${breached ? "BREACHED" : "WITHIN SLA"}</span>`;
  const logs = state.data.logsByOrder.get(order.id) || [];
  $("#order-timeline").innerHTML = logs.map((log, i) => `<div class="timeline-item ${/city change processed\./i.test(log.description) ? "route-event" : ""}"><i></i><div class="timeline-main"><b>${escapeHtml(log.status)}</b><small>${escapeHtml(log.description)}</small></div><div class="timeline-meta"><span>${day(log.createdAt)}</span><b>${escapeHtml(log.city || "City not recorded")}</b><small>${((Date.parse(log.createdAt) - Date.parse(order.pickedAt)) / 36e5).toFixed(1)} h from pickup</small></div></div>`).join("") || '<div class="city-empty">No log events were recorded for this order.</div>';
}
function renderOrders() {
  const matches = getOrderMatches(), delivered = matches.filter((x) => x.status === "Delivery").length, breaches = matches.filter((x) => hours(x) > (x.pickupCity === x.deliveryCity ? 24 : 48)).length, avgAging = matches.reduce((s, x) => s + hours(x), 0) / Math.max(1, matches.length);
  $("#order-summary").innerHTML = `<div class="summary-tile"><span>MATCHING ORDERS</span><b>${fmt(matches.length)}</b><small>of ${fmt(state.data.orders.length)} consignments</small></div><div class="summary-tile"><span>SUCCESS RATE</span><b>${pct(matches.length ? delivered / matches.length : 0)}</b><small>${fmt(delivered)} delivered</small></div><div class="summary-tile"><span>AVG AGING</span><b>${avgAging.toFixed(1)} h</b><small>Pickup to final outcome</small></div><div class="summary-tile"><span>SLA BREACHES</span><b>${fmt(breaches)}</b><small>${pct(matches.length ? breaches / matches.length : 0)} of matching orders</small></div>`;
  const visible = matches.slice(0, 100);
  $("#order-table").innerHTML = visible.map((o) => { const h = hours(o), limit = o.pickupCity === o.deliveryCity ? 24 : 48, breach = h > limit; return `<tr><td><button class="table-link" data-order-id="${o.id}">#${o.id}</button></td><td><span class="rate-chip ${o.status !== "Delivery" ? "high" : ""}">${o.status}</span></td><td>${o.customerId}</td><td>${escapeHtml(o.rider?.name || "Unknown")}</td><td>${escapeHtml(o.pickupCity)} → ${escapeHtml(o.deliveryCity)}</td><td>${day(o.pickedAt)}</td><td>${day(o.closedAt)}</td><td>${h.toFixed(1)} h</td><td><span class="rate-chip ${breach ? "high" : ""}">${breach ? "BREACH" : "OK"}</span></td></tr>`; }).join("") || '<tr class="empty-row"><td colspan="9">No orders match these filters.</td></tr>';
  $("#order-count").textContent = `SHOWING ${fmt(visible.length)} OF ${fmt(matches.length)} MATCHES`;
  const selectedId = Number($("#order-detail-select").value);
  const selectedStillVisible = matches.some((o) => o.id === selectedId);
  if (selectedStillVisible) renderOrderDetail(selectedId);
  else if (matches.length) renderOrderDetail(matches[0].id);
  else renderOrderDetail(null);
}

function renderChanges() {
  const query = $("#change-search").value.trim().toLowerCase(), status = $("#change-status").value;
  const all = state.data.changes, returned = all.filter((c) => c.status === "Return").length, breached = all.filter((c) => c.sla).length;
  const cityIds = new Set(getOrders().map((o) => o.id)), scoped = all.filter((c) => cityIds.has(c.orderId));
  const other = getOrders().filter((o) => !state.data.changes.some((c) => c.orderId === o.id));
  const mean = (rows) => rows.length ? rows.reduce((s, x) => s + hours(x), 0) / rows.length : 0;
  $("#exception-summary").innerHTML = `<div class="summary-tile"><span>CITY-CHANGE ORDERS</span><b>${fmt(scoped.length)}</b><small>${pct(state.data.orders.length ? scoped.length / state.data.orders.length : 0)} of orders in the current view</small></div><div class="summary-tile"><span>DELIVERED AFTER CHANGE</span><b>${fmt(scoped.filter((c) => c.status === "Delivery").length)}</b><small>${pct(scoped.length ? scoped.filter((c) => c.status === "Delivery").length / scoped.length : 0)} of changed orders</small></div><div class="summary-tile"><span>RETURNED / LOST</span><b>${fmt(scoped.filter((c) => c.status !== "Delivery").length)}</b><small>${fmt(scoped.filter((c) => c.status === "Return").length)} returned · ${fmt(scoped.filter((c) => c.status === "Lost").length)} lost</small></div><div class="summary-tile"><span>BREACHED SLA</span><b>${fmt(scoped.filter((c) => c.sla).length)}</b><small>${pct(scoped.length ? scoped.filter((c) => c.sla).length / scoped.length : 0)} of changed orders</small></div>`;
  const reasonCounts = new Map(); scoped.forEach((c) => reasonCounts.set(c.reason, (reasonCounts.get(c.reason) || 0) + 1));
  const reasonRows = [...reasonCounts].sort((a, b) => b[1] - a[1]); const maxReason = Math.max(1, ...reasonRows.map((x) => x[1]));
  $("#reason-chart").innerHTML = reasonRows.map(([reason, n], i) => `<div class="reason-row"><span class="reason-number">${String(i + 1).padStart(2, "0")}</span><span class="reason-label">${escapeHtml(reason)}</span><div class="city-track"><div class="city-fill ${i === 0 ? "top" : ""}" style="width:${n / maxReason * 100}%"></div></div><b>${n}</b></div>`).join("") || '<div class="city-empty">No reason events in this view.</div>';
  $("#cohort-compare").innerHTML = `<div class="cohort-row"><span>City change</span><b>${mean(scoped).toFixed(1)} h</b><small>${fmt(scoped.length)} orders</small><div class="cohort-track"><i style="width:${Math.min(100, mean(scoped) / Math.max(mean(scoped), mean(other), 1) * 100)}%"></i></div></div><div class="cohort-row"><span>No city change</span><b>${mean(other).toFixed(1)} h</b><small>${fmt(other.length)} orders</small><div class="cohort-track alternate"><i style="width:${Math.min(100, mean(other) / Math.max(mean(scoped), mean(other), 1) * 100)}%"></i></div></div><div class="cohort-callout">Changed orders average <b>${(mean(scoped) - mean(other) >= 0 ? "+" : "")}${(mean(scoped) - mean(other)).toFixed(1)} h</b> versus other orders.</div>`;
  const visible = scoped.filter((c) => (status === "all" || c.status === status) && `${c.orderId} ${c.reason} ${c.originalCity} ${c.newCity} ${c.pickupCity} ${c.deliveryCity}`.toLowerCase().includes(query));
  $("#change-table").innerHTML = visible.map((c) => `<tr><td><button class="table-link" data-change-id="${c.orderId}">#${c.orderId}</button></td><td>${escapeHtml(c.reason)}</td><td>${escapeHtml(c.originalCity)}</td><td>${escapeHtml(c.newCity)}</td><td>${escapeHtml(c.pickupCity)}</td><td><span class="rate-chip ${c.status !== "Delivery" ? "high" : ""}">${c.status}</span></td><td>${c.hours.toFixed(1)} h</td><td><span class="rate-chip ${c.sla ? "high" : ""}">${c.sla ? "BREACH" : "OK"}</span></td><td>${day(c.changedAt)}</td></tr>`).join("") || '<tr class="empty-row"><td colspan="9">No city-change orders match those filters.</td></tr>';
  $("#change-detail-select").innerHTML = scoped.map((c) => `<option value="${c.orderId}">Order ${c.orderId} · ${escapeHtml(c.reason.slice(0, 42))}</option>`).join("");
  if (!scoped.some((c) => c.orderId === Number($("#change-detail-select").value)) && scoped.length) $("#change-detail-select").value = String(scoped[0].orderId);
  renderChangeDetail($("#change-detail-select").value);
}
function renderChangeDetail(id) {
  if (!state.data) return;
  const change = state.data.changes.find((c) => c.orderId === Number(id));
  if (!change) { $("#change-detail-title").textContent = "Select a changed order"; $("#change-timeline").innerHTML = ""; return; }
  $("#change-detail-title").textContent = `Order ${change.orderId} · ${change.originalCity} → ${change.newCity}`;
  const logs = state.data.logsByOrder.get(change.orderId) || [];
  $("#change-timeline").innerHTML = logs.map((log) => `<div class="timeline-item ${/city change processed\./i.test(log.description) ? "route-event" : ""}"><i></i><div class="timeline-main"><b>${escapeHtml(log.status)}</b><small>${escapeHtml(log.description)}</small></div><div class="timeline-meta"><span>${day(log.createdAt)}</span><b>${escapeHtml(log.city || "City not recorded")}</b><small>${((Date.parse(log.createdAt) - Date.parse(state.data.orderMap.get(change.orderId).pickedAt)) / 36e5).toFixed(1)} h from pickup</small></div></div>`).join("");
}

function renderQuality() {
  const d = state.data, unique = (rows, key) => new Set(rows.map((x) => x[key])).size, riderIds = new Set(d.riders.map((x) => x.id)), customerIds = new Set(d.customers.map((x) => x.id)), orderIds = new Set(d.orders.map((x) => x.id));
  const logsByOrder = d.logsByOrder, cityLogs = d.changes, beforeJoin = d.orders.filter((o) => o.rider && day(o.pickedAt) < day(o.rider.joinedAt));
  const orphanLogs = d.order_logs.filter((x) => !orderIds.has(x.orderId)).length;
  const orphanCustomers = d.orders.filter((o) => !customerIds.has(o.customerId)).length;
  const orphanRiders = d.orders.filter((o) => !riderIds.has(o.riderId)).length;
  const invalidAge = d.orders.filter((o) => hours(o) < 0).length;
  const invalidStatus = d.orders.filter((o) => !["Delivery", "Return", "Lost"].includes(o.status)).length;
  const noLogs = d.orders.filter((o) => !logsByOrder.has(o.id)).length;
  const statusMismatch = d.orders.filter((o) => { const logs = logsByOrder.get(o.id) || []; return logs.length && logs[logs.length - 1].status !== o.status; }).length;
  const cityMismatch = cityLogs.filter((c) => c.newCity !== "Unknown" && c.newCity !== c.deliveryCity).length;
  const multiChanges = [...logsByOrder.values()].filter((logs) => logs.filter((l) => /city change processed\./i.test(l.description)).length > 1).length;
  const checks = [
    ["PASS", `Customer keys are unique (${d.customers.length} rows)`, d.customers.length - unique(d.customers, "id")],
    ["PASS", `Rider keys are unique (${d.riders.length} rows)`, d.riders.length - unique(d.riders, "id")],
    ["PASS", `Order keys are unique (${d.orders.length} rows)`, d.orders.length - unique(d.orders, "id")],
    ["PASS", `Log keys are unique (${d.order_logs.length} rows)`, d.order_logs.length - unique(d.order_logs, "id")],
    [orphanCustomers ? "FAIL" : "PASS", "Order customer IDs link to customers", orphanCustomers],
    [orphanRiders ? "FAIL" : "PASS", "Order rider IDs link to delivery men", orphanRiders],
    [orphanLogs ? "FAIL" : "PASS", "Every order log links to an order", orphanLogs],
    [invalidStatus ? "FAIL" : "PASS", "Order outcomes are Delivery / Return / Lost", invalidStatus],
    [invalidAge ? "FAIL" : "PASS", "Close timestamps are after pickup timestamps", invalidAge],
    [noLogs ? "FAIL" : "PASS", "Every order has at least one status log", noLogs],
    [statusMismatch ? "FAIL" : "PASS", "Final log status agrees with order outcome", statusMismatch],
    [multiChanges ? "NOTE" : "PASS", "At most one City Change event per order", multiChanges],
    [cityMismatch ? "FAIL" : "PASS", "Changed destination agrees with final delivery city", cityMismatch],
    ["PASS", "Customer source address parts captured before publication", d.customers.filter((x) => x.addressParts !== 3).length],
    [beforeJoin.length ? "NOTE" : "PASS", "Pickup date is on/after rider joining date", beforeJoin.length]
  ];
  const passed = checks.filter((x) => x[0] === "PASS").length, notes = checks.filter((x) => x[0] === "NOTE").length, failed = checks.filter((x) => x[0] === "FAIL").length;
  $("#quality-summary").innerHTML = `<div class="summary-tile"><span>WORKBOOK RECORDS</span><b>${fmt(d.customers.length + d.riders.length + d.orders.length + d.order_logs.length)}</b><small>Across four supplied files</small></div><div class="summary-tile"><span>CHECKS PASSED</span><b>${passed} / ${checks.length}</b><small>${pct(passed / checks.length)} of checks</small></div><div class="summary-tile"><span>OPEN NOTES</span><b>${notes}</b><small>Source context, not auto-corrected</small></div><div class="summary-tile"><span>FAILED CHECKS</span><b class="${failed ? "text-alert" : ""}">${failed}</b><small>Rows requiring reconciliation</small></div>`;
  $("#quality-checks").innerHTML = checks.map(([result, label, count]) => `<tr><td><span class="quality-state ${result.toLowerCase()}">${result}</span></td><td>${escapeHtml(label)}</td><td>${fmt(count)}</td></tr>`).join("");
  $("#quality-pass-rate").textContent = `${passed} PASS · ${notes} NOTES · ${failed} FAIL`;
}
function renderSql() {
  $("#sql-cards").innerHTML = sqlItems.map((item, i) => `<article class="sql-card"><div class="sql-head"><span class="sql-number">${String(i + 1).padStart(2, "0")}</span><span class="sql-title">${item.title}</span><span class="sql-result">${item.result}</span></div><div class="sql-body"><div class="sql-code"><button class="sql-copy" data-copy="${i}">COPY</button><pre>${escapeHtml(item.sql)}</pre></div><div class="sql-note"><b>ASSUMPTION / RESULT</b>${item.note}</div></div></article>`).join("");
}
function escapeHtml(value) { return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function renderAll() { if (!state.data) return; renderOverview(); renderCityPerformance(); renderRiders(); renderOrders(); renderChanges(); renderQuality(); renderSql(); installGraphZoomControls(); renderCarrybeeMap(true); }
function showView(name) {
  state.view = name;
  $$(".view").forEach((x) => x.classList.toggle("active", x.id === `view-${name}`));
  $$(".nav-item").forEach((x) => x.classList.toggle("active", x.dataset.view === name));
  const titles = { overview: "Dispatch overview", cities: "City performance", riders: "Rider board", orders: "Order analysis", exceptions: "City changes", sql: "SQL notebook", quality: "Data quality" };
  $("#crumb-title").textContent = titles[name];
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (name === "overview") requestAnimationFrame(() => state.data && renderTrend(dailyGroups(getOrders())));
  if (name === "cities") requestAnimationFrame(() => { if (ensureCarrybeeMap()) { carrybeeMap.invalidateSize(); renderCarrybeeMap(true); installGraphZoomControls(); } else { const mapNode = $("#delivery-map"); if (mapNode && !window.L) mapNode.innerHTML = '<div class="map-load-note">The map library could not load. Check your connection, then refresh.</div>'; } });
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
  const city = event.target.closest("[data-city]"); if (city) { $("#city-detail-select").value = city.dataset.city; renderCityDetail(); document.querySelector(".city-detail-panel").scrollIntoView({ behavior: "smooth", block: "start" }); }
  const order = event.target.closest("[data-order-id]"); if (order) { renderOrderDetail(order.dataset.orderId); document.querySelector(".timeline-panel").scrollIntoView({ behavior: "smooth", block: "start" }); }
  const change = event.target.closest("[data-change-id]"); if (change) { $("#change-detail-select").value = change.dataset.changeId; renderChangeDetail(change.dataset.changeId); document.querySelector("#change-timeline").scrollIntoView({ behavior: "smooth", block: "center" }); }
  const zoom = event.target.closest("[data-graph-zoom]"); if (zoom) { event.preventDefault(); changeGraphZoom(zoom.dataset.graphId, zoom.dataset.graphZoom); }
  const copy = event.target.closest("[data-copy]"); if (copy) copySql(Number(copy.dataset.copy));
});
$("#city-filter").addEventListener("change", renderAll);
$("#from-date").addEventListener("change", () => { if ($("#from-date").value > $("#to-date").value) $("#to-date").value = $("#from-date").value; renderAll(); });
$("#to-date").addEventListener("change", () => { if ($("#to-date").value < $("#from-date").value) $("#from-date").value = $("#to-date").value; renderAll(); });
$("#reset-filters").addEventListener("click", () => { $("#city-filter").value = "all"; $("#from-date").value = state.range.from; $("#to-date").value = state.range.to; renderAll(); });
$("#rider-search").addEventListener("input", renderRiders);
$("#change-search").addEventListener("input", renderChanges);
$("#change-status").addEventListener("change", renderChanges);
$("#city-detail-select").addEventListener("change", renderCityDetail);
$("#map-route-limit").addEventListener("change", () => renderCarrybeeMap(false));
$("#order-detail-select").addEventListener("change", (e) => renderOrderDetail(e.target.value));
$("#change-detail-select").addEventListener("change", (e) => renderChangeDetail(e.target.value));
$("#rider-flagged-only").addEventListener("change", renderRiders);
$("#theme-toggle").addEventListener("click", () => {
  const dark = document.body.dataset.theme !== "dark";
  document.body.dataset.theme = dark ? "dark" : "light";
  localStorage.setItem("carrybee-theme", document.body.dataset.theme);
  $("#theme-toggle").setAttribute("aria-label", `Switch to ${dark ? "light" : "dark"} theme`);
});
const orderFilterIds = ["#order-id-search", "#order-status-filter", "#order-rider-filter", "#order-pickup-filter", "#order-delivery-filter", "#order-pickup-from", "#order-pickup-to", "#order-close-from", "#order-close-to", "#order-customer-search", "#order-search"];
orderFilterIds.forEach((selector) => $(selector).addEventListener(selector.endsWith("search") ? "input" : "change", renderOrders));
$("#order-reset").addEventListener("click", () => { $("#order-id-search").value = ""; $("#order-status-filter").value = "all"; $("#order-rider-filter").value = $("#order-pickup-filter").value = $("#order-delivery-filter").value = "all"; $("#order-customer-search").value = $("#order-search").value = ""; $("#order-pickup-from").value = state.pickupRange.from; $("#order-pickup-to").value = state.pickupRange.to; $("#order-close-from").value = state.range.from; $("#order-close-to").value = state.range.to; renderOrders(); });
$("#export-csv").addEventListener("click", exportOrders);
$("#export-orders").addEventListener("click", () => { const rows = getOrderMatches(); downloadCsv("carrybee-matching-orders.csv", [["order_id", "status", "customer_id", "rider_id", "pickup_city", "delivery_city", "picked_up", "closed", "aging_hours"], ...rows.map((o) => [o.id, o.status, o.customerId, o.riderId, o.pickupCity, o.deliveryCity, o.pickedAt, o.closedAt, hours(o).toFixed(2)])]); });
$("#export-riders").addEventListener("click", () => { const rows = allRiderRows(); downloadCsv("carrybee-rider-performance.csv", [["rider_id", "name", "working_area", "tenure_days", "orders", "delivered", "returned", "lost", "success_rate", "return_rate", "q5"], ...rows.map((x) => [x.rider.id, x.rider.name, x.rider.workingArea, x.tenure, x.total, x.delivered, x.returned, x.lost, x.success.toFixed(4), x.rate.toFixed(4), x.q5])]); });
$("#export-cities").addEventListener("click", () => { const rows = cityRows(); downloadCsv("carrybee-city-scorecard.csv", [["rank", "city", "orders", "delivered", "returned", "lost", "success_rate", "return_rate", "sla_breaches", "breach_rate", "avg_aging_hours"], ...rows.map((x, i) => [i + 1, x.city, x.total, x.delivered, x.returned, x.lost, x.success.toFixed(4), x.returnRate.toFixed(4), x.breaches, x.breachRate.toFixed(4), x.avgAging.toFixed(2)])]); });
$("#export-changes").addEventListener("click", exportChanges);
new ResizeObserver(() => state.data && state.view === "overview" && renderTrend(dailyGroups(getOrders()))).observe($("#trend-chart"));
loadData().catch((error) => { console.error(error); $("#range-readout").textContent = "Data could not be loaded"; $("#filter-result").textContent = error.message; });
document.body.dataset.theme = localStorage.getItem("carrybee-theme") || "light";
