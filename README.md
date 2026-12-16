## What does Turo Vehicle Scraper do?

Turo Vehicle Scraper collects public vehicle listings from Turo and saves them as structured dataset records. Search with a Turo results URL, a vehicle make or model keyword, a vehicle type or fuel type, a location, or a keyword and location together. The results can support vehicle availability research, rental-price comparisons, market monitoring, and data enrichment.

Each result can include the vehicle name, make, model, year, daily price, estimated quote, rating, completed trips, host ID, seat and luggage capacity, host and listing flags, location and coordinates, delivery details, images and resize templates, badges, tags, and a direct listing link. All fields come from Turo's own search API response; the Actor does not open vehicle detail pages. Only values present in the source are included, so unavailable data is omitted rather than filled with `null`.

## Why use Turo Vehicle Scraper?

- **Compare rental listings** - Review vehicle types, years, daily prices, ratings, and locations in one dataset.
- **Research local supply** - Search a city or use a saved Turo search URL to focus on a market.
- **Track vehicle segments** - Search by make, model, vehicle type, or fuel type, such as `Tesla Model 3`, `SUV`, `convertible`, or `electric SUV`.
- **Automate collection** - Run the Actor on demand or schedule recurring searches in Apify.
- **Export and connect results** - Download data or use Apify integrations to move it into spreadsheets, webhooks, and other workflows.

## What data can you extract from Turo?

| Field | Type | Description |
|---|---|---|
| `id` | Integer | Turo vehicle listing ID. |
| `title` | String | Vehicle year, make, and model combined when available. |
| `make` | String | Vehicle manufacturer. |
| `model` | String | Vehicle model. |
| `year` | Integer | Vehicle model year. |
| `vehicle_type` | String | Vehicle type reported by Turo. |
| `category` | String | Turo listing category, such as `SUV` or `CAR`. |
| `vehicle_url` | String | Direct Turo vehicle listing link when it can be constructed from the returned listing data. |
| `avg_daily_price` | Number | Average daily price shown in the search results. |
| `price_currency` | String | Currency code for the listed daily price. |
| `estimated_quote` | Object | Estimated quote returned by Turo when the search includes a quote context. |
| `rating` | Number | Vehicle rating when available. |
| `completed_trips` | Integer | Completed trip count when available. |
| `host_id` | Integer | Turo host identifier when supplied. |
| `number_of_seats` | Integer | Vehicle seat count when supplied. |
| `large_luggage_capacity` | Integer | Number of large suitcases reported by Turo. |
| `is_all_star_host` | Boolean | Whether Turo marks the host as an All-Star Host. |
| `is_new_listing` | Boolean | Whether the vehicle is marked as a new listing. |
| `is_favorited_by_searcher` | Boolean | Favorited flag returned by the search API. |
| `availability_start` | String | Availability start value when supplied by the search result. |
| `availability_end` | String | Availability end value when supplied by the search result. |
| `location_city` | String | Listing city. |
| `location_state` | String | Listing state or region. |
| `location_country` | String | Listing country code. |
| `location_latitude` | Number | Vehicle home-location latitude when supplied. |
| `location_longitude` | Number | Vehicle home-location longitude when supplied. |
| `location_id` | Integer | Turo location identifier when supplied. |
| `location_slug` | String | Turo location slug used in listing URLs. |
| `location_distance_miles` | Number | Distance from the searched location in miles when supplied. |
| `is_delivery` | Boolean | Whether delivery is available for the listing. |
| `reservation_delivery_type` | String | Delivery reservation type reported by Turo. |
| `image_urls` | Array of strings | Listing image URLs. |
| `image_url_templates` | Array of strings | Resizable image URL templates from Turo. |
| `badges` | Array of strings | Listing badge labels, when present. |
| `badge_details` | Array of objects | Badge label, type, variant, and variant role when present. |
| `tags` | Array of strings | Listing tag labels, when present. |
| `tag_details` | Array of objects | Tag label and type when present. |
| `search_id` | String | Identifier returned for the Turo search. |
| `source_url` | String | The Turo search URL used for URL-based searches. Keyword and location searches do not report an unrelated URL. |

Fields such as ratings, availability, badges, or delivery details can vary by listing. A missing value is omitted from that record.

