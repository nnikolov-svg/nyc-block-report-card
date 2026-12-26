# NYC Block Report Card ("How's my block?")

**Live at https://how2newyork.com/block/**

Type any New York City address and get a report card for the area around it: rat and noise complaints, reported crime, restaurant inspection grades, street trees and the nearest subway station. Every number comes from official NYC open data, and each one is compared with a random sample of locations in the same borough.

Everything runs in the visitor's browser. There is no backend, no account, no API key and no tracking in the tool itself. The page calls the public NYC GeoSearch and Socrata (NYC Open Data) APIs directly; both send `Access-Control-Allow-Origin: *`.

## How it works

1. **Geocode.** The address goes to NYC GeoSearch (`geosearch.planninglabs.nyc`, v2). GeoSearch always returns a result, so `matchAddress()` in `core.mjs` compares the parsed house number, street and borough with each candidate. If they don't match, the page asks "Did you mean ...?" instead of guessing. Addresses outside NYC are refused.
2. **Count.** For a 150 m (about 500 ft) circle around the point, the browser sends four aggregate queries (`within_circle`, `count(*)`) to NYC Open Data. No rows with personal data are downloaded.
3. **Compare.** `data/baseline.json` holds the same measurements for 100 random tax lots per borough (from PLUTO), over the same dates and the same radius. Food is compared with 100 random graded restaurants per borough. A category score is the share of the borough sample the block beats (ties count as half), on a 1–10 scale. The overall score is the average of the available categories (at least 3).
4. **No estimates.** If a source fails or returns bad data, the category shows `n/a`. Fewer than 3 graded restaurants nearby also gives `n/a`, with the reason.

## Datasets

| Category | Dataset | What is counted |
|---|---|---|
| Address | [NYC GeoSearch](https://geosearch.planninglabs.nyc/) | lat/lon, borough, neighborhood |
| Rats | [311 Service Requests from 2020 to Present (`erm2-nwe9`)](https://data.cityofnewyork.us/d/erm2-nwe9) | `complaint_type = 'Rodent'`, last 365 full days |
| Noise | same dataset | `starts_with(complaint_type, 'Noise')`, same window |
| Safety | [NYPD Complaint Data Current (Year To Date) (`5uac-w243`)](https://data.cityofnewyork.us/d/5uac-w243) | complaints reported Jan. 1 through the latest quarterly release |
| Food grades | [DOHMH New York City Restaurant Inspection Results (`43nn-pn8j`)](https://data.cityofnewyork.us/d/43nn-pn8j) | latest A/B/C grade per restaurant; share that are A |
| Trees | [Forestry Tree Points (`hn5i-inap`)](https://data.cityofnewyork.us/d/hn5i-inap) | living trees (`tpstructure = 'Full'`) |
| Subway | [MTA Subway Stations (`39hk-dx4f`, data.ny.gov)](https://data.ny.gov/d/39hk-dx4f) | nearest station complex, straight-line distance (includes the Staten Island Railway) |
| Borough sample | [Primary Land Use Tax Lot Output, PLUTO (`64uk-42ks`)](https://data.cityofnewyork.us/d/64uk-42ks) | 100 random tax lots per borough |

The data windows in use are stored in `data/baseline.json` under `windows`. NYPD data is released quarterly, so the safety window lags by about three months; the page and the share card always print the window they used.

## Run it locally

Requires Node.js 18 or newer. There is nothing to install for the page itself.

```
node serve.mjs
# open http://localhost:8765/block/?a=123%20Bedford%20Ave%2C%20Brooklyn
```

`serve.mjs` is a tiny static server. It maps `/block/` to `index.html` and injects `markup.html` (the same fragment the live site uses).

## Rebuild the borough comparison

Run this monthly, or when the NYPD publishes a new quarter. The scripts call the same public APIs.

```
node build_baseline.mjs --n 100   # about 10-15 min: 100 random PLUTO lots per borough, all metrics; also writes data/stations.json
node build_food_baseline.mjs      # about 1 min: 100 random graded restaurants per borough
node verify.mjs "350 5th Ave, Manhattan" "123 Bedford Ave, Brooklyn"   # independent cross-check → data/verify.json
```

`verify.mjs` counts again by a different route: it downloads raw rows in a bounding box and applies its own haversine filter. In our checks, the tool and the direct counts matched exactly, except for single trees that sit right on the 150 m edge.

## Share cards (optional)

`card.html` + `card.mjs` draw a 1080×1350 or 1200×630 card for an address (`card.html?a=<address>&f=story|og`). `render_card.mjs` saves them as PNG through a headless Chrome. It needs `npm install puppeteer-core` and a Chrome started with `--remote-debugging-port=9344`; see the comment at the top of the file.

## Files

- `core.mjs`: data access, address matching, scoring. Shared by the page, the card and the Node scripts.
- `app.mjs`, `markup.html`, `style.css`, `index.html`: the page. Every CSS rule is scoped under `.blk`.
- `data/baseline.json`, `data/stations.json`: static comparison data and the subway station list.
- `build_baseline.mjs`, `build_food_baseline.mjs`, `verify.mjs`: data build and cross-check.
- `card.html`, `card.mjs`, `render_card.mjs`: share cards.
- `serve.mjs`: local static server.

## Rate limits

Each report makes 4 Socrata requests from the visitor's browser, at most 2 at a time, with retry and backoff. Complete reports are cached in `localStorage` for 24 hours. The tool sends no keys or credentials of any kind. If you deploy your own copy with heavy traffic, register a free Socrata application and add its key to the requests in `getJSON()` in `core.mjs`, as described in Socrata's developer documentation (dev.socrata.com).

## Limits

- A complaint is what someone reported, not a measured count. Busy commercial areas get more reports simply because more people pass through; the page says so when it applies.
- "Blocks" in the copy means the random tax lots in the borough sample.
- Subway distance is straight-line, not walking time.

## License

Code: MIT, see `LICENSE`. The data belongs to its publishers (City of New York, MTA) under their open-data terms. The How2NewYork name and logo in `assets/` are not covered by the MIT license; replace them in your own deployment.

Built by [How2NewYork](https://how2newyork.com/). Live version: https://how2newyork.com/block/
