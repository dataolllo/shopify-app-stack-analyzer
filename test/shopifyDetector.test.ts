import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';
import { extractJsonLdObjects, extractStoreMetadata } from '../src/analyzers/metadataExtractor.js';
import { detectShopify, isBotChallengeResponse } from '../src/analyzers/shopifyDetector.js';
import type { HttpResponse } from '../src/types.js';

function makeResponse(overrides: Partial<HttpResponse> = {}): HttpResponse {
    return {
        ok: true,
        statusCode: 200,
        url: 'https://example-store.com/',
        headers: {},
        body: '',
        ...overrides,
    };
}

test('detectShopify identifies Shopify store via headers', () => {
    const res = makeResponse({
        headers: {
            'x-shopid': '12345678',
            'x-shopify-stage': 'production',
        },
        body: '<html><head><title>Brand</title></head><body>Hello</body></html>',
    });

    const result = detectShopify(res);
    assert.equal(result.isShopify, true);
    assert.ok(result.score >= 8);
    assert.ok(result.signals.includes('header:x-shopid'));
});

test('detectShopify identifies Shopify store via HTML/JS markers without Shopify headers', () => {
    const res = makeResponse({
        body: `
            <html>
                <head>
                    <script>window.Shopify = window.Shopify || {}; Shopify.shop = "acme-brand.myshopify.com";</script>
                    <link rel="stylesheet" href="https://cdn.shopify.com/s/files/1/0001/assets/theme.css">
                </head>
                <body><div class="shopify-section">Store</div></body>
            </html>
        `,
    });

    const result = detectShopify(res);
    assert.equal(result.isShopify, true);
    assert.ok(result.signals.includes('js:Shopify.shop'));
    assert.ok(result.signals.includes('cdn:cdn.shopify.com'));
});

test('detectShopify rejects non-Shopify site that merely mentions Shopify in text', () => {
    const res = makeResponse({
        headers: { server: 'nginx' },
        body: `
            <html>
                <head><title>How to integrate with Shopify — SaaS Blog</title></head>
                <body>
                    <h1>Shopify App Marketing Guide</h1>
                    <p>We help Shopify merchants increase retention and conversion rates.</p>
                </body>
            </html>
        `,
    });

    const result = detectShopify(res);
    assert.equal(result.isShopify, false);
    assert.equal(result.score, 0);
});

test('extractStoreMetadata parses storeName, currency, and themeName accurately', () => {
    const html = `
        <html>
            <head>
                <title>Comfort Shoes | Allbirds</title>
                <meta property="og:site_name" content="Allbirds" />
                <script>
                    Shopify.shop = "allbirds.myshopify.com";
                    Shopify.currency = {"active":"USD","rate":"1.0"};
                    Shopify.theme = {"name":"Allbirds Custom Dawn \\u0026 Co","id":998877,"role":"main"};
                </script>
            </head>
            <body></body>
        </html>
    `;
    const $ = cheerio.load(html);
    const jsonLd = extractJsonLdObjects($);
    const meta = extractStoreMetadata(html, $, 'allbirds.com', jsonLd);

    assert.equal(meta.storeName, 'Allbirds');
    assert.equal(meta.currency, 'USD');
    assert.equal(meta.themeName, 'Allbirds Custom Dawn & Co');
});

test('isBotChallengeResponse detects Vercel and Cloudflare security checkpoints', () => {
    assert.equal(
        isBotChallengeResponse(
            makeResponse({
                statusCode: 200,
                headers: { 'x-vercel-mitigated': 'challenge' },
                body: '<html><head><title>Vercel Security Checkpoint</title></head></html>',
            })
        ),
        true
    );
    assert.equal(
        isBotChallengeResponse(
            makeResponse({
                statusCode: 403,
                body: '<html><head><title>Just a moment...</title></head></html>',
            })
        ),
        true
    );
    assert.equal(
        isBotChallengeResponse(
            makeResponse({
                statusCode: 200,
                body: '<html><head><title>Normal Store</title></head><body>Shop now</body></html>',
            })
        ),
        false
    );
});
