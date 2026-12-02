import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';
import {
    fingerprintInstalledApps,
    getAppSignatureRegistry,
} from '../src/analyzers/appFingerprinter.js';

test('app signature registry contains 150-200+ unique valid Shopify apps', () => {
    const registry = getAppSignatureRegistry();
    assert.ok(registry.length >= 150, `Expected >= 150 apps, got ${registry.length}`);

    const names = new Set<string>();
    for (const sig of registry) {
        assert.ok(sig.name.trim().length > 0);
        assert.ok(sig.category.trim().length > 0);
        assert.ok(!names.has(sig.name), `Duplicate app name in registry: ${sig.name}`);
        names.add(sig.name);
        const totalMatchers =
            (sig.scripts?.length ?? 0) +
            (sig.html?.length ?? 0) +
            (sig.meta?.length ?? 0) +
            (sig.cookies?.length ?? 0) +
            (sig.headers?.length ?? 0);
        assert.ok(totalMatchers > 0, `App ${sig.name} has no matchers`);
    }
});

test('fingerprintInstalledApps detects Klaviyo, Recharge, Gorgias, Judge.me, and Triple Whale with confidence scores', () => {
    const html = `
        <html>
            <head>
                <script src="https://static.klaviyo.com/onsite/js/klaviyo.js?company_id=ABC"></script>
                <script src="https://static.rechargecdn.com/static/js/widget.min.js"></script>
                <script src="https://config.gorgias.chat/gorgias-chat-bundle-loader.js"></script>
                <script>window.TriplePixel = function(){};</script>
            </head>
            <body>
                <div class="jdgm-widget jdgm-rev-widg"></div>
            </body>
        </html>
    `;
    const $ = cheerio.load(html);
    const apps = fingerprintInstalledApps({
        html,
        $,
        headers: { 'set-cookie': ['__kla_id=abc123; Path=/'] },
    });

    const byName = new Map(apps.map((a) => [a.name, a]));
    assert.equal(byName.get('Klaviyo')?.confidence, 'high');
    assert.equal(byName.get('Recharge')?.confidence, 'high');
    assert.equal(byName.get('Gorgias')?.confidence, 'high');
    assert.equal(byName.get('Judge.me')?.confidence, 'medium');
    assert.equal(byName.get('Triple Whale')?.confidence, 'medium');
});

test('fingerprintInstalledApps produces zero false positives on clean minimal HTML', () => {
    const html = `
        <html>
            <head><title>Plain Store</title></head>
            <body>
                <h1>Welcome to our boutique</h1>
                <p>Optimize your wardrobe size with sustainable cotton apparel.</p>
                <button data-account="guest">Sign in</button>
            </body>
        </html>
    `;
    const $ = cheerio.load(html);
    const apps = fingerprintInstalledApps({ html, $, headers: {} });
    assert.deepEqual(apps, []);
});
