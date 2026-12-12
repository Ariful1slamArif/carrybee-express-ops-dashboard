# CarryBee Express Ltd. — Data Analyst Technical Assessment

## Task 1 — SQL assessment

**Dialect:** PostgreSQL. Queries are in editable text in [`analysis.sql`](../analysis.sql). The dashboard's SQL notebook repeats the queries with the same assumptions.

### Assumptions

- The supplied case study states that `orders` contains closed historical consignments. Delivery success means `order_status = 'Delivery'`; returns and losses remain in the denominator.
- A breach means elapsed pickup-to-final-close time is **greater than** 24 hours for same-city routes or 48 hours for inter-city routes. The route uses the supplied `pickup_city` and `delivery_city` values.
- The average daily return ratio is the arithmetic mean of each date's returns divided by that date's total orders. Dates with no orders are excluded.
- “Last 7 days” means seven calendar dates ending on the maximum `order_delivery_date`. “Received” means a successful delivery; a customer must have more than one successful delivery in the window.
- A registered city is the final item in the source address (`area, zone, city`). A mismatch customer has at least one successful delivery to a different city.
- Rider return ratio is returns divided by all assigned orders. Tenure is measured on the dataset's latest close date, **21 April 2026**.
- A city-change order is an order with a log description containing `City Change processed.` The reason is the text following `Reason:`. There is one city-change event for each of the 111 flagged orders. Aging and SLA use the order pickup and close timestamps.

### Results from the supplied files

| Question | Result |
|---|---|
| Q1 — Delivery success | 473 of 700 consignments; **67.6%** |
| Q1 — Daily average return ratio | **28.55%**, mean across 51 active close dates |
| Q1 — SLA breaches | **282** consignments (40.3%) |
| Q2 — Repeat customers, latest 7 calendar dates | **22** customers |
| Q3 — Delivered outside registered city | **66** distinct customers |
| Q4 — Top three riders per delivery city | See the full result table below |
| Q5 — Tenure >30 days and return ratio >20% | **32** riders |
| Q6 — Orders with a city-change log event | **111** orders; **26** ultimately returned |

### Q4 — Top riders by destination city

Counts include successful deliveries only. Ties are included at rank 3.

| Delivery city | Rider (ID) | Delivered |
|---|---|---:|
| Barishal | lybp (541) · lybq (542) · lybr (543) | 8 · 7 · 5 |
| Bogura | lybt (545) · lybv (547) · lybw (548) · lybu (546) | 12 · 5 · 4 · 4 |
| Chattogram | lyao (514) · lyan (513) · lyap (515) | 16 · 10 · 5 |
| Cumilla | lyas (518) · lyar (517) · lyau (520) | 14 · 12 · 8 |
| Dhaka | lyac (502) · lyab (501) · lyae (504) | 27 · 22 · 17 |
| Feni | lyaw (522) · lyax (523) · lyav (521) | 6 · 4 · 4 |
| Gazipur | lyaf (505) · lyag (506) · lyah (507) · lyai (508) | 16 · 5 · 3 · 3 |
| Khulna | lybm (538) · lybo (540) · lybl (537) | 11 · 9 · 8 |
| Mymensingh | lyaz (525) · lyba (526) · lybb (527) | 18 · 11 · 6 |
| Narayanganj | lyaj (509) · lyal (511) · lyak (510) | 11 · 6 · 6 |
| Rajshahi | lybh (533) · lybi (534) · lybj (535) | 16 · 10 · 8 |
| Sylhet | lybd (529) · lybe (530) · lybg (532) | 41 · 24 · 16 |

## Task 2 — Operations dashboard

The opening page is a one-page dispatch overview with destination and date filters, daily volume by outcome, status mix, city delivery counts, SLA and address watch items. The rider board includes delivery and return performance, tenure, search, and the Q5 watchlist. The city-change register shows parsed reason, final outcome, aging, and SLA, and supports search and CSV export. Filtered orders can also be exported as CSV. The SQL notebook includes all six assessment queries and their assumptions.

The page uses only the four supplied Excel files. Personal address lines are not copied into the public dashboard data: the customer lookup retains only the ID and registered city needed for Q3. The assessment describes its case study as fictitious, and the labels in the supplied files are anonymized.

## Source files

- `orders.xlsx` — 700 closed consignments, March 2026 through 21 April 2026
- `order_logs.xlsx` — 4,052 status and route-history entries
- `delivery_men.xlsx` — 48 riders
- `customers.xlsx` — 180 customer records