## How to use Turo Vehicle Scraper

1. Open the Actor in Apify Console.
2. Choose a Turo search URL, a vehicle keyword, a location, or a keyword and location together.
3. Set the maximum number of results to save.
4. Run the Actor and inspect the dataset preview.
5. Download the dataset or connect it to your Apify workflow.

When using the Console form, clear the prefilled URL if you want to run a URL-only search with your own URL. If a keyword or location is entered, that search input takes precedence over the URL.

## Input Parameters

| Parameter | Type | Required | Default | Description |
|---|---|---:|---|---|
| `url` | String | No | Los Angeles Turo search URL | Turo search-results URL. Used when neither `keyword` nor `location` is supplied. |
| `keyword` | String | No | - | Vehicle make, model, vehicle type, or fuel type. Examples: `Tesla Model 3`, `SUV`, `convertible`, `electric`, `electric SUV`. Takes precedence over `url`. |
| `location` | String | No | - | City or place name. Can be used alone or together with `keyword`; takes precedence over `url`. |
| `results_wanted` | Integer | No | `20` | Maximum number of results to save from the available search response. Minimum: `1`. |
| `max_pages` | Integer | No | `1` | Maximum Turo search requests. Turo returns at most 200 vehicles per request, so a higher value lets the Actor page through more results with price bands. Extra requests reuse the warmed session and switch to a fresh session only if one is challenged. |
| `proxyConfiguration` | Object | No | Apify residential, United States | Proxy configuration. Turo declines direct requests from Apify and is slow to answer through the Unblocker group, so the default uses residential addresses. Proxy usage is billed per gigabyte; replace or disable the setting if appropriate for your account. |

If no search input is provided, the Actor uses the Los Angeles URL shown as the default. A supplied keyword and/or location takes priority over the URL. Keyword-only searches use the United States as the country scope; a supplied location is resolved to its search area.

## Usage Examples

### Search with a Turo URL

Use the provided Los Angeles search URL or replace it with another Turo search-results URL. The Actor keeps supported location, date, vehicle, and sort filters from the URL.

```json
{
  "url": "https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&deliveryLocationType=googlePlace&endDate=&endTime=&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=&startTime=",
  "results_wanted": 20
}
```

### Search a vehicle keyword and location

Combine a make/model or supported vehicle type with a city to narrow the search.

```json
{
  "keyword": "Tesla Model 3",
  "location": "Los Angeles",
  "results_wanted": 50
}
```

### Search by location only

Use a city or place name to collect listings around that location.

```json
{
  "location": "Miami, Florida",
  "results_wanted": 30
}
```

### Search a vehicle type or fuel type

Use a supported type or fuel keyword, together or separately.

```json
{
  "keyword": "electric SUV",
  "location": "Los Angeles",
  "results_wanted": 30
}
```

### Search a date-filtered Turo URL

A URL can include trip dates and times. Use both `startDate` and `endDate` when providing dates.

```json
{
  "url": "https://turo.com/us/en/search?country=US&latitude=34.0549076&longitude=-118.242643&location=Los%20Angeles&startDate=10%2F16%2F2026&endDate=10%2F19%2F2026&startTime=10%3A00&endTime=10%3A00",
  "results_wanted": 100,
  "max_pages": 1
}
```

## Sample Output

The following example shows a listing shape returned for a Los Angeles search. Results change as Turo listings and prices change.

```json
{
  "id": 3905389,
  "title": "2023 Ford Escape",
  "make": "Ford",
  "model": "Escape",
  "year": 2023,
  "vehicle_type": "SUV",
  "category": "SUV",
  "vehicle_url": "https://turo.com/us/en/suv-rental/united-states/los-angeles-ca/ford/escape/3905389",
  "avg_daily_price": 45.09,
  "price_currency": "USD",
  "rating": 5,
  "completed_trips": 2,
  "is_all_star_host": true,
  "is_new_listing": true,
  "location_city": "Los Angeles",
  "location_state": "CA",
  "location_country": "US",
  "location_distance_miles": 1.5274172055900106,
  "is_delivery": false,
  "image_urls": [
    "https://images.turo.com/media/vehicle/images/9RjG2t7cSw-VjnV5orp5IA.jpg"
  ],
  "tags": [
    "Unlimited miles"
  ],
  "search_id": "Kz0KJZ2D",
  "source_url": "https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&endDate=10%2F19%2F2026&endTime=10%3A00&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=10%2F16%2F2026&startTime=10%3A00"
}
```

