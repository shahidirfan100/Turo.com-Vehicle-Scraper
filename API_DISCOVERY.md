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
- Authentication: none. The CDN sets bot cookies (`td_dv_uid`, `__cf_bm`) on the first HTML response, and a session that carries them is answered without a challenge.
- Gate: the CDN answers this endpoint with JSON only for a browser-sized request, and it challenges some fresh sessions until the page has set its cookie. Measured on 2026-11-21 and 2026-12-01:

| Request shape | Samples | Result |
|---|---:|---|
| `content-type` + `referer` only | 1 | HTTP 200 JSON after 36.7 s |
| Browser-sized headers (table below) | 10 | HTTP 200 JSON in 4.4, 7.8, 21.5, 28.6, 29.8, 32.3, 37.7, 39.9, 52.5 s and one 502 after 60 s |
| Browser-sized headers after a page load in the same session (2026-12-01, residential) | 12 | HTTP 200 JSON every time in 1.9-3.2 s, 200 vehicles, `totalHits` 9044 |

- A browser-sized request from a residential connection returned HTTP 200 with no proxy at all. The header set, not the proxy, is what the CDN checks first; the proxy is still required from Apify's datacenter IPs. Apify's residential group answers in 2-3 s, while the Unblocker group takes 14-45 s and returns empty-bodied 502s in bursts.
- The search page response sets `td_dv_uid` and `__cf_bm`. The page itself carries no vehicle data (95 KB app shell), so it is used only to warm the session before the API call.
- Request body: `filters` with `age`, `dates` when selected, `engines`, `features`, `location`, `makes`, `models`, `tmvTiers`, and `types`; plus `flexibleType`, `searchDurationType`, and `sorts`.
- Allowed enum values verified live on 2026-12-16: `searchDurationType` is `DAILY` or `LONG_DURATION` (`MONTHLY` is rejected with HTTP 400); `flexibleType` is `NOT_FLEXIBLE` or `FLEXIBLE_DEFAULT` (`FLEXIBLE` is rejected); `sorts.type` is `RELEVANCE`, `SCORE`, `PRICE`, `DISTANCE`, or `RANDOMIZED` (URL `sortType=PRICE_LOW` / `PRICE_HIGH` are translated to `PRICE` with `ASC` / `DESC`); `engines` accepts `GAS`, `HYBRID`, `ELECTRIC`, or `DIESEL`; `types` also accepts `CONVERTIBLE`, `COUPE`, `SEDAN`, `CARGO_VAN`, `BOX_TRUCK`, and the SUV size types.
- Evidence marker: HTTP 200 with `content-type: application/json`, a `vehicles` array, `totalHits`, and `searchId`. A local run on 2026-12-16 also got HTTP 200 directly from the API without the warm-up, while the warm-up GET returned the Cloudflare managed challenge (HTTP 403) and still set `__cf_bm`; the warmed session stayed the default because prior cloud samples showed colder sessions challenged.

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
| Session | New session: fresh proxy session, `GET` the search URL with navigation headers into a cookie jar, then the API call on the same client. Successful sessions are reused for later calls in the same run; a failed call drops the session so the next attempt warms a fresh proxy session |
| Retries | up to 10 attempts, 2 s delay plus up to 300 ms jitter, `Retry-After` honored (seconds or HTTP date), one shared 240 s budget per call; 400/401/404/422 are terminal |
| Transport | `impit` with the `chrome` profile; `IMPIT_BROWSER` overrides it internally for diagnostics, `ignoreTlsErrors` only while the Unblocker group is active |
| Base URL | `https://turo.com`; `TURO_API_BASE` overrides it for the local mock checks |

Supporting endpoints use the same header set and warm-up without `content-type` and `origin`:

- `GET /api/v1/location/geocode?location=<name>` returns an array with `geometry.location` and `addressComponents`; the returned country scopes the makes lookup for keyword + location runs.
- `GET /api/search/makes?country=<CC>` returns a JSON string array of makes.

## Request flow and single points of failure

