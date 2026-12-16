import { describe, expect, it } from 'vitest';

import {
    buildPriceFilter,
    buildSearchBody,
    extractApiErrorDetail,
    extractVehicles,
    isTerminalStatus,
    keywordToFilters,
    mapVehicle,
    parseRetryAfter,
    parseTuroSearchUrl,
    resolveTuroSearchInput,
} from '../src/turo.js';

const providedSearchUrl = 'https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&deliveryLocationType=googlePlace&endDate=&endTime=&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=&startTime=';

describe('Turo search URL parsing', () => {
    it('reads a search URL location and filters without requiring dates', () => {
        const parsed = parseTuroSearchUrl(providedSearchUrl);

        expect(parsed.country).toBe('US');
        expect(parsed.location).toEqual({
            country: 'US',
            type: 'area',
            point: { lat: 34.0549076, lng: -118.242643 },
        });
        expect(parsed.locationName).toBe('Los Angeles');
        expect(parsed.dates).toBeUndefined();
        expect(buildSearchBody(parsed).filters.location).toEqual(parsed.location);
    });

    it('converts date and time query parameters to the observed API shape', () => {
        const parsed = parseTuroSearchUrl('https://turo.com/us/en/search?country=US&latitude=34&longitude=-118&startDate=10%2F16%2F2026&endDate=10%2F19%2F2026&startTime=10%3A00&endTime=10%3A00');

        expect(parsed.dates).toEqual({
            start: '2026-10-16T10:00',
            end: '2026-10-19T10:00',
        });
        expect(buildSearchBody(parsed).filters.dates).toEqual(parsed.dates);
    });

    it('accepts www URLs and singular filter parameters', () => {
        const parsed = parseTuroSearchUrl('https://www.turo.com/ca/en/search?country=CA&lat=43.6532&lng=-79.3832&make=Toyota&model=RAV4&type=SUV&engine=HYBRID');

        expect(parsed.country).toBe('CA');
        expect(parsed.location.point).toEqual({ lat: 43.6532, lng: -79.3832 });
        expect(parsed.makes).toEqual(['Toyota']);
        expect(parsed.models).toEqual(['RAV4']);
        expect(parsed.types).toEqual(['SUV']);
        expect(parsed.engines).toEqual(['HYBRID']);
    });

    it('rejects non-Turo and detail-page URLs', () => {
        expect(() => parseTuroSearchUrl('https://example.com/search')).toThrow(/turo.com/);
        expect(() => parseTuroSearchUrl('https://turo.com/us/en/suv-rental/car/123')).toThrow(/search URLs/);
    });

    it('ignores empty coordinates and resolves the location by name instead of using 0,0', () => {
        const parsed = parseTuroSearchUrl('https://turo.com/us/en/search?country=US&location=Los+Angeles&latitude=&longitude=');

        expect(parsed.location).toBeUndefined();
        expect(parsed.locationName).toBe('Los Angeles');
    });

    it('normalizes URL aliases to the values the search API accepts', () => {
        const monthly = parseTuroSearchUrl('https://turo.com/us/en/search?country=US&latitude=34.05&longitude=-118.24&searchDurationType=MONTHLY&monthlyStartDate=01%2F15%2F2027&monthlyEndDate=02%2F15%2F2027');
        expect(monthly.searchDurationType).toBe('LONG_DURATION');
        expect(monthly.dates).toEqual({ start: '2027-01-15T10:00', end: '2027-02-15T10:00' });

        const sortedLow = parseTuroSearchUrl('https://turo.com/us/en/search?country=US&latitude=34&longitude=-118&sortType=PRICE_LOW&flexibleType=FLEXIBLE');
        expect(sortedLow.sortType).toBe('PRICE');
        expect(sortedLow.sortDirection).toBe('ASC');
        expect(sortedLow.flexibleType).toBe('FLEXIBLE_DEFAULT');
        expect(buildSearchBody(sortedLow).sorts).toEqual({ direction: 'ASC', type: 'PRICE' });
        expect(buildSearchBody(sortedLow).flexibleType).toBe('FLEXIBLE_DEFAULT');
    });
});

