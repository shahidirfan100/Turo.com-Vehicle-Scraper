import { Actor, log } from 'apify';
import { Impit } from 'impit';

import {
    buildSearchBody,
    keywordToFilters,
    mapVehicle,
    parseTuroSearchUrl,
    resolveTuroSearchInput,
} from './turo.js';

const DEFAULT_SEARCH_URL = 'https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&deliveryLocationType=googlePlace&endDate=&endTime=&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=&startTime=';
const API_BASE = 'https://turo.com';
const MAX_HTTP_ATTEMPTS = 2;
const HTTP_RETRY_DELAY_MS = 750;
const API_TIMEOUT_MS = 30_000;
const BROWSER_CLOSE_TIMEOUT_MS = 5_000;

function browserProxyOptions(proxyUrl) {
    if (!proxyUrl) return undefined;

    const parsedUrl = new URL(proxyUrl);
    const server = `${parsedUrl.protocol}//${parsedUrl.hostname}${parsedUrl.port ? `:${parsedUrl.port}` : ''}`;
    return {
        server,
        ...(parsedUrl.username ? { username: decodeURIComponent(parsedUrl.username) } : {}),
        ...(parsedUrl.password ? { password: decodeURIComponent(parsedUrl.password) } : {}),
    };
}

async function closeBrowserWithinTimeout(browser) {
    if (!browser) return;

    let timeoutId;
    const closeTimeout = new Promise((resolve) => {
        timeoutId = setTimeout(resolve, BROWSER_CLOSE_TIMEOUT_MS);
    });
    await Promise.race([browser.close().catch(() => {}), closeTimeout]);
    clearTimeout(timeoutId);
}

await Actor.init();

