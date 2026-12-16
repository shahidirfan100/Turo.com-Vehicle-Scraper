const COUNTRY_SLUGS = {
    AU: 'australia',
    CA: 'canada',
    GB: 'united-kingdom',
    NZ: 'new-zealand',
    US: 'united-states',
};

const VEHICLE_PATHS = {
    CAR: 'car-rental',
    MINIVAN: 'minivan-rental',
    SUV: 'suv-rental',
    TRUCK: 'truck-rental',
    VAN: 'van-rental',
};

const VEHICLE_TYPE_PHRASES = [
    ['compact suv', 'COMPACT_SUV'],
    ['midsize suv', 'MIDSIZE_SUV'],
    ['large suv', 'LARGE_SUV'],
    ['cargo van', 'CARGO_VAN'],
    ['box truck', 'BOX_TRUCK'],
    ['pickup truck', 'TRUCK'],
    ['passenger van', 'VAN'],
    ['minivan', 'MINIVAN'],
    ['convertible', 'CONVERTIBLE'],
    ['hatchback', 'HATCHBACK_WAGON'],
    ['suv', 'SUV'],
    ['coupe', 'COUPE'],
    ['sedan', 'SEDAN'],
    ['truck', 'TRUCK'],
    ['van', 'VAN'],
    ['car', 'CAR'],
];

const FUEL_PHRASES = [
    ['plug-in hybrid', 'HYBRID'],
    ['plug in hybrid', 'HYBRID'],
    ['phev', 'HYBRID'],
    ['electric', 'ELECTRIC'],
    ['hybrid', 'HYBRID'],
    ['diesel', 'DIESEL'],
    ['petrol', 'GAS'],
    ['gas', 'GAS'],
    ['ev', 'ELECTRIC'],
];

const SORT_TYPES = new Set(['RELEVANCE', 'SCORE', 'PRICE', 'DISTANCE', 'RANDOMIZED']);

function listParameter(params, names) {
    return names
        .flatMap((name) => params.getAll(name))
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter(Boolean);
}

