import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeShopifyCatalog, computePriceStats } from '../src/analyzers/catalogAnalyzer.js';
import type { HttpFetcher, HttpResponse } from '../src/types.js';

function okJson(url: string, data: unknown): HttpResponse {
    return { ok: true, statusCode: 200, url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) };
}

function okXml(url: string, xml: string): HttpResponse {
    return { ok: true, statusCode: 200, url, headers: { 'content-type': 'application/xml' }, body: xml };
}

function errRes(url: string, statusCode: number): HttpResponse {
    return { ok: false, statusCode, url, headers: {}, body: 'Blocked' };
}

test('computePriceStats calculates min, median (odd and even), and max cleanly', () => {
    assert.deepEqual(computePriceStats([50, 10, 30]), { minPrice: 10, medianPrice: 30, maxPrice: 50 });
    assert.deepEqual(computePriceStats([100, 20, 40, 60]), { minPrice: 20, medianPrice: 50, maxPrice: 100 });
    assert.deepEqual(computePriceStats([]), { minPrice: null, medianPrice: null, maxPrice: null });
});

test('analyzeShopifyCatalog parses /products.json pricing, discounts, and SKU count', async () => {
    const fetcher: HttpFetcher = async (url) => {
        if (url.includes('/products.json?limit=250&page=1')) {
            return okJson(url, {
                products: [
                    {
                        id: 1,
                        variants: [
                            { price: '29.99', compare_at_price: '39.99' },
                            { price: '34.99', compare_at_price: null },
                        ],
                    },
                    {
                        id: 2,
                        variants: [{ price: '80.00', compare_at_price: '80.00' }],
                    },
                ],
            });
        }
        if (url.includes('/collections.json')) {
            return okJson(url, { collections: [{ handle: 'all', products_count: 2 }] });
        }
        return errRes(url, 404);
    };

    const result = await analyzeShopifyCatalog({
        origin: 'https://demo-shop.com',
        maxProductsToSample: 250,
        fetcher,
    });

    assert.equal(result.catalogAccessStatus, 'products_json');
    assert.equal(result.estimatedSkuCount, 3);
    assert.equal(result.minPrice, 29.99);
    assert.equal(result.medianPrice, 34.99);
    assert.equal(result.maxPrice, 80);
    assert.equal(result.hasActiveDiscounts, true);
});

test('analyzeShopifyCatalog falls back to /sitemap_products_1.xml when /products.json is blocked', async () => {
    const fetcher: HttpFetcher = async (url) => {
        if (url.includes('/products.json')) return errRes(url, 403);
        if (url.includes('/collections.json')) return errRes(url, 403);
        if (url.endsWith('/sitemap_products_1.xml')) {
            return okXml(
                url,
                `<?xml version="1.0" encoding="UTF-8"?>
                <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
                    <url><loc>https://locked-shop.com/</loc></url>
                    <url><loc>https://locked-shop.com/products/alpha-shoe</loc></url>
                    <url><loc>https://locked-shop.com/products/beta-jacket</loc></url>
                    <url><loc>https://locked-shop.com/products/gamma-hat</loc></url>
                </urlset>`
            );
        }
        return errRes(url, 404);
    };

    const result = await analyzeShopifyCatalog({
        origin: 'https://locked-shop.com',
        maxProductsToSample: 250,
        fetcher,
    });

    assert.equal(result.catalogAccessStatus, 'sitemap_fallback');
    assert.equal(result.estimatedSkuCount, 3);
    assert.equal(result.minPrice, null);
    assert.equal(result.medianPrice, null);
    assert.equal(result.maxPrice, null);
    assert.equal(result.hasActiveDiscounts, false);
});

test('analyzeShopifyCatalog reports blocked when both /products.json and sitemaps fail', async () => {
    const fetcher: HttpFetcher = async (url) => errRes(url, 403);

    const result = await analyzeShopifyCatalog({
        origin: 'https://fortress-shop.com',
        maxProductsToSample: 250,
        fetcher,
    });

    assert.equal(result.catalogAccessStatus, 'blocked');
    assert.equal(result.estimatedSkuCount, null);
    assert.equal(result.minPrice, null);
});

test('analyzeShopifyCatalog enriches sitemap_fallback pricing via /search/suggest.json', async () => {
    const fetcher: HttpFetcher = async (url) => {
        if (url.includes('/products.json')) return errRes(url, 403);
        if (url.includes('/collections.json')) return errRes(url, 403);
        if (url.endsWith('/sitemap_products_1.xml')) {
            return okXml(
                url,
                `<?xml version="1.0" encoding="UTF-8"?>
                <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
                    <url><loc>https://suggest-shop.com/products/wallet</loc></url>
                    <url><loc>https://suggest-shop.com/products/keycase</loc></url>
                </urlset>`
            );
        }
        if (url.includes('/search/suggest.json?q=a')) {
            return okJson(url, {
                resources: {
                    results: {
                        products: [
                            { id: 1, price: '95.00', price_max: '125.00', compare_at_price_max: '150.00' },
                            { id: 2, price: '45.00', price_max: '45.00', compare_at_price_max: '0.00' },
                        ],
                    },
                },
            });
        }
        return errRes(url, 404);
    };

    const result = await analyzeShopifyCatalog({
        origin: 'https://suggest-shop.com',
        maxProductsToSample: 250,
        fetcher,
    });

    assert.equal(result.catalogAccessStatus, 'sitemap_fallback');
    assert.equal(result.estimatedSkuCount, 2);
    assert.equal(result.minPrice, 45);
    assert.equal(result.medianPrice, 95);
    assert.equal(result.maxPrice, 125);
    assert.equal(result.hasActiveDiscounts, true);
});