async function main() {
    let exitCode = 0;
    let browser;
    let browserPage;

    try {
        const input = (await Actor.getInput()) || {};
        const {
            mode,
            keyword,
            location: locationInput,
            url: selectedUrl,
        } = resolveTuroSearchInput(input, DEFAULT_SEARCH_URL);
        const resultsWanted = Number.isInteger(input.results_wanted) && input.results_wanted > 0
            ? input.results_wanted
            : 20;
        const maxPages = Number.isInteger(input.max_pages) && input.max_pages > 0
            ? input.max_pages
            : 1;
        const { proxyConfiguration } = input;
        const proxyGroups = proxyConfiguration?.apifyProxyGroups ?? proxyConfiguration?.groups ?? [];
        const requestsUnblocker = Array.isArray(proxyGroups) && proxyGroups.includes('UNBLOCKER');

        log.info(`Starting Turo search | mode=${mode} | limit=${resultsWanted} | max_pages=${maxPages}`);

        const hasCustomProxyUrls = Array.isArray(proxyConfiguration?.proxyUrls)
            && proxyConfiguration.proxyUrls.length > 0;
        const shouldUseApifyProxy = Boolean(proxyConfiguration?.useApifyProxy);
        let proxyConf;

        if (hasCustomProxyUrls) {
            proxyConf = await Actor.createProxyConfiguration(proxyConfiguration);
        } else if (shouldUseApifyProxy && Actor.isAtHome()) {
            proxyConf = await Actor.createProxyConfiguration(proxyConfiguration);
        } else if (shouldUseApifyProxy) {
            log.info('Local run detected; Apify Proxy is not available without external proxy credentials.');
        }

        const proxyUrl = proxyConf ? await proxyConf.newUrl() : undefined;
        const usesUnblocker = Boolean(
            proxyUrl
            && shouldUseApifyProxy
            && !hasCustomProxyUrls
            && requestsUnblocker
            && Actor.isAtHome()
        );
        const httpClient = new Impit({
            browser: 'chrome',
            ignoreTlsErrors: usesUnblocker,
            ...(proxyUrl ? { proxyUrl } : {}),
        });

        async function ensureBrowserPage(referer) {
            if (browserPage) return browserPage;

            const { chromium } = await import('patchright');
            browser = await chromium.launch({
                headless: true,
                ...(proxyUrl ? { proxy: browserProxyOptions(proxyUrl) } : {}),
            });
            const browserContext = await browser.newContext({
                ignoreHTTPSErrors: usesUnblocker,
            });
            browserPage = await browserContext.newPage();
            browserPage.setDefaultTimeout(30_000);
            await browserPage.route('**/*', async (route) => {
                const request = route.request();
                const resourceType = request.resourceType();
                const requestUrl = request.url();
                const isHeavyResource = ['image', 'font', 'media'].includes(resourceType);
                const isAnalytics = /google-analytics|googletagmanager|segment\.io|clarity\.ms|nr-data\.net/i.test(requestUrl);
                if (isHeavyResource || isAnalytics) {
                    await route.abort();
                    return;
                }
                await route.continue();
            });

            const pageResponse = await browserPage.goto(referer || DEFAULT_SEARCH_URL, {
                waitUntil: 'commit',
                timeout: 60_000,
            });
            if (pageResponse && pageResponse.status() >= 400) {
                throw new Error(`Turo browser bootstrap failed (HTTP ${pageResponse.status()}).`);
            }

            log.info('Using browser-backed JSON requests after direct HTTP access was declined.');
            return browserPage;
        }

        async function fetchBrowserJson(path, { method = 'GET', body, referer } = {}) {
            const page = await ensureBrowserPage(referer);
            const result = await page.evaluate(async ({ requestUrl, requestMethod, requestBody, timeoutMs }) => {
                const response = await fetch(requestUrl, {
                    method: requestMethod,
                    signal: AbortSignal.timeout(timeoutMs),
                    ...(requestBody === undefined ? {} : {
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify(requestBody),
                    }),
                });
                const contentType = response.headers.get('content-type') || '';
                let data;
                if (/json/i.test(contentType)) {
                    try {
                        data = await response.json();
                    } catch {
                        data = undefined;
                    }
                }
                return { status: response.status, contentType, data };
            }, {
                requestUrl: new URL(path, API_BASE).href,
                requestMethod: method,
                requestBody: body,
                timeoutMs: API_TIMEOUT_MS,
            });

            if (result.status < 200 || result.status >= 300) {
                throw new Error(`Turo API request failed in browser (HTTP ${result.status}).`);
            }
            if (!result.data || typeof result.data !== 'object') {
                throw new Error(`Turo API returned a non-JSON response (${result.contentType || 'unknown content type'}).`);
            }
            return result.data;
        }

        let useBrowserRequests = false;
        async function fetchTuroJson(path, { method = 'GET', body, referer } = {}) {
            if (useBrowserRequests) return fetchBrowserJson(path, { method, body, referer });

            const requestUrl = new URL(path, API_BASE).href;
            for (let attempt = 1; attempt <= MAX_HTTP_ATTEMPTS; attempt += 1) {
                let response;
                try {
                    response = await httpClient.fetch(requestUrl, {
                        method,
                        signal: AbortSignal.timeout(API_TIMEOUT_MS),
                        headers: {
                            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
                            referer: referer || 'https://turo.com/us/en/search',
                        },
                        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    });
                } catch (error) {
                    if (attempt < MAX_HTTP_ATTEMPTS) {
                        await new Promise((resolve) => {
                            setTimeout(resolve, HTTP_RETRY_DELAY_MS * attempt);
                        });
                        continue;
                    }
                    log.warning(`Direct HTTP request failed (${error.message}); switching to browser-backed JSON requests.`);
                    useBrowserRequests = true;
                    break;
                }

                const contentType = response.headers.get('content-type') || '';
                if (response.status === 403 || !/json/i.test(contentType)) {
                    log.warning(`Direct HTTP access returned HTTP ${response.status} without usable JSON; switching to browser-backed JSON requests.`);
                    useBrowserRequests = true;
                    break;
                }

                if (response.status === 429 || response.status >= 500) {
                    if (attempt < MAX_HTTP_ATTEMPTS) {
                        await new Promise((resolve) => {
                            setTimeout(resolve, HTTP_RETRY_DELAY_MS * attempt);
                        });
                        continue;
                    }
                    log.warning(`Direct HTTP returned HTTP ${response.status}; switching to browser-backed JSON requests.`);
                    useBrowserRequests = true;
                    break;
                }

                if (!response.ok) {
                    throw new Error(`Turo API request failed (HTTP ${response.status}).`);
                }

                let data;
                try {
                    data = await response.json();
                } catch {
                    log.warning('Direct HTTP response was not valid JSON; switching to browser-backed JSON requests.');
                    useBrowserRequests = true;
                    break;
                }
                return data;
            }

            return fetchBrowserJson(path, { method, body, referer });
        }

        async function geocodeLocation(locationName, country) {
            const result = await fetchTuroJson(`/api/v1/location/geocode?location=${encodeURIComponent(locationName)}`);
            let place = result;
            if (Array.isArray(result)) place = result[0];
            else if (Array.isArray(result.results)) place = result.results[0];
            const point = place?.geometry?.location;
            if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) {
                throw new Error(`Turo could not resolve the location "${locationName}".`);
            }

            const countryComponent = place.addressComponents?.find((component) => component.types?.includes('COUNTRY'));
            return {
                country: countryComponent?.shortName || country,
                type: 'area',
                point: { lat: point.lat, lng: point.lng },
            };
        }

        let search;
        let resolvedLocation;
        let sourceUrl;

        if (keyword || locationInput) {
            const country = 'US';
            const keywordFilters = keyword
                ? keywordToFilters(keyword, await fetchTuroJson(`/api/search/makes?country=${country}`))
                : { makes: [], models: [], types: [] };
            resolvedLocation = locationInput
                ? await geocodeLocation(locationInput, country)
                : { country, type: 'country' };
            search = {
                country: resolvedLocation.country,
                age: 30,
                engines: [],
                features: [],
                makes: keywordFilters.makes,
                models: keywordFilters.models,
                tmvTiers: [],
                types: keywordFilters.types,
                flexibleType: 'NOT_FLEXIBLE',
                searchDurationType: 'DAILY',
                sortDirection: 'ASC',
                sortType: 'RELEVANCE',
            };
            sourceUrl = undefined;
        } else {
            search = parseTuroSearchUrl(selectedUrl);
            resolvedLocation = search.location;
            if (!resolvedLocation && search.locationName) {
                resolvedLocation = await geocodeLocation(search.locationName, search.country);
            }
            if (!resolvedLocation) {
                resolvedLocation = { country: search.country, type: 'country' };
            }
            sourceUrl = search.url;
        }

        const searchBody = buildSearchBody(search, resolvedLocation);
        const searchData = await fetchTuroJson('/api/v2/search', {
            method: 'POST',
            body: searchBody,
            referer: sourceUrl,
        });

        if (!Array.isArray(searchData.vehicles)) {
            const responseKeys = Object.keys(searchData).slice(0, 20).join(', ');
            throw new Error(`Turo search response did not include a vehicles array. Response keys: ${responseKeys || 'none'}.`);
        }

        const { vehicles } = searchData;
        const uniqueVehicles = [];
        const seenIds = new Set();
        for (const vehicle of vehicles) {
            const identity = vehicle.id ?? `${vehicle.make || ''}:${vehicle.model || ''}:${vehicle.year || ''}`;
            if (seenIds.has(identity)) continue;
            seenIds.add(identity);
            uniqueVehicles.push(vehicle);
        }

        const items = uniqueVehicles
            .slice(0, resultsWanted)
            .map((vehicle) => mapVehicle(vehicle, {
                searchId: searchData.searchId,
                sourceUrl,
            }));

        if (items.length) {
            await Actor.pushData(items);
            log.info(`Saved ${items.length} vehicles from the search response.`);
        } else {
            log.info('The Turo search returned no matching vehicles.');
        }

        if (searchData.totalHits > vehicles.length) {
            log.warning(`Turo reported ${searchData.totalHits} matches but returned ${vehicles.length} vehicles and no continuation token; additional pages are unavailable from this endpoint. max_pages=${maxPages}.`);
        }

        log.info(`Finished | saved=${items.length} | available_in_response=${vehicles.length} | total_hits=${searchData.totalHits ?? 'unknown'} | pages=1`);
    } catch (error) {
        log.error(`Turo scraper failed: ${error.message}`);
        exitCode = 1;
    } finally {
        await closeBrowserWithinTimeout(browser);
        await Actor.exit({ exitCode });
    }
}

await main();
