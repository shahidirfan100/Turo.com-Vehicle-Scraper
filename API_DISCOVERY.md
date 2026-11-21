# Turo API Discovery

## Target

Public Turo vehicle search on `https://turo.com`, collected as JSON from Turo's own search API.

## Existing actor audit

- The starting source was a Remote.co jobs scraper, not a Turo actor.
- Its extracted fields were job title, company, category, location, posting date, HTML/text description, and URL. Those fields did not match the requested vehicle-search contract.
- Its input schema exposed job-search fields and its dataset view described job data. The project also contained an undefined `category` reference in the old listing-detail handler.
- The implementation was replaced because the requested target and output are different; Remote.co selectors and HTML parsing were not carried forward.

## Selected API

- Endpoint: `https://turo.com/api/v2/search`
- Method: `POST`
- Authentication: none. No API key, login, cookie, or token is required.
- Gate: the CDN answers this endpoint with JSON only for a browser-sized request. Measured 2026-11-21 from Apify containers with the `UNBLOCKER` group, one request per fresh session:

| Request shape | Samples | Result |
|---|---:|---|
| `content-type` + `referer` only | 1 | HTTP 200 JSON after 36.7 s |
| Browser-sized headers (table below) | 10 | HTTP 200 JSON in 4.4, 7.8, 21.5, 28.6, 29.8, 32.3, 37.7, 39.9, 52.5 s and one 502 after 60 s |

- A browser-sized request from a residential connection returned HTTP 200 with no proxy at all. The header set, not the proxy, is what the CDN checks first; the proxy is still required from Apify's datacenter IPs.
- Request body: `filters` with `age`, `dates` when selected, `engines`, `features`, `location`, `makes`, `models`, `tmvTiers`, and `types`; plus `flexibleType`, `searchDurationType`, and `sorts`.
- Evidence marker: HTTP 200 with `content-type: application/json`, a `vehicles` array, `totalHits`, and `searchId`.

## Request contract

| Item | Value |
|---|---|
| Method and URL | `POST https://turo.com/api/v2/search` |
| `accept` | `*/*` |
| `accept-language` | `en-US,en;q=0.9` |
| `content-type` | `application/json` |
| `origin` | `https://turo.com` |
| `referer` | The search URL being collected |
| `sec-fetch-dest` | `empty` |
| `sec-fetch-mode` | `cors` |
| `sec-fetch-site` | `same-origin` |
| Body | JSON search body described above |
| Timeout | 70 s per attempt, 2 attempts, a new proxy session per attempt |
| Transport | `impit` with the `chrome` profile, `ignoreTlsErrors` only while the Unblocker group is active |

Supporting endpoints use the same header set without `content-type` and `origin`:

- `GET /api/v1/location/geocode?location=<name>` returns an array with `geometry.location` and `addressComponents`.
- `GET /api/search/makes?country=<CC>` returns a JSON string array of makes.

## Response shape

Per vehicle the search response carries `id`, `make`, `model`, `year`, `type`, `seoCategory`, `avgDailyPrice.amount` and `.currency`, `rating`, `completedTrips`, `isAllStarHost`, `isNewListing`, `availability.start` and `.end`, `location` (city, state, country, distance, `isDelivery`, `locationSlugs`), `images[].originalImageUrl`, `badges[].label`, `tags[].label`. The envelope also carries `totalHits`, `searchId`, `aggregations`, `banners`, and `carousels`. A captured response contained 200 vehicles and `totalHits: 9201`.

## Pagination

The search response contains no cursor, page number, or offset, and `page`, `pageNumber`, `offset`, `skip`, `from`, `pagination`, and `itemsPerPage` in the request body are ignored (same 200 vehicle IDs before and after). Pagination works by narrowing the query instead:

- `filters.price` accepts `{ range: { min: { amount, currencyCode }, max: { amount, currencyCode } }, type: "TOTAL" }`. `type` is a `PriceDisplayType`: `TOTAL`, `DAILY_WITH_EST_TOTAL`, or `MONTHLY`.
- The search response reports `aggregations.priceHistogram.minimum`, `maximum`, and `increment`, which bound the price axis for that query (80-590, step 1 for the Los Angeles default).
- Bands over that axis return disjoint result sets: five bands of 0-75, 75-150, 150-300, 300-600, and 600-1200 produced 798 unique vehicles with 3 boundary overlaps out of roughly 1000 returned records.

The Actor therefore starts from the two halves of the reported price range, takes up to 200 vehicles per band, and splits a band again when its `totalHits` still exceeds the vehicles it returned. `max_pages` caps the number of search requests and a 180 s paging budget stops a run before it approaches the test timeout. A single request remains the default and is all that is needed when `results_wanted` is 200 or less.

## Field mapping to dataset fields