1. `GET <search URL>` in a new proxy session (warm-up) sets the CDN cookie. Single point of failure: the Cloudflare challenge can answer 403 on a poor residential exit; a failed API call drops the session and rotates to a new proxy session with a fresh warm-up, up to 10 attempts.
2. Optional `GET /api/v1/location/geocode` resolves a location name. Failure is terminal with a message naming the location.
3. Optional `GET /api/search/makes?country=<CC>` loads makes for keyword parsing. A non-array response logs a warning and still allows type/fuel/model parsing.
4. `POST /api/v2/search` returns up to 200 vehicles, `totalHits`, `searchId`, and the price histogram. A 400/401/404/422 fails fast with the Turo error detail; 403/429/5xx/timeouts rotate session.
5. If keyword mode used an exact make + model filter and Turo returned zero vehicles, `POST /api/v2/search` is retried once with the same make and without the model filter.
6. If `results_wanted` exceeds the first batch and `max_pages` > 1, subsequent `POST /api/v2/search` calls reuse the warmed session with price bands. A failed band logs a warning, rotates the session on its retry, and never discards vehicles already pushed to the dataset.

## Response shape

Per vehicle the search response carries `id`, `make`, `model`, `year`, `type`, `seoCategory`, `avgDailyPrice.amount` and `.currency`, `rating`, `completedTrips`, `isAllStarHost`, `isNewListing`, `availability.start` and `.end`, `location` (city, state, country, distance, `isDelivery`, `locationSlugs`), `images[].originalImageUrl`, `badges[].label`, `tags[].label`. The envelope also carries `totalHits`, `searchId`, `aggregations`, `banners`, and `carousels`. A captured response contained 200 vehicles and `totalHits: 9201`.

## Pagination

The search response contains no cursor, page number, or offset, and `page`, `pageNumber`, `offset`, `skip`, `from`, `pagination`, and `itemsPerPage` in the request body are ignored (same 200 vehicle IDs before and after). Pagination works by narrowing the query instead:

- `filters.price` accepts `{ range: { min: { amount, currencyCode }, max: { amount, currencyCode } }, type: "TOTAL" }`. `type` is a `PriceDisplayType`: `TOTAL`, `DAILY_WITH_EST_TOTAL`, or `MONTHLY`.
- The search response reports `aggregations.priceHistogram.minimum`, `maximum`, and `increment`, which bound the price axis for that query (80-590, step 1 for the Los Angeles default).
- Bands over that axis return disjoint result sets: five bands of 0-75, 75-150, 150-300, 300-600, and 600-1200 produced 798 unique vehicles with 3 boundary overlaps out of roughly 1000 returned records.

The Actor therefore starts from the two halves of the reported price range, takes up to 200 vehicles per band, and splits a band again when its `totalHits` still exceeds the vehicles it returned. Band requests reuse the warmed session, and a failed band gets a fresh session on retry. `max_pages` caps the number of search requests and a 120 s paging budget stops a run before it approaches the test timeout. A single request remains the default and is all that is needed when `results_wanted` is 200 or less.

## URL and keyword normalization

- Empty `latitude=` / `longitude=` parameters are treated as missing, so the `location` name is geocoded instead of searching around `0,0`.
- `searchDurationType=MONTHLY` is mapped to `LONG_DURATION`; monthly URLs without daily `startDate`/`endDate` take `monthlyStartDate`/`monthlyEndDate` as the trip dates.
- `sortType=PRICE_LOW` and `PRICE_HIGH` map to `PRICE` with the matching direction; invalid sort values fall back to `RELEVANCE`.
- `flexibleType=FLEXIBLE` maps to `FLEXIBLE_DEFAULT`.
- Keyword parsing maps vehicle types (`SUV`, `convertible`, `sedan`, `coupe`, `cargo van`, `box truck`, etc.) and fuel types (`electric`/`EV`, `hybrid`, `diesel`, `gas`/`petrol`) to API `types` and `engines` filters, including combined phrases such as `electric SUV` or `Toyota hybrid`. A make/model keyword that returns zero results retries once with the make only.

## Field mapping to dataset fields