describe('Turo input-mode resolution', () => {
    const defaultUrl = 'https://turo.com/us/en/search?country=US';

    it('uses a keyword instead of a supplied URL and does not inherit URL context', () => {
        expect(resolveTuroSearchInput({ url: 'https://turo.com/us/en/search?location=Old+York', keyword: 'Tesla' }, defaultUrl))
            .toEqual({ mode: 'keyword', keyword: 'Tesla', location: '', url: undefined });
    });

    it('combines keyword and location when both are supplied', () => {
        expect(resolveTuroSearchInput({ keyword: 'Tesla Model 3', location: 'Los Angeles' }, defaultUrl))
            .toEqual({ mode: 'keyword + location', keyword: 'Tesla Model 3', location: 'Los Angeles', url: undefined });
    });

    it('uses an explicit URL or the documented default when no other mode is supplied', () => {
        expect(resolveTuroSearchInput({ url: ' https://turo.com/us/en/search?country=CA ' }, defaultUrl).url)
            .toBe('https://turo.com/us/en/search?country=CA');
        expect(resolveTuroSearchInput({}, defaultUrl).url).toBe(defaultUrl);
    });
});

describe('Turo keyword filters', () => {
    const makes = ['Mercedes-Benz', 'Tesla', 'Toyota'];

    it('splits a make and model using the longest matching make name', () => {
        expect(keywordToFilters('Mercedes-Benz GLC-Class', makes)).toEqual({
            makes: ['Mercedes-Benz'],
            models: ['GLC-Class'],
            types: [],
            engines: [],
        });
    });

    it('supports make-only, model-only, and vehicle-type keywords', () => {
        expect(keywordToFilters('Tesla', makes)).toEqual({ makes: ['Tesla'], models: [], types: [], engines: [] });
        expect(keywordToFilters('Model 3', makes)).toEqual({ makes: [], models: ['Model 3'], types: [], engines: [] });
        expect(keywordToFilters('SUV', makes)).toEqual({ makes: [], models: [], types: ['SUV'], engines: [] });
        expect(keywordToFilters('convertible', makes)).toEqual({ makes: [], models: [], types: ['CONVERTIBLE'], engines: [] });
    });

    it('maps fuel and combined keyword phrases to API filters', () => {
        expect(keywordToFilters('electric', makes)).toEqual({ makes: [], models: [], types: [], engines: ['ELECTRIC'] });
        expect(keywordToFilters('electric SUV', makes)).toEqual({ makes: [], models: [], types: ['SUV'], engines: ['ELECTRIC'] });
        expect(keywordToFilters('Toyota hybrid', makes)).toEqual({ makes: ['Toyota'], models: [], types: [], engines: ['HYBRID'] });
    });
});

describe('Turo request retry classification', () => {
    it('retries CDN, rate-limit, and timeout failures but not rejected requests', () => {
        expect([400, 401, 404, 422].every(isTerminalStatus)).toBe(true);
        expect([403, 429, 500, 502].some(isTerminalStatus)).toBe(false);
    });

    it('parses Retry-After seconds and dates', () => {
        expect(parseRetryAfter('3')).toBe(3000);
        const now = Date.parse('2026-12-16T10:00:00.000Z');
        expect(parseRetryAfter('Wed, 16 Dec 2026 10:00:05 GMT', now)).toBe(5000);
        expect(parseRetryAfter(null)).toBe(0);
        expect(parseRetryAfter('not-a-date', now)).toBe(0);
    });

    it('extracts Turo API error details from JSON and text bodies', () => {
        expect(extractApiErrorDetail('{"error":"invalid_request","errors":[{"data":"Bad enum value"}]}'))
            .toBe('Bad enum value');
        expect(extractApiErrorDetail('<html><title>Just a moment...</title></html>'))
            .toBe('<html><title>Just a moment...</title></html>');
    });

    it('accepts renamed response arrays and rejects non-array payloads', () => {
        expect(extractVehicles({ vehicles: [{ id: 1 }] })).toEqual({ key: 'vehicles', vehicles: [{ id: 1 }] });
        expect(extractVehicles({ results: [{ id: 2 }] })).toEqual({ key: 'results', vehicles: [{ id: 2 }] });
        expect(extractVehicles({ error: 'invalid_request' })).toBeNull();
    });
});

