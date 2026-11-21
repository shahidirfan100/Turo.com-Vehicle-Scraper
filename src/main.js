import { Actor, log } from 'apify';
import { Impit } from 'impit';

import {
    buildPriceFilter,
    buildSearchBody,
    isTerminalStatus,
    keywordToFilters,
    mapVehicle,
    parseTuroSearchUrl,
    resolveTuroSearchInput,
} from './turo.js';

const DEFAULT_SEARCH_URL = 'https://turo.com/us/en/search?age=30&country=US&defaultZoomLevel=11&deliveryLocationType=googlePlace&endDate=&endTime=&flexibleType=NOT_FLEXIBLE&isMapSearch=false&itemsPerPage=200&latitude=34.0549076&location=Los%20Angeles&locationType=CITY&longitude=-118.242643&monthlyEndDate=01%2F12%2F2027&monthlyStartDate=10%2F12%2F2026&pickupType=ALL&placeId=ChIJE9on3F3HwoAR9AhGJW_fL-I&region=CA&searchDurationType=DAILY&sortType=RELEVANCE&startDate=&startTime=';
const API_BASE = 'https://turo.com';
const MAX_ATTEMPTS = 2;
const REQUEST_TIMEOUT_MS = 70_000;
const RETRY_DELAY_MS = 1_000;
const PARTITION_TIME_BUDGET_MS = 180_000;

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

        // Turo answers the JSON API only with a browser-sized request; a bare request waits on the
        // CDN challenge far longer. Each attempt takes a fresh proxy session so a stale one is not reused.
        async function fetchTuroJson(path, { method = 'GET', body, referer } = {}) {
            const requestUrl = new URL(path, API_BASE).href;
            const headers = {
                accept: '*/*',
                'accept-language': 'en-US,en;q=0.9',
                referer: referer || DEFAULT_SEARCH_URL,
                'sec-fetch-dest': 'empty',
                'sec-fetch-mode': 'cors',
                'sec-fetch-site': 'same-origin',
                ...(body === undefined ? {} : { 'content-type': 'application/json', origin: API_BASE }),
            };

            let lastError;
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
                const proxyUrl = proxyConf ? await proxyConf.newUrl() : undefined;
                const client = new Impit({
                    browser: 'chrome',
                    ignoreTlsErrors: usesUnblocker,
                    timeout: REQUEST_TIMEOUT_MS,
                    ...(proxyUrl ? { proxyUrl } : {}),
                });

                try {
                    const response = await client.fetch(requestUrl, {
                        method,
                        timeout: REQUEST_TIMEOUT_MS,
                        headers,
                        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    });
                    const contentType = response.headers.get('content-type') || '';

                    if (response.ok && /json/i.test(contentType)) {
                        return await response.json();
                    }
                    if (isTerminalStatus(response.status)) {
                        throw new TerminalRequestError(`Turo rejected the request (HTTP ${response.status}).`);
                    }
                    lastError = new Error(`HTTP ${response.status}${/json/i.test(contentType) ? '' : ' without JSON'}`);
                } catch (error) {
                    if (error instanceof TerminalRequestError) throw error;
                    lastError = error;
                }

                if (attempt < MAX_ATTEMPTS) {
                    log.warning(`Turo request to ${path} failed (${lastError.message}); retrying with a new proxy session.`);
                    await new Promise((resolve) => {
                        setTimeout(resolve, RETRY_DELAY_MS);
                    });
                }
            }

            throw new Error(`Turo request to ${path} failed after ${MAX_ATTEMPTS} attempts: ${lastError.message}`);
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

        let saved = 0;
        let requestsUsed = 1;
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
        const firstBatch = searchData.vehicles;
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
                });
            } catch (error) {
                log.warning(`Price band ${minAmount}-${maxAmount} failed (${error.message}); keeping the results already saved.`);
                continue;
            }

            if (!Array.isArray(bandData.vehicles)) {
                log.warning(`Price band ${minAmount}-${maxAmount} returned no vehicles array; keeping the results already saved.`);
                continue;
            }

            await saveVehicles(bandData.vehicles);

            if (saved >= resultsWanted) break;
            if ((bandData.totalHits ?? 0) > bandData.vehicles.length && maxAmount - minAmount > increment) {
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
