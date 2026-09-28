# Turo API Discovery

## Existing actor audit

- The starting source was a Remote.co jobs scraper, not a Turo actor.
- Its extracted fields were job title, company, category, location, posting date, HTML/text description, and URL. Those fields did not match the requested vehicle-search contract.
- Its input schema exposed job-search fields and its dataset view described job data. The project also contained an undefined `category` reference in the old listing-detail handler.
- The implementation was replaced because the requested target and output are different; Remote.co selectors and HTML parsing were not carried forward.

## Selected API

- Endpoint: `https://turo.com/api/v2/search`
- Method: `POST`
- Authentication: No explicit API key or authorization header appeared in the observed browser request. The successful request was made in a Turo browser context; browser-managed cookies and the browser network profile are not reproduced by a plain Impit request.
- Required request context: same-origin Turo browser context for the fallback, and `content-type: application/json` for the search POST. The browser supplies its own normal request context. No tokens, cookies, or response bodies are written to normal logs.
- Request body: `filters` with `age`, `dates` when selected, `engines`, `features`, `location`, `makes`, `models`, `tmvTiers`, and `types`; plus `flexibleType`, `searchDurationType`, and `sorts`.
- Evidence marker: HTTP 200 JSON with a `vehicles` array, `totalHits`, and `searchId`.
- Pagination: the observed response contained 200 vehicles and `totalHits` greater than 200, but no cursor, page number, offset, or continuation token. Direct requests with `?page=2`, `?offset=200`, and `?start=200` returned the same first and last vehicle IDs as the initial response. Pagination beyond the single response is not implemented or claimed. `max_pages` is retained as a safety setting and the actor logs this source limitation.
- Result cap: one response returned 200 vehicle records; `results_wanted` caps how many are saved from that batch.
- Fields available in the search response: vehicle ID, make, model, year, vehicle type/category, average daily price and currency, rating, completed-trip count, host flags, availability start/end, listing city/state/country, distance, delivery flag, image URLs, badges, tags, search ID, and total result count.
- Fields mapped to the dataset: vehicle ID/title/make/model/year/type/category, listing URL, average daily price/currency, rating, completed trips, host/listing flags, availability, location/distance, delivery, images, badges, tags, search ID, and source search URL. Null and empty fields are omitted.
- Fields previously present in the Remote.co actor but not applicable to Turo: company, job category, posting date, and job descriptions.

## Candidate matrix

| Candidate | Profile/request | Status and response marker | Fields/pagination | Decision |
|---|---|---:|---|---|
| Turo web search API | Observed browser POST to `/api/v2/search` with JSON body | HTTP 200 JSON; `vehicles` array (200 records), `totalHits`, and `searchId` | Vehicle identity, prices, availability, location, host flags, images, badges, and tags; one response only | Selected. Meets the vehicle-listing output need and is used directly as JSON. |
| Turo location geocoder | Observed `GET /api/v1/location/geocode?location=...` | HTTP 200 JSON array with `formattedAddress`, `geometry.location`, `placeId`, and address components | Supplies coordinates/country for a location input; no paging | Selected for text-location searches. |
| Turo vehicle makes | Observed `GET /api/search/makes?country=US` | HTTP 200 JSON string array of makes | Supports keyword-to-make/model filter resolution; no paging | Selected for keyword filters. |
| Impit direct request | `POST /api/v2/search`, Chrome profile, JSON body and Turo search referer | Local and Apify requests returned HTTP 403 with HTML content, not the expected JSON marker | No usable records | Kept as the fast first attempt; browser-backed JSON fallback is used when direct HTTP is declined. No anti-bot bypass is claimed. |
| Apify Residential proxy | Browser navigation to the configured Turo search URL, with US Residential proxy | First navigation timed out waiting for DOM readiness; after switching to response commit, Turo returned HTTP 403 | No usable records | Authenticated proxy routing was fixed by separating proxy username/password for Chromium, but Turo still declined the response. |
| Apify Unblocker with Impit | `POST /api/v2/search` using the observed JSON body through Apify Unblocker | After applying the route-specific TLS exception, HTTP 200 JSON contained 200 vehicles, `totalHits: 9614`, and a `searchId`; the Actor saved 10 | Same approved vehicle fields; one 200-item response and no continuation token | Selected for the Apify default because this was the only verified cloud request path that returned data. Proxy usage may incur account charges. |
| Search URL query pagination | `page=2`, `offset=200`, and `start=200` appended to the observed search endpoint | HTTP 200, but same 200-item response boundaries | No page advancement | Rejected as a pagination mechanism. |
| Search-page HTML / DOM | Not used for data extraction | Not evaluated as a source | Would not satisfy the API-only requirement | Rejected. The fallback uses a browser only to send/read the JSON API request; listing HTML is never parsed. |
| Mobile/app variants | Not probed because the observed web API supplied the required fields in a replayable browser flow | Not tested | Not needed for the selected flow | Not selected. |

## Request behavior

The observed POST used JSON content type and a Turo search-page referer. Plain Impit access returned 403 HTML locally and from Apify without a proxy. The verified Apify run succeeded through Impit with Apify Unblocker after applying a TLS certificate exception only for that explicitly selected group; the response contained 200 vehicles, `totalHits: 9614`, and a `searchId`, and the Actor saved 10 records. If direct HTTP access is declined, the Actor can fall back to a browser-backed request to the same JSON endpoints. That fallback reads JSON responses only and does not extract listing data from HTML.

For text locations, the actor calls the observed geocoder and passes its coordinates into the search filter. For keywords, it resolves known make names from the observed makes endpoint and maps `make model` to the `makes` and `models` arrays; make-only, model-only, and common vehicle-type searches are supported. URL searches map observed location, date/time, age, make/model/type, flexible-duration, and sort parameters into the API request body.

Proxy settings are passed through Apify's `proxyConfiguration` input, which defaults to the tested `UNBLOCKER` group because direct and US Residential requests were declined. The Unblocker route initially returned certificate-authority errors. The Actor now disables certificate verification only when an active Apify `UNBLOCKER` proxy is selected; direct, Residential, custom-proxy, and local requests retain normal TLS verification. Proxy availability and usage charges depend on the user's Apify account.

## Apify verification

- Default URL run with no caller-supplied proxy configuration: succeeded using the schema's Unblocker default. Turo returned 200 vehicles and reported 9,616 total hits; the Actor saved 10 requested records.
- Keyword and location run with `keyword: "Tesla Model 3"`, `location: "Los Angeles"`, `results_wanted: 5`, and `max_pages: 3`: succeeded without a caller-supplied URL or proxy setting. All five saved items matched the requested Tesla Model 3, confirming user search inputs took priority over the default URL. Turo returned one 200-vehicle batch with 336 total hits, and the Actor correctly reported that additional pages are unavailable.
- The inspected output contained no null-valued fields. Proxy verification used Apify Unblocker and may consume proxy units.