describe('Turo price-band paging', () => {
    it('builds the price filter shape the search API accepts', () => {
        expect(buildPriceFilter(80, 590, 'USD')).toEqual({
            range: {
                min: { amount: 80, currencyCode: 'USD' },
                max: { amount: 590, currencyCode: 'USD' },
            },
            type: 'TOTAL',
        });
    });
});

describe('Turo dataset mapping', () => {
    it('omits null and empty values while retaining zero and false values', () => {
        const item = mapVehicle({
            id: 123,
            make: 'Ford',
            model: 'Escape',
            year: 2023,
            type: 'SUV',
            seoCategory: 'SUV',
            avgDailyPrice: { amount: 45.09, currency: 'USD' },
            rating: null,
            completedTrips: 0,
            isAllStarHost: false,
            isNewListing: false,
            location: {
                city: 'Los Angeles',
                country: 'US',
                state: 'CA',
                isDelivery: false,
                distance: { unit: 'MILES', value: 1.5 },
                locationSlugs: { en_US: 'los-angeles-ca' },
            },
            images: [],
            badges: [],
            tags: [],
        }, { sourceUrl: providedSearchUrl });

        expect(item).toMatchObject({
            id: 123,
            title: '2023 Ford Escape',
            completed_trips: 0,
            is_all_star_host: false,
            is_new_listing: false,
            is_delivery: false,
        });
        expect(item).not.toHaveProperty('rating');
        expect(item).not.toHaveProperty('image_urls');
        expect(item).not.toHaveProperty('badges');
        expect(item).not.toHaveProperty('tags');
        expect(Object.values(item)).not.toContain(null);
    });

    it('maps the additional search API fields without extra requests', () => {
        const item = mapVehicle({
            id: 456,
            hostId: 789,
            numberOfSeats: 5,
            largeLuggageCapacity: 2,
            isFavoritedBySearcher: false,
            estimatedQuote: { total: { amount: 120, currency: 'USD' } },
            location: {
                city: 'Austin',
                state: 'TX',
                country: 'US',
                locationId: 42,
                homeLocation: { lat: 30.2672, lng: -97.7431 },
                locationSlugs: { en_US: 'austin-tx' },
                reservationDeliveryType: 'HOME',
            },
            images: [{ originalImageUrl: 'https://img/1.jpg', resizeableUrlTemplate: 'https://img/{width}x{height}.jpg' }],
            badges: [{ label: 'Great deal', type: 'GREAT_DEAL', variant: 'SUBTLE', variantRole: 'SUCCESS' }],
            tags: [{ label: 'Self-driving', type: 'FULL_SELF_DRIVING' }],
        });

        expect(item).toMatchObject({
            host_id: 789,
            number_of_seats: 5,
            large_luggage_capacity: 2,
            is_favorited_by_searcher: false,
            estimated_quote: { total: { amount: 120, currency: 'USD' } },
            location_latitude: 30.2672,
            location_longitude: -97.7431,
            location_id: 42,
            location_slug: 'austin-tx',
            reservation_delivery_type: 'HOME',
            image_urls: ['https://img/1.jpg'],
            image_url_templates: ['https://img/{width}x{height}.jpg'],
            badges: ['Great deal'],
            badge_details: [{ label: 'Great deal', type: 'GREAT_DEAL', variant: 'SUBTLE', variant_role: 'SUCCESS' }],
            tags: ['Self-driving'],
            tag_details: [{ label: 'Self-driving', type: 'FULL_SELF_DRIVING' }],
        });
    });
});
