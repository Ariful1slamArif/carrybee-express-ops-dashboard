# CarryBee Express — Dispatch desk

A compact operations dashboard and SQL assessment for the supplied CarryBee Express case study. The interface is a hand-built static site: plain HTML, CSS, and JavaScript, with no framework, package install, tracking, or backend service.

## Run locally

Open `index.html` directly in a browser, or run a local web server from this folder:

```powershell
python -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000).

## What's included

- **Dispatch overview:** destination and date filters; order volume and final-status charts; delivery success, daily average return ratio, and SLA breach metrics; city and route watch items.
- **Rider board:** deliveries, returns, return ratio, tenure, text search, and riders meeting the Q5 thresholds.
- **City changes:** searchable, outcome-filtered city-change register, reason parsing, elapsed time and SLA flags, plus CSV export.
- **SQL notebook:** all six assessment queries with copy buttons and their calculation notes.
- **CSV exports:** download the filtered order view or the city-change register.
- **Responsive layout:** tuned for both wide and narrow screens.

All dates and measurements are derived from the assessment workbooks. The date range runs **2 March–21 April 2026** using order close date. City-level analysis uses `pickup_city` and `delivery_city`, as the brief specifies. Customer addresses are reduced to registered city before publication; street and zone text and customer names are not included in `data/customers.json`.

## Deploy with GitHub Pages

The workflow in `.github/workflows/pages.yml` publishes the static site whenever a commit reaches `main`. In the repository's **Settings → Pages**, choose **GitHub Actions** as the build and deployment source. The repository must be public for the assessment's public demo requirement.

The hosted URL will be `https://<account>.github.io/<repository>/` after GitHub Pages finishes its first deployment.

## Source and results

See [`docs/assessment.md`](docs/assessment.md) for the assignment assumptions and computed answers, and [`analysis.sql`](analysis.sql) for editable PostgreSQL queries. Source data is the fictional, anonymized assessment dataset provided with the task.
