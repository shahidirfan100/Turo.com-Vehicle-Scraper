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

const VEHICLE_TYPES = new Set(['CAR', 'SUV', 'TRUCK', 'VAN', 'MINIVAN']);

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

function parseDates(params) {
    const startDate = params.get('startDate');
    const endDate = params.get('endDate');
    if (!startDate && !endDate) return undefined;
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
    if (country === 'UNITED KINGDOM') return 'GB';
    return 'US';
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
    const latitude = latitudeValue === null ? NaN : Number(latitudeValue);
    const longitude = longitudeValue === null ? NaN : Number(longitudeValue);
    const hasLatitude = Number.isFinite(latitude);
    const hasLongitude = Number.isFinite(longitude);

    if (hasLatitude !== hasLongitude && !params.get('location')) {
        throw new Error('The Turo search URL must include both latitude and longitude, or a location name.');
    }

    const ageValue = Number(params.get('age'));
    const age = Number.isInteger(ageValue) && ageValue > 0 ? ageValue : 30;
    const direction = String(params.get('sortDirection') || 'ASC').toUpperCase();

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
        dates: parseDates(params),
        engines: listParameter(params, ['engines', 'engine']),
        features: listParameter(params, ['features', 'feature']),
        makes: listParameter(params, ['makes', 'make']),
        models: listParameter(params, ['models', 'model']),
        tmvTiers: listParameter(params, ['tmvTiers', 'tmvTier']),
        types: listParameter(params, ['types', 'type']),
        flexibleType: params.get('flexibleType') || 'NOT_FLEXIBLE',
        searchDurationType: params.get('searchDurationType') || 'DAILY',
        sortDirection: direction === 'DESC' ? 'DESC' : 'ASC',
        sortType: params.get('sortType') || 'RELEVANCE',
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

export function keywordToFilters(keyword, availableMakes = []) {
    const value = String(keyword || '').trim();
    if (!value) return { makes: [], models: [], types: [] };

    const normalized = value.toLocaleLowerCase('en-US');
    const vehicleType = normalized.toUpperCase();
    if (VEHICLE_TYPES.has(vehicleType)) {
        return { makes: [], models: [], types: [vehicleType] };
    }

    const matchingMakes = availableMakes
        .filter((make) => typeof make === 'string' && make.trim())
        .sort((left, right) => right.length - left.length);
    const matchedMake = matchingMakes.find((make) => {
        const makeName = make.trim();
        return normalized === makeName.toLocaleLowerCase('en-US')
            || normalized.startsWith(`${makeName.toLocaleLowerCase('en-US')} `);
    });

    if (matchedMake) {
        const model = value.slice(matchedMake.trim().length).trim();
        return { makes: [matchedMake.trim()], models: model ? [model] : [], types: [] };
    }

    return { makes: [], models: [value], types: [] };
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

// 400/401/404 describe the request itself, so retrying with a new session cannot help.
export function isTerminalStatus(status) {
    return status === 400 || status === 401 || status === 404;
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
    setIfPresent(item, 'rating', vehicle.rating);
    setIfPresent(item, 'completed_trips', vehicle.completedTrips);
    setIfPresent(item, 'is_all_star_host', vehicle.isAllStarHost);
    setIfPresent(item, 'is_new_listing', vehicle.isNewListing);
    setIfPresent(item, 'availability_start', vehicle.availability?.start);
    setIfPresent(item, 'availability_end', vehicle.availability?.end);
    setIfPresent(item, 'location_city', vehicle.location?.city);
    setIfPresent(item, 'location_state', vehicle.location?.state);
    setIfPresent(item, 'location_country', vehicle.location?.country);
    setIfPresent(item, 'location_distance_miles', vehicle.location?.distance?.unit === 'MILES'
        ? vehicle.location.distance.value
        : undefined);
    setIfPresent(item, 'is_delivery', vehicle.location?.isDelivery);

    const imageUrls = (vehicle.images || [])
        .map((image) => image.originalImageUrl)
        .filter((url) => typeof url === 'string' && url.trim());
    setIfPresent(item, 'image_urls', imageUrls);

    const badges = (vehicle.badges || [])
        .map((badge) => badge.label)
        .filter((label) => typeof label === 'string' && label.trim());
    setIfPresent(item, 'badges', badges);

    const tags = (vehicle.tags || [])
        .map((tag) => tag.label)
        .filter((label) => typeof label === 'string' && label.trim());
    setIfPresent(item, 'tags', tags);

    setIfPresent(item, 'search_id', searchId);
    setIfPresent(item, 'source_url', sourceUrl);
    return item;
}