function dateToIso(value) {
    const input = String(value || '').trim();
    let year;
    let month;
    let day;

    const usDate = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const isoDate = input.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (usDate) {
        [, month, day, year] = usDate;
    } else if (isoDate) {
        [, year, month, day] = isoDate;
    } else {
        throw new Error(`Unsupported Turo date format: ${input}`);
    }

    const normalized = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const parsed = new Date(`${normalized}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
        throw new Error(`Invalid Turo date: ${input}`);
    }

    return normalized;
}

function normalizeTime(value) {
    const input = String(value || '10:00').trim();
    const match = input.match(/^(\d{1,2}):(\d{2})$/);
    if (!match) throw new Error(`Unsupported Turo time format: ${input}`);

    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) throw new Error(`Invalid Turo time: ${input}`);

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function parseDates(params, allowMonthly) {
    const startDate = params.get('startDate');
    const endDate = params.get('endDate');
    if (!startDate && !endDate) {
        if (!allowMonthly) return undefined;
        const monthlyStart = params.get('monthlyStartDate');
        const monthlyEnd = params.get('monthlyEndDate');
        if (!monthlyStart && !monthlyEnd) return undefined;
        if (!monthlyStart || !monthlyEnd) {
            throw new Error('A Turo monthly search URL must include both monthlyStartDate and monthlyEndDate.');
        }
        return {
            start: `${dateToIso(monthlyStart)}T${normalizeTime(params.get('startTime'))}`,
            end: `${dateToIso(monthlyEnd)}T${normalizeTime(params.get('endTime'))}`,
        };
    }
    if (!startDate || !endDate) {
        throw new Error('A Turo search URL must include both startDate and endDate when using trip dates.');
    }

    return {
        start: `${dateToIso(startDate)}T${normalizeTime(params.get('startTime'))}`,
        end: `${dateToIso(endDate)}T${normalizeTime(params.get('endTime'))}`,
    };
}

function parseCountry(value) {
    const country = String(value || 'US').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(country)) return country;
    if (country === 'USA' || country === 'UNITED STATES') return 'US';
    if (country === 'CANADA') return 'CA';
    if (country === 'UNITED KINGDOM' || country === 'UK') return 'GB';
    if (country === 'AUSTRALIA') return 'AU';
    if (country === 'NEW ZEALAND') return 'NZ';
    return 'US';
}

function parseCoordinate(value) {
    if (value === null || value === undefined) return NaN;
    const trimmed = String(value).trim();
    if (!trimmed) return NaN;
    return Number(trimmed);
}

function normalizeSearchDurationType(value) {
    const raw = String(value || 'DAILY').trim().toUpperCase();
    if (raw === 'MONTHLY' || raw === 'LONG' || raw === 'LONG_DURATION') return 'LONG_DURATION';
    return 'DAILY';
}

function normalizeFlexibleType(value) {
    const raw = String(value || 'NOT_FLEXIBLE').trim().toUpperCase();
    return raw === 'FLEXIBLE' || raw === 'FLEXIBLE_DEFAULT' ? 'FLEXIBLE_DEFAULT' : 'NOT_FLEXIBLE';
}

function normalizeSort(rawType, rawDirection) {
    const requested = String(rawType || 'RELEVANCE').trim().toUpperCase();
    let sortType = SORT_TYPES.has(requested) ? requested : 'RELEVANCE';
    let direction = String(rawDirection || '').trim().toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

    if (requested === 'PRICE_LOW') {
        sortType = 'PRICE';
        direction = 'ASC';
    } else if (requested === 'PRICE_HIGH') {
        sortType = 'PRICE';
        direction = 'DESC';
    }

    return { sortType, sortDirection: direction };
}

export function parseTuroSearchUrl(rawUrl) {
    let parsedUrl;
    try {
        parsedUrl = new URL(rawUrl);
    } catch {
        throw new Error('Enter a valid Turo search URL.');
    }

    if (!['turo.com', 'www.turo.com'].includes(parsedUrl.hostname.toLowerCase())) {
        throw new Error('The URL must be a Turo search URL on turo.com.');
    }
    if (!/\/search\/?$/i.test(parsedUrl.pathname)) {
        throw new Error('This actor accepts Turo search URLs, not vehicle detail URLs.');
    }

    const params = parsedUrl.searchParams;
    const country = parseCountry(params.get('country'));
    const latitudeValue = params.get('latitude') ?? params.get('lat');
    const longitudeValue = params.get('longitude') ?? params.get('lng');
    const latitude = parseCoordinate(latitudeValue);
    const longitude = parseCoordinate(longitudeValue);
    const hasLatitude = Number.isFinite(latitude);
    const hasLongitude = Number.isFinite(longitude);

    if (hasLatitude !== hasLongitude && !params.get('location')) {
        throw new Error('The Turo search URL must include both latitude and longitude, or a location name.');
    }

    const ageValue = Number(params.get('age'));
    const age = Number.isInteger(ageValue) && ageValue > 0 ? ageValue : 30;
    const searchDurationType = normalizeSearchDurationType(params.get('searchDurationType'));
    const { sortType, sortDirection } = normalizeSort(params.get('sortType'), params.get('sortDirection'));

    return {
        url: parsedUrl.href,
        country,
        locationName: params.get('location')?.trim() || '',
        location: hasLatitude && hasLongitude
            ? { country, type: 'area', point: { lat: latitude, lng: longitude } }
            : undefined,
        placeId: params.get('placeId') || undefined,
        region: params.get('region') || undefined,
        age,
        dates: parseDates(params, searchDurationType === 'LONG_DURATION'),
        engines: listParameter(params, ['engines', 'engine']),
        features: listParameter(params, ['features', 'feature']),
        makes: listParameter(params, ['makes', 'make']),
        models: listParameter(params, ['models', 'model']),
        tmvTiers: listParameter(params, ['tmvTiers', 'tmvTier']),
        types: listParameter(params, ['types', 'type']),
        flexibleType: normalizeFlexibleType(params.get('flexibleType')),
        searchDurationType,
        sortDirection,
        sortType,
    };
}

export function resolveTuroSearchInput(input, defaultUrl) {
    const url = String(input.url || '').trim();
    const keyword = String(input.keyword || '').trim();
    const location = String(input.location || '').trim();

    if (keyword || location) {
        let mode = 'location';
        if (keyword && location) mode = 'keyword + location';
        else if (keyword) mode = 'keyword';

        return { mode, keyword, location, url: undefined };
    }

    return {
        mode: 'URL',
        keyword: '',
        location: '',
        url: url || defaultUrl,
    };
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractPhrases(text, phrases) {
    const values = new Set();
    let remaining = text;
    for (const [phrase, value] of phrases) {
        const pattern = new RegExp(`(^|\\s)${escapeRegex(phrase)}(?=\\s|$)`, 'gi');
        remaining = remaining.replace(pattern, (match, lead) => {
            values.add(value);
            return lead;
        });
    }
    return { remaining: remaining.replace(/\s+/g, ' ').trim(), values: [...values] };
}

export function keywordToFilters(keyword, availableMakes = []) {
    const value = String(keyword || '').trim();
    const empty = { makes: [], models: [], types: [], engines: [] };
    if (!value) return empty;

    const fuel = extractPhrases(value, FUEL_PHRASES);
    const vehicleType = extractPhrases(fuel.remaining, VEHICLE_TYPE_PHRASES);
    const { remaining } = vehicleType;

    if (!remaining) {
        return { makes: [], models: [], types: vehicleType.values, engines: fuel.values };
    }

    const candidate = remaining.toLocaleLowerCase('en-US').replace(/[-_/]/g, ' ');
    const matchingMakes = availableMakes
        .filter((make) => typeof make === 'string' && make.trim())
        .sort((left, right) => right.length - left.length);
    const matchedMake = matchingMakes.find((make) => {
        const makeText = make.trim().toLocaleLowerCase('en-US').replace(/[-_/]/g, ' ');
        return candidate === makeText || candidate.startsWith(`${makeText} `);
    });

    if (matchedMake) {
        const makeLength = matchedMake.trim().toLocaleLowerCase('en-US').replace(/[-_/]/g, ' ').length;
        const model = remaining.slice(makeLength).trim();
        return {
            makes: [matchedMake.trim()],
            models: model ? [model] : [],
            types: vehicleType.values,
            engines: fuel.values,
        };
    }

    return {
        makes: [],
        models: [remaining],
        types: vehicleType.values,
        engines: fuel.values,
    };
}

export function buildSearchBody(search, location) {
    const resolvedLocation = location || search.location || {
        country: search.country || 'US',
        type: 'country',
    };

    const filters = {
        age: search.age || 30,
        engines: search.engines || [],
        features: search.features || [],
        location: resolvedLocation,
        makes: search.makes || [],
        models: search.models || [],
        tmvTiers: search.tmvTiers || [],
        types: search.types || [],
    };
    if (search.dates) filters.dates = search.dates;

    return {
        filters,
        flexibleType: search.flexibleType || 'NOT_FLEXIBLE',
        searchDurationType: search.searchDurationType || 'DAILY',
        sorts: {
            direction: search.sortDirection || 'ASC',
            type: search.sortType || 'RELEVANCE',
        },
    };
}

function slugify(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, 'and')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
}

function vehicleUrl(vehicle) {
    const location = vehicle.location || {};
    const category = VEHICLE_PATHS[String(vehicle.seoCategory || vehicle.type || '').toUpperCase()];
    const country = COUNTRY_SLUGS[String(location.country || '').toUpperCase()];
    const place = location.locationSlugs?.en_US || location.locationSlugs?.en_CA || location.locationSlugs?.en_GB
        || [location.city, location.state].filter(Boolean).map(slugify).filter(Boolean).join('-');
    const make = slugify(vehicle.make);
    const model = slugify(vehicle.model);

    if (!category || !country || !place || !make || !model || vehicle.id === undefined || vehicle.id === null) {
        return undefined;
    }

    const locale = String(location.country).toUpperCase() === 'US' ? 'us' : String(location.country).toLowerCase();
    return `https://turo.com/${locale}/en/${category}/${country}/${place}/${make}/${model}/${vehicle.id}`;
}

function setIfPresent(acc, key, value) {
    if (value === null || value === undefined || value === '') return;
    if (Array.isArray(value) && value.length === 0) return;
    acc[key] = value;
}

// 400/401/404/422 describe the request itself, so retrying with a new session cannot help.
export function isTerminalStatus(status) {
    return status === 400 || status === 401 || status === 404 || status === 422;
}

export function extractVehicles(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const candidates = [
        ['vehicles', payload.vehicles],
        ['results', payload.results],
        ['data', Array.isArray(payload.data) ? payload.data : payload.data?.vehicles],
        ['items', payload.items],
    ];
    for (const [key, value] of candidates) {
        if (Array.isArray(value) && value.every((item) => item && typeof item === 'object')) {
            return { key, vehicles: value };
        }
    }
    return null;
}

export function extractApiErrorDetail(bodyText) {
    const text = String(bodyText || '').trim();
    if (!text) return '';
    try {
        const parsed = JSON.parse(text);
        const detail = parsed?.errors?.[0]?.data || parsed?.error || parsed?.message;
        if (typeof detail === 'string' && detail.trim()) return detail.trim().slice(0, 300);
    } catch {
        // Non-JSON bodies fall through to the plain-text snippet.
    }
    return text.replace(/\s+/g, ' ').slice(0, 160);
}

export function parseRetryAfter(value, now = Date.now()) {
    if (value === null || value === undefined) return 0;
    const text = String(value).trim();
    if (!text) return 0;
    const seconds = Number(text);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
    const date = Date.parse(text);
    if (Number.isFinite(date) && date > now) return date - now;
    return 0;
}

// Turo returns at most 200 vehicles per search and exposes no cursor. A price range in the query
// narrows the result set, so successive bands page through disjoint slices of the same search.
export function buildPriceFilter(minAmount, maxAmount, currencyCode) {
    return {
        range: {
            min: { amount: minAmount, currencyCode },
            max: { amount: maxAmount, currencyCode },
        },
        type: 'TOTAL',
    };
}

export function mapVehicle(vehicle, { searchId, sourceUrl } = {}) {
    const item = {};
    const titleParts = [vehicle.year, vehicle.make, vehicle.model].filter((part) => part !== null && part !== undefined && part !== '');

    setIfPresent(item, 'id', vehicle.id);
    setIfPresent(item, 'title', titleParts.join(' '));
    setIfPresent(item, 'make', vehicle.make);
    setIfPresent(item, 'model', vehicle.model);
    setIfPresent(item, 'year', vehicle.year);
    setIfPresent(item, 'vehicle_type', vehicle.type);
    setIfPresent(item, 'category', vehicle.seoCategory);
    setIfPresent(item, 'vehicle_url', vehicleUrl(vehicle));
    setIfPresent(item, 'avg_daily_price', vehicle.avgDailyPrice?.amount);
    setIfPresent(item, 'price_currency', vehicle.avgDailyPrice?.currency);
    setIfPresent(item, 'estimated_quote', vehicle.estimatedQuote);
    setIfPresent(item, 'rating', vehicle.rating);
    setIfPresent(item, 'completed_trips', vehicle.completedTrips);
    setIfPresent(item, 'host_id', vehicle.hostId);
    setIfPresent(item, 'number_of_seats', vehicle.numberOfSeats);
    setIfPresent(item, 'large_luggage_capacity', vehicle.largeLuggageCapacity);
    setIfPresent(item, 'is_all_star_host', vehicle.isAllStarHost);
    setIfPresent(item, 'is_new_listing', vehicle.isNewListing);
    setIfPresent(item, 'is_favorited_by_searcher', vehicle.isFavoritedBySearcher);
    setIfPresent(item, 'availability_start', vehicle.availability?.start);
    setIfPresent(item, 'availability_end', vehicle.availability?.end);
    setIfPresent(item, 'location_city', vehicle.location?.city);
    setIfPresent(item, 'location_state', vehicle.location?.state);
    setIfPresent(item, 'location_country', vehicle.location?.country);
    setIfPresent(item, 'location_latitude', vehicle.location?.homeLocation?.lat);
    setIfPresent(item, 'location_longitude', vehicle.location?.homeLocation?.lng);
    setIfPresent(item, 'location_id', vehicle.location?.locationId);
    setIfPresent(item, 'location_slug', vehicle.location?.locationSlugs?.en_US);
    setIfPresent(item, 'location_distance_miles', vehicle.location?.distance?.unit === 'MILES'
        ? vehicle.location.distance.value
        : undefined);
    setIfPresent(item, 'is_delivery', vehicle.location?.isDelivery);
    setIfPresent(item, 'reservation_delivery_type', vehicle.location?.reservationDeliveryType);

    const imageUrls = (vehicle.images || [])
        .map((image) => image.originalImageUrl)
        .filter((url) => typeof url === 'string' && url.trim());
    setIfPresent(item, 'image_urls', imageUrls);

    const imageUrlTemplates = (vehicle.images || [])
        .map((image) => image.resizeableUrlTemplate)
        .filter((url) => typeof url === 'string' && url.trim());
    setIfPresent(item, 'image_url_templates', imageUrlTemplates);

    const badges = (vehicle.badges || [])
        .map((badge) => badge.label)
        .filter((label) => typeof label === 'string' && label.trim());
    setIfPresent(item, 'badges', badges);

    const badgeDetails = (vehicle.badges || [])
        .filter((badge) => badge && typeof badge === 'object')
        .map((badge) => {
            const detail = {};
            setIfPresent(detail, 'label', badge.label);
            setIfPresent(detail, 'type', badge.type);
            setIfPresent(detail, 'variant', badge.variant);
            setIfPresent(detail, 'variant_role', badge.variantRole);
            return detail;
        })
        .filter((badge) => Object.keys(badge).length > 0);
    setIfPresent(item, 'badge_details', badgeDetails);

    const tags = (vehicle.tags || [])
        .map((tag) => tag.label)
        .filter((label) => typeof label === 'string' && label.trim());
    setIfPresent(item, 'tags', tags);

    const tagDetails = (vehicle.tags || [])
        .filter((tag) => tag && typeof tag === 'object')
        .map((tag) => {
            const detail = {};
            setIfPresent(detail, 'label', tag.label);
            setIfPresent(detail, 'type', tag.type);
            return detail;
        })
        .filter((tag) => Object.keys(tag).length > 0);
    setIfPresent(item, 'tag_details', tagDetails);

    setIfPresent(item, 'search_id', searchId);
    setIfPresent(item, 'source_url', sourceUrl);
    return item;
}