| Dataset field | Source path |
|---|---|
| `id` | `vehicle.id` |
| `title` | `year make model` joined |
| `make`, `model`, `year` | `vehicle.make`, `vehicle.model`, `vehicle.year` |
| `vehicle_type`, `category` | `vehicle.type`, `vehicle.seoCategory` |
| `vehicle_url` | Built from `seoCategory`, location country and slugs, make, model, `id` |
| `avg_daily_price`, `price_currency` | `vehicle.avgDailyPrice.amount`, `.currency` |
| `estimated_quote` | `vehicle.estimatedQuote` (raw object when present) |
| `rating`, `completed_trips` | `vehicle.rating`, `vehicle.completedTrips` |
| `host_id`, `number_of_seats`, `large_luggage_capacity` | `vehicle.hostId`, `vehicle.numberOfSeats`, `vehicle.largeLuggageCapacity` |
| `is_all_star_host`, `is_new_listing`, `is_favorited_by_searcher` | `vehicle.isAllStarHost`, `vehicle.isNewListing`, `vehicle.isFavoritedBySearcher` |
| `availability_start`, `availability_end` | `vehicle.availability.start`, `.end` |
| `location_city`, `location_state`, `location_country` | `vehicle.location.city`, `.state`, `.country` |
| `location_latitude`, `location_longitude` | `vehicle.location.homeLocation.lat`, `.lng` |
| `location_id`, `location_slug` | `vehicle.location.locationId`, `vehicle.location.locationSlugs.en_US` |
| `location_distance_miles` | `vehicle.location.distance.value` when the unit is `MILES` |
| `is_delivery`, `reservation_delivery_type` | `vehicle.location.isDelivery`, `vehicle.location.reservationDeliveryType` |
| `image_urls`, `image_url_templates` | `vehicle.images[].originalImageUrl`, `.resizeableUrlTemplate` |
| `badges`, `badge_details` | `vehicle.badges[].label`, and label/type/variant/variantRole objects |
| `tags`, `tag_details` | `vehicle.tags[].label`, and label/type objects |
| `search_id` | envelope `searchId` |
| `source_url` | The search URL supplied for URL searches only |

All per-vehicle fields present in the search API response are mapped; no vehicle detail page is requested.

Absent, null, and empty values are omitted; `0` and `false` are kept.

## Session and profile matrix

One variable per row; record count is the number of vehicles returned by one search. Every measurement is from 2026-12-01 unless dated otherwise.

| # | Profile and proxy | Session | Result |
|---|---|---|---|
| 1 | `chrome`, no proxy | API headers only, no page load | 200 JSON, 200 vehicles, 2.4 s, 1 of 1 |
| 2 | `chrome`, no proxy | Page load, then the API call in the same session | 200 JSON, 200 vehicles, 1.9-3.2 s, 12 of 12 |
| 3 | `chrome`, Apify Unblocker | API headers only, fresh session per attempt | 200 JSON in 4-52 s, one 502 in 10 (2026-11-21); two empty-bodied 502s at about 50 s each on the first failing run |
| 4 | `chrome`, Apify Unblocker | Page load then the API call, up to 6 attempts in 120 s | 2 of 3 platform runs succeeded, one after 4 retries and one failing with six 502s; each request took 14-45 s |
| 5 | `chrome` (impit `firefox` also tried) | API headers | `firefox` timed out at 30 s (2026-11-21), not used |
| 6 | `chrome`, Apify residential US | Page load then the API call on every attempt | 4 of 4 platform runs succeeded with no retry, 1.6-3 s each, 20 records |
| 7 | `chrome`, Apify residential US | API headers only on the first attempt, warm-up on retries | 5 search calls: two 403 challenges on a cold first attempt, each cleared by the warmed retry |

Row 6 is the default. Rows 6 and 7 differ only in whether the first attempt loads the page: without the page cookie the CDN answered 403 twice, and with it every attempt passed. The Unblocker group is what fails here, not the request shape, so it is not the default.
## Rejected candidates

