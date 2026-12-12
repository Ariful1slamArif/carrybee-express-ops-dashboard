-- CarryBee Express Ltd. | Data Analyst Technical Assessment
-- SQL dialect: PostgreSQL
-- Load the supplied workbooks into tables named orders, order_logs,
-- delivery_men, and customers, preserving the source column names.

-- Q1. Overall delivery success rate and SLA breach count.
-- SLA: 24h for same-city routes, 48h for inter-city routes.
SELECT
  COUNT(*) FILTER (WHERE order_status = 'Delivery') AS delivered_orders,
  ROUND(100.0 * COUNT(*) FILTER (WHERE order_status = 'Delivery')
        / NULLIF(COUNT(*), 0), 1) AS success_rate_pct,
  COUNT(*) FILTER (
    WHERE EXTRACT(EPOCH FROM (order_delivery_date - order_pickup_date)) / 3600
      > CASE WHEN pickup_city = delivery_city THEN 24 ELSE 48 END
  ) AS sla_breach_count
FROM orders;

-- Q1b. Mean of each active date's return ratio, by final close date.
WITH daily AS (
  SELECT order_delivery_date::date AS close_date,
         COUNT(*) FILTER (WHERE order_status = 'Return') AS returned,
         COUNT(*) AS all_orders
  FROM orders
  GROUP BY order_delivery_date::date
)
SELECT ROUND(100.0 * AVG(returned::numeric / NULLIF(all_orders, 0)), 2)
         AS average_daily_return_ratio_pct
FROM daily;

-- Q2. Customers with more than one successful delivery in the seven
-- calendar dates ending on the latest order_delivery_date.
WITH latest AS (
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
) AS repeats;

-- Q3. Distinct customers delivered outside their registered city.
-- The source address format is area, zone, city; the final part is city.
WITH customer_city AS (
  SELECT id AS customer_id,
         TRIM(SPLIT_PART(address, ',', 3)) AS registered_city
  FROM customers
)
SELECT COUNT(DISTINCT o.customer_id) AS customers_with_city_mismatch
FROM orders AS o
JOIN customer_city AS c USING (customer_id)
WHERE o.order_status = 'Delivery'
  AND LOWER(TRIM(o.delivery_city)) <> LOWER(c.registered_city);

-- Q4. Top three delivery men by delivered order count in each city.
WITH rider_city AS (
  SELECT o.delivery_city, o.delivery_man_id,
         dm.name AS delivery_man_name,
         COUNT(*) AS delivered_orders,
         DENSE_RANK() OVER (
           PARTITION BY o.delivery_city ORDER BY COUNT(*) DESC
         ) AS city_rank
  FROM orders AS o
  JOIN delivery_men AS dm ON dm.id = o.delivery_man_id
  WHERE o.order_status = 'Delivery'
  GROUP BY o.delivery_city, o.delivery_man_id, dm.name
)
SELECT delivery_city, delivery_man_id, delivery_man_name, delivered_orders
FROM rider_city
WHERE city_rank <= 3
ORDER BY delivery_city, city_rank, delivery_man_id;

-- Q5. Tenure > 30 days and return ratio > 20%, measured at the dataset's
-- maximum order_delivery_date. Return ratio = returns / all assigned orders.
WITH latest AS (
  SELECT MAX(order_delivery_date)::date AS max_day FROM orders
), rider_stats AS (
  SELECT dm.id AS delivery_man_id, dm.name AS delivery_man_name,
         dm.working_area,
         latest.max_day - dm.joining_date::date AS tenure_days,
         COUNT(o.order_id) AS total_orders,
         COUNT(*) FILTER (WHERE o.order_status = 'Return') AS returned_orders,
         COUNT(*) FILTER (WHERE o.order_status = 'Return')::numeric
           / NULLIF(COUNT(o.order_id), 0) AS return_ratio
  FROM delivery_men AS dm CROSS JOIN latest
  LEFT JOIN orders AS o ON o.delivery_man_id = dm.id
  GROUP BY dm.id, dm.name, dm.working_area, dm.joining_date, latest.max_day
)
SELECT delivery_man_id, delivery_man_name, working_area, tenure_days,
       total_orders, returned_orders,
       ROUND(100 * return_ratio, 1) AS return_ratio_pct
FROM rider_stats
WHERE tenure_days > 30 AND return_ratio > 0.20
ORDER BY return_ratio DESC, total_orders DESC;

-- Q6. City-change orders, reason, final outcome, aging and SLA flag.
-- If an order has multiple city-change events, retain its first event.
WITH city_changes AS (
  SELECT DISTINCT ON (order_id) order_id,
         NULLIF(BTRIM(SPLIT_PART(description, 'Reason:', 2)), '')
           AS city_change_reason
  FROM order_logs
  WHERE description ILIKE '%City Change processed.%'
  ORDER BY order_id, log_creation_time
)
SELECT o.order_id, cc.city_change_reason,
       o.order_status AS final_status,
       ROUND(EXTRACT(EPOCH FROM
         (o.order_delivery_date - o.order_pickup_date)) / 3600, 1)
         AS aging_hours,
       (EXTRACT(EPOCH FROM
         (o.order_delivery_date - o.order_pickup_date)) / 3600
         > CASE WHEN o.pickup_city = o.delivery_city THEN 24 ELSE 48 END)
         AS sla_breached
FROM city_changes AS cc
JOIN orders AS o USING (order_id)
ORDER BY o.order_id;

-- Q6b. Number of city-change orders ultimately returned.
WITH city_changes AS (
  SELECT DISTINCT order_id FROM order_logs
  WHERE description ILIKE '%City Change processed.%'
)
SELECT COUNT(*) AS city_change_orders_returned
FROM city_changes AS cc
JOIN orders AS o USING (order_id)
WHERE o.order_status = 'Return';
