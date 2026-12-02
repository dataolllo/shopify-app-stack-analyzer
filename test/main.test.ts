import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAndDeduplicateTargets } from '../src/httpClient.js';
import { EVENT_STORE_ANALYZED, executeRun, FREE_TIER_MAX_STORES } from '../src/main.js';
import type { ActorInput, ActorLike, HttpFetcher, StoreAnalysisRecord } from '../src/types.js';

function createMockActor(
    input: ActorInput,
    options: {
        isPayPerEvent?: boolean;
        chargeLimitAfter?: number;
        throwOnCharge?: boolean;
    } = {}
) {
    const pushed: StoreAnalysisRecord[] = [];
    const charges: Array<{ eventName: string; count: number; idempotencyKey?: string; afterPushCount: number }> = [];
    const values = new Map<string, unknown>();
    const statusMessages: string[] = [];

    let chargeCalls = 0;

    const actor: ActorLike = {
        getInput: async () => input,
        pushData: async (item) => {
            if (Array.isArray(item)) pushed.push(...item);
            else pushed.push(item);
        },
        setValue: async (key, value) => {
            values.set(key, value);
        },
        setStatusMessage: async (msg) => {
            statusMessages.push(msg);
        },
        getChargingManager: () => ({
            getPricingInfo: () => ({ isPayPerEvent: options.isPayPerEvent ?? true }),
            calculateMaxEventChargeCountWithinLimit: () => undefined,
        }),
        charge: async ({ eventName, count = 1, idempotencyKey }) => {
            if (options.throwOnCharge) {
                throw new Error('Local run has no PPE pricing configured');
            }
            chargeCalls += 1;
            charges.push({ eventName, count, idempotencyKey, afterPushCount: pushed.length });
            const limitReached =
                typeof options.chargeLimitAfter === 'number' && chargeCalls >= options.chargeLimitAfter;
            return { chargedCount: count, eventChargeLimitReached: limitReached };
        },
    };

    return { actor, pushed, charges, values, statusMessages };
}

test('normalizeAndDeduplicateTargets deduplicates www, protocol, and path variants', () => {
    const targets = normalizeAndDeduplicateTargets([
        'allbirds.com',
        'https://www.allbirds.com/collections/all',
        'HTTP://ALLBIRDS.COM/',
        'gymshark.com',
        'not-a-domain',
    ]);
    assert.deepEqual(
        targets.map((t) => t.domain),
        ['allbirds.com', 'gymshark.com']
    );
});