| Candidate | Observation | Decision |
|---|---|---|
| Search result HTML | `GET` the search URL with Unblocker: HTTP 200 in 240-296 ms, but a 95 KB app shell with no vehicle data (`vehicles` 0 matches, no `__NEXT_DATA__`, no `__APOLLO_STATE__`) | Rejected, nothing to extract |
| `GET /api/v2/search` | HTTP 405 after 44.8 s | Rejected, wrong method |
| `GET /api/v2/search/filters` | HTTP 200 in 288 ms, filters only | Not a listing source |
| Headful browser fallback | Worked: 200 JSON in about 3 s after a 10-16 s page load, but required a 200 MB browser build, Xvfb, 2048 MB of memory, and about 35 s per fallback | Removed 2026-11-21; the header fix makes it unnecessary |
| Bare API headers | 200 JSON, but the CDN challenge took 36.7 s | Superseded by the browser-sized header set |
| Reusing one proxy IP across attempts | 30 s, 23 s, 30 s in one session; later 60 s 502, 21.5 s, 39.9 s | No latency benefit, so each attempt takes a fresh proxy session; only the CDN cookie is carried inside an attempt |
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
| 2026-12-01 | `vfOyqUACKI6tToZDC` | three 502s, run failed after 46 s with 74 s of the budget unused | The attempt cap was 3 while the time budget was 120 s | Attempts raised to 6 with a 2/4/8/12/15 s backoff, still inside the same budget |
| 2026-12-01 | `SLV7J0kHx6ewYpITf` | six 502s in 120 s, run failed | The Unblocker group returned an empty-bodied 502 for every session during that window | Default proxy changed to the residential group, which answered in 2-3 s on the same build |
| 2026-12-01 | `ccwE8yptm47rUTnK3`, `82J9ex8C2Mef5G7Tf` | a cold first attempt answered 403 with the Cloudflare challenge page, then the warmed retry passed | The API call went out before the session had the page cookie the CDN sets | The search page is now loaded in every attempt, before the API call |
| 2026-12-01 | build `g3Gk2UMUuok1EbqIS` | `/api/v2/search` HTTP 502 without JSON on both attempts, 52 s and 46 s, run failed | Cause could not be isolated at the time: every attempt was a JSON `POST` from a brand-new Unblocker session with no CDN cookie, the Unblocker returned empty-bodied 502s, and the error kept no response detail | Page warm-up with its own navigation headers into a cookie jar per attempt, 3 attempts inside a 120 s budget, and the failure log now records status, `server` / `cf-mitigated`, and 120 body characters |
| 2026-12-05 | `FfpDh4XWJAUhGb8Um`, `QiRIPdIFhTVkk2YZX`, `6EbSEj57TOHZN9KbK`, `aSCW9a32fbVg4lujQ` on 1.0.17 | Six consecutive HTTP 403 Cloudflare challenge pages; 4 of 15 runs failed on the same URL input | The CDN challenged every fresh residential session during those windows, and 6 attempts with a growing backoff exhausted before the challenge cleared | 10 attempts with flat 2 s delays inside the 240 s budget (1.0.18/1.0.19: 21/21 passed); 1.0.20 additionally reuses a successful session across calls and retries 400/401/404/422 only once with Turo's error detail |
| 2026-12-16 | local live probe | `keyword: "electric"` returned 0 vehicles; `models: ["electric"]` is not a fuel filter | Keyword parsing treated every unknown word as a model | Fuel phrases map to `engines` (`ELECTRIC` etc.), vehicle types map to `types` (including `CONVERTIBLE`, `CARGO_VAN`), and make+model zero-hit searches retry once with the make only |
| 2026-12-16 | local live probe | Monthly URL with `searchDurationType=MONTHLY` failed with HTTP 400; monthly dates were ignored | API enum accepts `LONG_DURATION`, not `MONTHLY`; parser never read `monthlyStartDate`/`monthlyEndDate` | Normalize URL aliases (`MONTHLY`→`LONG_DURATION`, `PRICE_LOW`→`PRICE`/`ASC`, `FLEXIBLE`→`FLEXIBLE_DEFAULT`) and parse monthly dates |
| 2026-12-16 | local live probe | URL with `latitude=&longitude=` parsed a `0,0` search area instead of geocoding `location` | `Number('')` is `0`, which passed the coordinate finite check | Trim coordinates and treat empty strings as missing |

## Apify verification

