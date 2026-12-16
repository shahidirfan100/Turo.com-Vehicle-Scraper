import { Actor, log } from 'apify';
import { Impit } from 'impit';
import { CookieJar } from 'tough-cookie';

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
} from './turo.js';

const DEFAULT_SEARCH_URL = 'https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&deliveryLocationType=googlePlace&endDate=&endTime=&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=&startTime=';
const API_BASE = process.env.TURO_API_BASE?.trim() || 'https://turo.com';
const MAX_ATTEMPTS = 10;
const REQUEST_TIMEOUT_MS = 45_000;
const REQUEST_BUDGET_MS = 240_000;
const SESSION_WARMUP_MS = 10_000;
const RETRY_DELAY_MS = 2_000;
const RETRY_JITTER_MS = 300;
const PARTITION_TIME_BUDGET_MS = 120_000;
const IMPIT_PROFILES = new Set(['chrome', 'chrome151', 'chrome142', 'firefox', 'firefox144', 'firefox158']);

// Navigation headers for the session warm-up. A search page loaded with JSON API headers is a
// fingerprint mismatch the CDN can challenge on its own.
const BROWSER_NAV_HEADERS = {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'accept-language': 'en-US,en;q=0.9',
    'sec-fetch-dest': 'document',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-site': 'none',
    'sec-fetch-user': '?1',
    'upgrade-insecure-requests': '1',
};

class TerminalRequestError extends Error {}

await Actor.init();

