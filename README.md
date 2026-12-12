# CarryBee Express — Dispatch desk

A compact operations dashboard and SQL assessment for the supplied CarryBee Express case study. The interface is a hand-built static site: plain HTML, CSS, and JavaScript, with no framework, package install, tracking, or backend service.

## Run locally

Open `index.html` directly in a browser, or run a local web server from this folder:

```powershell
python -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000).

## What's included

- **Dispatch overview:** order outcomes, daily trend, destination comparison, service levels, and operational watch items.
- **City performance:** ranked scorecards, route origin mix, rider contribution, real Bangladesh map with aggregated order lanes, and CSV export. City markers use approximate city-centre coordinates; route links are straight lines, not driving directions.
- **Rider board:** top and low success rankings, tenure and return-rate scatter, Q5 watchlist, roster search, and CSV export.
- **Order analysis:** filter by order, customer, rider, route, outcome, pickup date, or close date; open a chronological log trail and export the matching rows.
- **City changes:** reason mix, changed vs unchanged aging comparison, searchable route-change register, event details, and CSV export.
- **Data quality:** key, relationship, timestamp, status, and route checks with source-date notes.
- **SQL notebook:** six assessment queries with copy buttons and calculation notes.
- **Theme:** switch between warm paper and dark dispatch themes; the choice is saved in the browser.
- **Chart controls:** zoom in, zoom out, or reset each chart. The map also supports normal drag, wheel zoom, and Leaflet zoom buttons.
- **Responsive layout:** tuned for both wide and narrow screens.

All dates and measurements are derived from the assessment workbooks. The date range runs **2 March–21 April 2026** using order close date. City-level analysis uses `pickup_city` and `delivery_city`, as the brief specifies. Customer addresses are reduced to registered city and a structural address-part count before publication; street and zone text and customer names are not included in the public data bundle. Public map coordinates are city-centre reference points from the [Bangladesh district geocode dataset](https://github.com/nuhil/bangladesh-geocode/blob/master/districts/districts.sql), whose records point to district government portals. The basemap uses [OpenStreetMap](https://www.openstreetmap.org/copyright) with required attribution; its [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) applies.

## Deploy with GitHub Pages

In the repository's **Settings → Pages**, choose **Deploy from a branch**, then select `main` and `/(root)`. GitHub Pages will serve the static site from the repository root. The repository is public for the assessment demo requirement.

The hosted URL will be `https://<account>.github.io/<repository>/` after GitHub Pages finishes its first deployment.

## Source and results

See [`docs/assessment.md`](docs/assessment.md) for the assignment assumptions and computed answers, and [`analysis.sql`](analysis.sql) for editable PostgreSQL queries. Source data is the fictional, anonymized assessment dataset provided with the task.