## Result Limits and Pagination

Turo's search API returns at most 200 vehicles per request and has no cursor or page offset. To collect more than 200, the Actor splits the search into disjoint price bands taken from the price range Turo reports for the same query, and requests each band separately. Bands are split again when a band still reports more matches than it returned.

Each band is one more request, so `max_pages` limits how many requests a run may send, and `results_wanted` limits how many vehicles are saved. With the default `max_pages` of `1`, a run makes one request and saves at most 200 vehicles. Extra requests reuse the warmed proxy session, and the Actor rotates to a fresh session if Turo challenges one; the run stops after about two minutes of paging with whatever it has saved. The Actor logs the number of requests used and warns when the search has more matches than the run saved.

## Tips for Best Results

- Use a Turo search-results URL copied from Turo when you need specific dates, sort order, or vehicle filters. Daily and monthly (long-duration) URLs are supported.
- Enter a make and model together, such as `Toyota RAV4`, or use a supported vehicle or fuel type such as `SUV`, `convertible`, or `electric SUV`.
- Use the city or place name Turo recognizes for more targeted location results.
- Start with a modest `results_wanted` limit to review the dataset fields before scheduling larger runs.
- Check results promptly when comparing prices because rental availability and prices can change.
- With the default `max_pages` of `1`, the run saves only from Turo's first response even if the search reports a larger total. Raise `max_pages` when you need more than 200 vehicles.
- The default residential proxy setting is billed per gigabyte. One search response is about 250 KB, so review your Apify usage and change the proxy setting if needed.

## Integrations and Exports

- **Apify datasets** - Download results as JSON, CSV, Excel, XML, and other supported formats.
- **Apify API** - Retrieve dataset items or connect the Actor to an application.
- **Google Sheets** - Send listing data to a spreadsheet for review and comparison.
- **Webhooks** - Notify another service when a run finishes.
- **Make and Zapier** - Pass results into no-code workflows.
- **Scheduling** - Run repeat searches to monitor changes over time.

## Frequently Asked Questions

### Can I search by URL, keyword, or location?

Yes. Provide a Turo search URL, a vehicle make/model or supported type, a location, or a keyword and location together. Keyword and location inputs take precedence over the URL when supplied.

### Can I search for a Tesla Model 3 in a particular city?

Yes. Set `keyword` to `Tesla Model 3` and `location` to the city name. Vehicle keyword matching is intended for makes, models, supported vehicle types, and fuel types, not arbitrary listing descriptions.

### Does `max_pages` retrieve more results?

Yes, up to a point. Turo returns at most 200 vehicles per request, so the Actor pages through additional results by splitting the search into price bands, one request per band. Set `max_pages` above `1` when you want more than 200 results, and expect each extra request to take longer.

### Why is a field missing from a result?

Turo does not provide every field for every vehicle. The Actor omits absent or empty values, including values that would otherwise be `null`.

### Can I export the results to CSV or Excel?

Yes. Apify datasets can be downloaded in CSV, Excel, JSON, XML, and other supported formats.

### Can I schedule recurring searches?

Yes. Create a schedule in Apify Console to run the Actor repeatedly. Keep in mind that each run is a point-in-time search and does not guarantee a complete history of listing changes.

### Does this Actor use Apify Proxy by default?

Yes, unless you change the setting. The default uses Apify residential proxies because Turo declines direct requests from the Apify environment. Residential proxy usage is billed per gigabyte. You can replace or disable the proxy setting in the Actor input.

### Is Turo Vehicle Scraper affiliated with Turo?

No. This is an independent data-collection tool and is not endorsed by or affiliated with Turo.

## Support

For help with the Actor or to report a problem, use the Issues tab on its Apify page.

## Legal Notice

This Actor is intended for responsible collection of publicly available vehicle-search information. You are responsible for following applicable laws, privacy requirements, and Turo's terms and policies. Do not use collected data for unlawful purposes or to infringe the rights of hosts or other users.