async function main() {
    let exitCode = 0;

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
        const requestedProfile = String(process.env.IMPIT_BROWSER || '').trim();
        const browserProfile = IMPIT_PROFILES.has(requestedProfile) ? requestedProfile : 'chrome';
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

        const usesUnblocker = Boolean(
            proxyConf
            && shouldUseApifyProxy
            && !hasCustomProxyUrls
            && requestsUnblocker
            && Actor.isAtHome()
        );

        let activeSession = null;

        async function createSession() {
            const proxyUrl = proxyConf ? await proxyConf.newUrl() : undefined;
            const client = new Impit({
                browser: browserProfile,
                cookieJar: new CookieJar(),
                ignoreTlsErrors: usesUnblocker,
                timeout: REQUEST_TIMEOUT_MS,
                ...(proxyUrl ? { proxyUrl } : {}),
            });
            return { client };
        }

        async function warmSession(session, pageUrl, deadline) {
            const timeout = Math.min(SESSION_WARMUP_MS, Math.max(deadline - Date.now(), 1));
            try {
                const response = await session.client.fetch(pageUrl, {
                    timeout,
                    headers: BROWSER_NAV_HEADERS,
                });
                log.debug(`Turo session warm-up returned HTTP ${response.status}.`);
            } catch (error) {
                log.debug(`Turo session warm-up failed (${error.message}); attempting the API request anyway.`);
            }
        }

        // The CDN sets its bot cookie on the search page, so a new session loads that page before
        // calling the API. Once a session is warm, later API calls in the run reuse it; a failed
        // request drops it so the next attempt gets a fresh proxy session and warm-up.
        async function fetchTuroJson(path, { method = 'GET', body, referer, deadline: callDeadline } = {}) {
            const requestUrl = new URL(path, API_BASE).href;
            const pageUrl = referer || DEFAULT_SEARCH_URL;
            const headers = {
                accept: '*/*',
                'accept-language': 'en-US,en;q=0.9',
                referer: pageUrl,
                'sec-fetch-dest': 'empty',
                'sec-fetch-mode': 'cors',
                'sec-fetch-site': 'same-origin',
                ...(body === undefined ? {} : { 'content-type': 'application/json', origin: API_BASE }),
            };
            const deadline = Math.min(Date.now() + REQUEST_BUDGET_MS, callDeadline ?? Infinity);

            let lastError;
            let attempts = 0;
            let session = activeSession;
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
                const timeout = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());
                if (timeout <= 0) break;

                attempts += 1;
                if (!session) {
                    session = await createSession();
                    await warmSession(session, pageUrl, deadline);
                }

                let retryAfterMs = 0;
                try {
                    const requestTimeout = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());
                    if (requestTimeout <= 0) {
                        session = null;
                        activeSession = null;
                        break;
                    }
                    const response = await session.client.fetch(requestUrl, {
                        method,
                        timeout: requestTimeout,
                        headers,
                        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    });
                    const contentType = response.headers.get('content-type') || '';

                    if (response.ok && /json/i.test(contentType)) {
                        const data = await response.json();
                        activeSession = session;
                        return data;
                    }

                    let responseText = '';
                    try {
                        responseText = await response.text();
                    } catch {
                        responseText = '';
                    }
                    if (isTerminalStatus(response.status)) {
                        activeSession = null;
                        const detail = extractApiErrorDetail(responseText);
                        throw new TerminalRequestError(`Turo rejected the request (HTTP ${response.status}${detail ? `: ${detail}` : ''}).`);
                    }

                    // The CDN answers a blocked challenge with a 5xx and no JSON, so keep the reason.
                    const marker = response.headers.get('cf-mitigated') || response.headers.get('server') || '';
                    const snippet = responseText.replace(/\s+/g, ' ').slice(0, 120);
                    lastError = new Error(`HTTP ${response.status}${/json/i.test(contentType) ? '' : ' without JSON'}${marker ? ` (${marker})` : ''}${snippet ? `: ${snippet}` : ''}`);
                    retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
                } catch (error) {
                    if (error instanceof TerminalRequestError) throw error;
                    lastError = error;
                }

                activeSession = null;
                session = null;
                const retryDelay = Math.max(RETRY_DELAY_MS, retryAfterMs) + Math.floor(Math.random() * RETRY_JITTER_MS);
                if (attempt < MAX_ATTEMPTS && Date.now() + retryDelay < deadline) {
                    log.warning(`Turo request to ${path} failed on attempt ${attempt}/${MAX_ATTEMPTS} (${lastError.message}); retrying with a new proxy session.`);
                    await new Promise((resolve) => {
                        setTimeout(resolve, retryDelay);
                    });
                }
            }

            activeSession = null;
            throw new Error(`Turo request to ${path} failed after ${attempts} attempt(s): ${lastError?.message ?? 'time budget exhausted'}`);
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
        let keywordFilters = { makes: [], models: [], types: [], engines: [] };

        if (keyword || locationInput) {
            const defaultCountry = 'US';
            resolvedLocation = locationInput
                ? await geocodeLocation(locationInput, defaultCountry)
                : { country: defaultCountry, type: 'country' };
            if (keyword) {
                const makesCountry = resolvedLocation.country || defaultCountry;
                const availableMakes = await fetchTuroJson(`/api/search/makes?country=${encodeURIComponent(makesCountry)}`);
                if (!Array.isArray(availableMakes)) {
                    log.warning(`Turo makes response was not an array; keyword "${keyword}" will be matched without the make list.`);
                }
                keywordFilters = keywordToFilters(keyword, Array.isArray(availableMakes) ? availableMakes : []);
            }
            search = {
                country: resolvedLocation.country,
                age: 30,
                engines: keywordFilters.engines,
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

        let searchBody = buildSearchBody(search, resolvedLocation);
        let searchData = await fetchTuroJson('/api/v2/search', {
            method: 'POST',
            body: searchBody,
            referer: sourceUrl,
        });

        const extracted = extractVehicles(searchData);
        if (!extracted) {
            const responseKeys = Object.keys(searchData || {}).slice(0, 20).join(', ');
            throw new Error(`Turo search response did not include a vehicles array. Response keys: ${responseKeys || 'none'}.`);
        }
        if (extracted.key !== 'vehicles') {
            log.warning(`Turo search response used "${extracted.key}" instead of "vehicles"; continuing.`);
        }

        let requestsUsed = 1;
        let firstBatch = extracted.vehicles;

        // A typed model can be more specific than Turo's exact model filter. Fall back once to the
        // same make so a near-match such as "Tesla Model 3 Long Range" still returns its make.
        if (firstBatch.length === 0 && keyword && keywordFilters.makes.length > 0 && keywordFilters.models.length > 0) {
            log.warning(`No Turo matches for "${keyword}" with the model filter; retrying with the make only.`);
            const broaderBody = {
                ...searchBody,
                filters: { ...searchBody.filters, models: [] },
            };
            const broaderData = await fetchTuroJson('/api/v2/search', {
                method: 'POST',
                body: broaderBody,
                referer: sourceUrl,
            });
            requestsUsed += 1;
            const broader = extractVehicles(broaderData);
            if (broader) {
                if (broader.key !== 'vehicles') {
                    log.warning(`Turo search response used "${broader.key}" instead of "vehicles"; continuing.`);
                }
                searchBody = broaderBody;
                searchData = broaderData;
                firstBatch = broader.vehicles;
            } else {
                log.warning('Turo model fallback response did not include a vehicles array; keeping the original result.');
            }
        }

        let saved = 0;
        const seenIds = new Set();

        async function saveVehicles(vehicleList) {
            const batch = [];
            for (const vehicle of vehicleList) {
                if (saved + batch.length >= resultsWanted) break;
                const identity = vehicle.id ?? `${vehicle.make || ''}:${vehicle.model || ''}:${vehicle.year || ''}`;
                if (seenIds.has(identity)) continue;
                seenIds.add(identity);
                batch.push(mapVehicle(vehicle, {
                    searchId: searchData.searchId,
                    sourceUrl,
                }));
            }

            if (batch.length) {
                await Actor.pushData(batch);
                saved += batch.length;
                log.info(`Saved ${batch.length} vehicles. Total: ${saved}/${resultsWanted}`);
            }
        }

        // One search response holds at most 200 vehicles and has no cursor, so requests beyond the
        // first page come from splitting the reported price range into disjoint bands. When bands
        // are used, the unfiltered first batch is kept only as a source of the price histogram.
        const totalHits = searchData.totalHits ?? 'unknown';
        const histogram = searchData.aggregations?.priceHistogram;
        const currencyCode = histogram?.minimum?.currencyCode || firstBatch[0]?.avgDailyPrice?.currency;
        const increment = Number.isFinite(histogram?.increment) && histogram.increment > 0 ? histogram.increment : 1;
        const hasPriceBounds = Boolean(currencyCode
            && Number.isFinite(histogram?.minimum?.amount)
            && Number.isFinite(histogram?.maximum?.amount));
        const canPartition = Number(searchData.totalHits) > firstBatch.length
            && resultsWanted > firstBatch.length
            && hasPriceBounds
            && maxPages > 1;

        if (!canPartition) {
            await saveVehicles(firstBatch);
        }

        const bandQueue = [];
        if (canPartition) {
            // The whole-range band would repeat the first batch, so start from its halves.
            const minAmount = histogram.minimum.amount;
            const maxAmount = histogram.maximum.amount;
            if (maxAmount - minAmount > increment) {
                const middle = Math.floor((minAmount + maxAmount) / 2);
                bandQueue.push([minAmount, middle], [middle + increment, maxAmount]);
            } else {
                bandQueue.push([minAmount, maxAmount]);
            }
        }
        const partitionDeadline = Date.now() + PARTITION_TIME_BUDGET_MS;

        while (bandQueue.length
            && requestsUsed < maxPages
            && saved < resultsWanted
            && Date.now() < partitionDeadline) {
            const [minAmount, maxAmount] = bandQueue.shift();
            requestsUsed += 1;

            let bandData;
            try {
                bandData = await fetchTuroJson('/api/v2/search', {
                    method: 'POST',
                    body: {
                        ...searchBody,
                        filters: {
                            ...searchBody.filters,
                            price: buildPriceFilter(minAmount, maxAmount, currencyCode),
                        },
                    },
                    referer: sourceUrl,
                    deadline: partitionDeadline,
                });
            } catch (error) {
                log.warning(`Price band ${minAmount}-${maxAmount} failed (${error.message}); keeping the results already saved.`);
                continue;
            }

            const bandExtracted = extractVehicles(bandData);
            if (!bandExtracted) {
                log.warning(`Price band ${minAmount}-${maxAmount} returned no vehicles array; keeping the results already saved.`);
                continue;
            }
            if (bandExtracted.key !== 'vehicles') {
                log.warning(`Price band response used "${bandExtracted.key}" instead of "vehicles"; continuing.`);
            }

            await saveVehicles(bandExtracted.vehicles);

            if (saved >= resultsWanted) break;
            if ((bandData.totalHits ?? 0) > bandExtracted.vehicles.length && maxAmount - minAmount > increment) {
                const middle = Math.floor((minAmount + maxAmount) / 2);
                bandQueue.push([minAmount, middle], [middle + increment, maxAmount]);
            }
        }

        // A saturated search must not lose its first batch when every band request failed.
        if (canPartition && saved === 0) {
            await saveVehicles(firstBatch);
        }

        if (saved === 0) {
            log.info('The Turo search returned no matching vehicles.');
            if (keyword) {
                log.warning('The keyword did not match Turo filters; try a make, model, vehicle type, or fuel type such as "Tesla Model 3", "SUV", or "electric".');
            }
        }

        if (saved < resultsWanted && Number(searchData.totalHits) > saved) {
            log.warning(`Turo reported ${totalHits} matches and the run saved ${saved} using ${requestsUsed} search request(s); more needs a higher max_pages or a lower results_wanted.`);
        }

        log.info(`Finished | saved=${saved} | requests=${requestsUsed} | total_hits=${totalHits} | pages=${requestsUsed}`);
    } catch (error) {
        log.error(`Turo scraper failed: ${error.message}`);
        exitCode = 1;
    } finally {
        await Actor.exit({ exitCode });
    }
}

await main();