- 2026-12-16, build 1.0.20, residential US:
  - `HA8GGMXlNmcIZSWzF` (default input): SUCCEEDED in about 3 s after container start, 20 records, 9,219 reported matches, no retries.
  - `jCKPskc1uV53g8axI` (`keyword: "electric SUV"`, `location: "Los Angeles"`, `results_wanted: 5`): SUCCEEDED, 5 records from 625 matches, no retries.
  - `2HfbZJbIW8yNsNKv6` (`results_wanted: 250`, `max_pages: 4`): SUCCEEDED in 8 s, 250 unique records from 3 requests (200 + 50 in two batches), no retries.
  - Local on the same code: 19/19 unit tests, lint clean; monthly URL (`MONTHLY`→`LONG_DURATION` with monthly dates) and `sortType=PRICE_LOW` returned records; a local mock recovered HTTP 429 with `Retry-After`, HTTP 502, and malformed HTTP 200 JSON, and failed fast once on HTTP 400 with the Turo error detail.
- 2026-12-05, build 1.0.18, residential US, six impit profiles (internal `IMPIT_BROWSER`, not an input) with 2 runs each: 12/12 succeeded. `chrome` and `chrome151` needed no retry (3-6 s); `chrome142` needed 0-4 retries (4-15 s); `firefox` 2-3 (11-14 s); `firefox144` 6-8 (22-33 s); `firefox158` 0 (3 s). Before the attempt cap was raised from 6 to 10, three of the same 12 samples failed with six consecutive 403 challenge pages. The profile is not the lever; the number of fresh proxy sessions is. Keyword, location, and keyword+location each passed 2/2 runs with 3 records (2,687 / 6,934 / 327 reported matches).
- 2026-12-01, builds 1.0.15 and 1.0.16, image `apify/actor-node:22`, 1024 MB, residential proxy default, no browser:
  - `qoj33mLglXdyzys46` (1.0.16), default input: SUCCEEDED in 2 s after container start, 20 records, no retries.
  - `RgtxykGRvGwY2o6DM`, `Cb4KsLHQsZ96PYRCU`, `WsDxd5CuwSxALpDwZ`, `vD6de3lXNz2cjaSxt` (1.0.15), default input: SUCCEEDED in 2-3 s each, 20 records, no retries.
  - `v8UgJ3MWRkew1kAoW`, `keyword: "Tesla Model 3"`, `location: "Los Angeles"`, `results_wanted: 3`: SUCCEEDED in 3 s, 3 records, 332 reported matches.
  - `82J9ex8C2Mef5G7Tf`, `results_wanted: 250`, `max_pages: 4`: SUCCEEDED in 8 s, 250 unique records from 3 search requests.
  - Earlier on the same day, build 1.0.13 with the Unblocker group: `Pi1KJ7QVQU4QRgxpb` succeeded after 4 retries, `elqL40zAR8AWJKNIt` after 1, `SLV7J0kHx6ewYpITf` failed with six 502s.
- 2026-12-01, local Windows with no proxy: URL mode saved 5 of 5 records in one request; keyword plus location saved 3 of 3 from 332 matches; `results_wanted: 250` saved 250 unique records from 3 requests. A local mock API answering 502 twice and 200 once saved its record on the third attempt; a mock answering 200 with HTML failed after 6 attempts with exit code 1 and no dataset items.
- 2026-11-21, build 1.0.7, image `apify/actor-node:22`, 1024 MB, no browser:
  - `QKSeVwyv1umH1vkwi`, input `{}`: SUCCEEDED in 29 s, 20 records, no retry warnings.
  - `IdFrahEbhAcNv9KaI`, `keyword: "Tesla Model 3"`, `location: "Los Angeles"`, `results_wanted: 5`: SUCCEEDED in 39 s, 5 records, 324 reported matches.
  - `ur5PKs5VAz1E4CAZa`, proxy disabled: FAILED in 2 s with `Turo request to /api/v2/search failed after 2 attempts: HTTP 403 without JSON`. A proxy is required from Apify's datacenter IPs.
- Local run on Windows with no proxy: SUCCEEDED, 3 requested records, browser-free.
- Local run with `results_wanted: 600` and `max_pages: 6`: SUCCEEDED, 600 unique records from 5 search requests (one retried after a 403 challenge).
- Run durations include container startup of about 10 s.
- Earlier evidence, kept for history: an Unblocker run saved 10 records from 200 vehicles with 9,616 total hits, and a keyword plus location run saved 5 matching records.