test('executeRun enriches Shopify, non-Shopify, and skips charging on fetch_error', async () => {
    const fetcher: HttpFetcher = async (url) => {
        if (url === 'https://shop-one.com') {
            return {
                ok: true,
                statusCode: 200,
                url: 'https://shop-one.com/',
                headers: { 'x-shopid': '111' },
                body: `<html><head><title>Shop One</title><script src="https://static.klaviyo.com/onsite/js/klaviyo.js"></script><script>Shopify.currency={"active":"USD"};Shopify.theme={"name":"Dawn"};</script></head><body><a href="mailto:hello@shop-one.com">Email</a></body></html>`,
            };
        }
        if (url.startsWith('https://shop-one.com/products.json')) {
            return {
                ok: true,
                statusCode: 200,
                url,
                headers: {},
                body: JSON.stringify({
                    products: [{ id: 1, variants: [{ price: '45.00', compare_at_price: '60.00' }] }],
                }),
            };
        }
        if (url.startsWith('https://shop-one.com/collections.json')) {
            return { ok: true, statusCode: 200, url, headers: {}, body: JSON.stringify({ collections: [] }) };
        }
        if (url === 'https://not-shopify.org') {
            return {
                ok: true,
                statusCode: 200,
                url: 'https://not-shopify.org/',
                headers: { server: 'nginx' },
                body: '<html><head><title>Not Shopify Corp</title></head><body><p>Hello world</p></body></html>',
            };
        }
        return { ok: false, statusCode: 0, url, headers: {}, body: '', error: 'ENOTFOUND' };
    };

    const { actor, pushed, charges, values } = createMockActor({
        storeUrls: ['shop-one.com', 'not-shopify.org', 'down-site.invalid'],
        maxConcurrency: 1,
    });

    const { records, report } = await executeRun(actor, {
        fetcher,
        now: new Date('2026-12-02T00:00:00.000Z'),
        isFreeTierUser: false,
    });

    assert.equal(records.length, 3);
    assert.equal(pushed.length, 3);
    assert.equal(charges.length, 2); // shop-one + not-shopify charged; down-site NOT charged
    assert.equal(charges[0].eventName, EVENT_STORE_ANALYZED);
    assert.ok(charges[0].afterPushCount >= 1); // Rule 1: charge strictly AFTER pushData

    const shopOne = records.find((r) => r.domain === 'shop-one.com');
    assert.equal(shopOne?.isShopify, true);
    assert.equal(shopOne?.themeName, 'Dawn');
    assert.equal(shopOne?.currency, 'USD');
    assert.equal(shopOne?.catalogAccessStatus, 'products_json');
    assert.equal(shopOne?.hasActiveDiscounts, true);
    assert.equal(shopOne?.publicEmail, 'hello@shop-one.com');
    assert.equal(shopOne?.installedApps[0]?.name, 'Klaviyo');

    assert.equal(report.shopifyStoresFound, 1);
    assert.equal(report.nonShopifyDomains, 1);
    assert.equal(report.fetchErrors, 1);
    assert.ok(values.has('REPORT'));
});

test('executeRun stops immediately when eventChargeLimitReached is returned (Rule 1)', async () => {
    const fetcher: HttpFetcher = async (url) => ({
        ok: true,
        statusCode: 200,
        url,
        headers: { server: 'nginx' },
        body: '<html><head><title>Site</title></head><body>Hi</body></html>',
    });

    const { actor, pushed, statusMessages } = createMockActor(
        {
            storeUrls: ['one.com', 'two.com', 'three.com', 'four.com'],
            maxConcurrency: 1,
        },
        { chargeLimitAfter: 2 }
    );

    const { report } = await executeRun(actor, { fetcher, isFreeTierUser: false });

    assert.equal(pushed.length, 2);
    assert.equal(report.budgetStoppedEarly, true);
    assert.ok(statusMessages.some((m) => m.includes('Max spend limit reached')));
});

test('executeRun does not crash when local Actor.charge throws (Rule 1)', async () => {
    const fetcher: HttpFetcher = async (url) => ({
        ok: true,
        statusCode: 200,
        url,
        headers: {},
        body: '<html><head><title>Local</title></head><body>Hi</body></html>',
    });

    const { actor, pushed } = createMockActor(
        { storeUrls: ['local-test.com'] },
        { throwOnCharge: true }
    );

    const { report } = await executeRun(actor, { fetcher, isFreeTierUser: false });
    assert.equal(pushed.length, 1);
    assert.equal(report.chargedEvents, 0);
});

test('executeRun gracefully caps Free-tier users at 25 stores (Rule 5)', async () => {
    const urls = Array.from({ length: 30 }, (_, i) => `store-${i + 1}.example.org`);
    const fetcher: HttpFetcher = async (url) => ({
        ok: true,
        statusCode: 200,
        url,
        headers: {},
        body: '<html><head><title>Store</title></head><body>Hi</body></html>',
    });

    const { actor, pushed, statusMessages } = createMockActor({ storeUrls: urls, maxConcurrency: 5 });
    const { report } = await executeRun(actor, { fetcher, isFreeTierUser: true });

    assert.equal(pushed.length, FREE_TIER_MAX_STORES);
    assert.equal(report.freeTierLimited, true);
    assert.ok(
        statusMessages.some((m) => m.includes(`Free tier limit reached: returning first ${FREE_TIER_MAX_STORES} items`))
    );
});
