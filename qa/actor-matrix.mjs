import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const { properties } = JSON.parse(readFileSync(new URL('../.actor/input_schema.json', import.meta.url), 'utf8'));
const defaults = Object.fromEntries(Object.entries(properties)
    .filter(([, field]) => field.default !== undefined)
    .map(([key, field]) => [key, field.default]));
const ids = (count, start = 1) => Array.from({ length: count }, (_, offset) => start + offset);
const log = { info() {}, warning() {}, debug() {}, error(message) { throw new Error(message); } };
let run = 0;

async function withMockModules(modules, fixture) {
    globalThis.actorMatrixFixture = fixture;
    const fixtureId = run++;
    const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
            const source = modules[specifier];
            if (!source) return nextResolve(specifier, context);
            return { url: 'data:text/javascript,' + encodeURIComponent(source + '\n// run ' + fixtureId), shortCircuit: true };
        },
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('Network access not permitted in the fixture'); };
    try {
        await import('../src/main.js?fixture=' + fixtureId);
    } finally {
        globalThis.fetch = originalFetch;
        hooks.deregister();
        delete globalThis.actorMatrixFixture;
    }
}
const apify = 'export const { Actor, log } = globalThis.actorMatrixFixture;';
const impit = 'export const { Impit } = globalThis.actorMatrixFixture;';

const vehicle = (id) => ({ id, make: 'Tesla', model: 'Model 3', year: 2026, avgDailyPrice: { amount: 50, currency: 'USD' } });
const first = {
    vehicles: ids(200).map(vehicle),
    totalHits: 320,
    aggregations: { priceHistogram: { minimum: { amount: 10, currencyCode: 'USD' }, maximum: { amount: 100, currencyCode: 'USD' }, increment: 1 } },
};
const response = (json) => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => json });

async function exercise(input = {}) {
    const items = [];
    const searches = [];
    let exitCode;
    let geocodes = 0;
    let makes = 0;
    const network = class {
        async fetch(value, options) {
            const url = new URL(value);
            assert.equal(url.hostname, 'turo.com');
            if (!options.method) return response({});
            if (url.pathname === '/api/search/makes') { makes++; return response(['Tesla', 'Toyota']); }
            if (url.pathname === '/api/v1/location/geocode') {
                geocodes++;
                assert.equal(url.searchParams.get('location'), 'Austin');
                return response({ geometry: { location: { lat: 30.27, lng: -97.74 } } });
            }
            assert.equal(url.pathname, '/api/v2/search');
            const body = JSON.parse(options.body);
            searches.push(body);
            const price = body.filters.price;
            if (!price) return response(first);
            const band = price.range.min.amount === 10 ? ids(160) : ids(161, 160);
            return response({ vehicles: band.map(vehicle), totalHits: band.length });
        }
    };
    const Actor = {
        init: async () => {},
        getInput: async () => ({ ...defaults, ...input }),
        isAtHome: () => false,
        pushData: async (rows) => { items.push(...rows); },
        exit: async (result) => { exitCode = result.exitCode; },
    };
    await withMockModules({
        apify, impit,
        'tough-cookie': 'export class CookieJar {}',
    }, { Actor, log, Impit: network });
    assert.equal(exitCode, 0);
    return { rows: items.map(({ id }) => id), searches, geocodes, makes };
}

test('default Turo URL saves IDs 1–20 in one search', async () => {
    const actual = await exercise();
    assert.deepEqual(actual.rows, ids(20));
    assert.equal(actual.searches.length, 1);
    assert.deepEqual(actual.searches[0].filters.location, { country: 'US', type: 'area', point: { lat: 34.0549076, lng: -118.242643 } });
});

test('small Turo size saves IDs 1–5 without requesting a band', async () => {
    const actual = await exercise({ results_wanted: 5 });
    assert.deepEqual(actual.rows, ids(5));
    assert.equal(actual.searches.length, 1);
});

test('large Turo limit saves IDs 1–220 across two bands without the overlapping ID', async () => {
    const actual = await exercise({ results_wanted: 220, max_pages: 3 });
    assert.deepEqual(actual.rows, ids(220));
    assert.deepEqual(actual.searches.map((body) => body.filters.price?.range.min.amount ?? null), [null, 10, 56]);
    const capped = await exercise({ results_wanted: 220, max_pages: 1 });
    assert.deepEqual(capped.rows, ids(200));
    assert.equal(capped.searches.length, 1);
});

test('Turo keyword, location, and combined modes choose the expected source filters', async () => {
    const keyword = await exercise({ keyword: 'Tesla Model 3', results_wanted: 5 });
    assert.deepEqual(keyword.rows, ids(5));
    assert.deepEqual(keyword.searches[0].filters.makes, ['Tesla']);
    assert.deepEqual(keyword.searches[0].filters.models, ['Model 3']);
    assert.equal(keyword.geocodes, 0);

    const location = await exercise({ location: 'Austin', results_wanted: 5 });
    assert.deepEqual(location.rows, ids(5));
    assert.equal(location.geocodes, 1);
    assert.equal(location.makes, 0);
    assert.deepEqual(location.searches[0].filters.location.point, { lat: 30.27, lng: -97.74 });

    const combined = await exercise({ keyword: 'SUV', location: 'Austin', results_wanted: 5 });
    assert.deepEqual(combined.rows, ids(5));
    assert.equal(combined.geocodes, 1);
    assert.deepEqual(combined.searches[0].filters.types, ['SUV']);
});