| Dataset field | Source path |
|---|---|
| `id` | `vehicle.id` |
| `title` | `year make model` joined |
| `make`, `model`, `year` | `vehicle.make`, `vehicle.model`, `vehicle.year` |
| `vehicle_type`, `category` | `vehicle.type`, `vehicle.seoCategory` |
| `vehicle_url` | Built from `seoCategory`, location country and slugs, make, model, `id` |
| `avg_daily_price`, `price_currency` | `vehicle.avgDailyPrice.amount`, `.currency` |
| `rating`, `completed_trips` | `vehicle.rating`, `vehicle.completedTrips` |
| `is_all_star_host`, `is_new_listing` | `vehicle.isAllStarHost`, `vehicle.isNewListing` |
| `availability_start`, `availability_end` | `vehicle.availability.start`, `.end` |
| `location_city`, `location_state`, `location_country` | `vehicle.location.city`, `.state`, `.country` |
| `location_distance_miles` | `vehicle.location.distance.value` when the unit is `MILES` |
| `is_delivery` | `vehicle.location.isDelivery` |
| `image_urls` | `vehicle.images[].originalImageUrl` |
| `badges`, `tags` | `vehicle.badges[].label`, `vehicle.tags[].label` |
| `search_id` | envelope `searchId` |
| `source_url` | The search URL supplied for URL searches only |

Absent, null, and empty values are omitted; `0` and `false` are kept.

## Rejected candidates

| Candidate | Observation | Decision |
|---|---|---|
| Search result HTML | `GET` the search URL with Unblocker: HTTP 200 in 240-296 ms, but a 95 KB app shell with no vehicle data (`vehicles` 0 matches, no `__NEXT_DATA__`, no `__APOLLO_STATE__`) | Rejected, nothing to extract |
| `GET /api/v2/search` | HTTP 405 after 44.8 s | Rejected, wrong method |
| `GET /api/v2/search/filters` | HTTP 200 in 288 ms, filters only | Not a listing source |
| Headful browser fallback | Worked: 200 JSON in about 3 s after a 10-16 s page load, but required a 200 MB browser build, Xvfb, 2048 MB of memory, and about 35 s per fallback | Removed 2026-11-21; the header fix makes it unnecessary |
| Bare API headers | 200 JSON, but the CDN challenge took 36.7 s | Superseded by the browser-sized header set |
| Reusing one proxy session | 30 s, 23 s, 30 s in one session; later 60 s 502, 21.5 s, 39.9 s | No warm-session benefit, so each attempt takes a fresh session |
| Unblocker with a US exit country | 28.6 s, 32.3 s, 4.6 s | No clear benefit, country left unset |
| `impit` `firefox` profile | Timed out at 30 s | Not used |
| Residential proxy without Unblocker | HTTP 403 on the API | Not used |
| `?page=`, `?offset=`, `?start=` | Same 200-item response boundaries | No pagination mechanism |
| `page`, `pageNumber`, `offset`, `skip`, `from`, `pagination`, `itemsPerPage` in the request body | All returned the same 200 IDs as the unfiltered search | Ignored by the API; price bands are used instead |
| Mobile/app variants | Not probed; the web API returns every required field | Not needed |

## Failure log

| Date | Run | Symptom | Cause | Change |
|---|---|---|---|---|
| 2026-11-20 | `VLSmZ7zko51cLWupA` | Bootstrap blocked: HTTP 403, title "Just a moment..." | Browser launched headless; the browser client is detectable in headless mode | Browser launched headful under Xvfb (later removed entirely) |
| 2026-11-20 | `ijYuehLCaIefGLO7z`, `kg2VaSHG8U5YgYPDa` | `page.goto: net::ERR_TOO_MANY_RETRIES`, `net::ERR_NETWORK_CHANGED` | Proxy connection dropped during the bootstrap navigation; no retry existed | Browser session retried once (removed with the browser) |
| 2026-11-20 | `Ob0GIKEFn2YxYij63` | `page.evaluate: TypeError: Failed to fetch` | The API request was sent before the page had set its session cookies | Session wait added (removed with the browser) |
| 2026-11-21 | `0cTPUlB0UuukChBl2` | `page.evaluate: TimeoutError: signal timed out` after 30 s | Missing page session, and the error did not name the endpoint | Errors now name the endpoint and status |
| 2026-11-21 | `0EpU2e9QZizwT5Qqr` | `Executable doesn't exist at /pw-browsers/chromium-1243/chrome-linux64/chrome` | The base image only shipped the headless shell for the browser revision | Dockerfile installed the browser build (removed with the browser) |
| 2026-11-21 | build `LtyXdU9R2aUTfk44j` | Direct HTTP timed out twice (15 s each), then about 35 s of browser startup, before data was saved | Bare-header request waited on the CDN challenge | Browser removed; browser-sized headers sent; 70 s per attempt, 2 attempts |

## Apify verification

- 2026-11-21, build 1.0.7, image `apify/actor-node:22`, 1024 MB, no browser:
  - `QKSeVwyv1umH1vkwi`, input `{}`: SUCCEEDED in 29 s, 20 records, no retry warnings.
  - `IdFrahEbhAcNv9KaI`, `keyword: "Tesla Model 3"`, `location: "Los Angeles"`, `results_wanted: 5`: SUCCEEDED in 39 s, 5 records, 324 reported matches.
  - `ur5PKs5VAz1E4CAZa`, proxy disabled: FAILED in 2 s with `Turo request to /api/v2/search failed after 2 attempts: HTTP 403 without JSON`. A proxy is required from Apify's datacenter IPs.
- Local run on Windows with no proxy: SUCCEEDED, 3 requested records, browser-free.
- Local run with `results_wanted: 600` and `max_pages: 6`: SUCCEEDED, 600 unique records from 5 search requests (one retried after a 403 challenge).
- Run durations include container startup of about 10 s.
- Earlier evidence, kept for history: an Unblocker run saved 10 records from 200 vehicles with 9,616 total hits, and a keyword plus location run saved 5 matching records.
