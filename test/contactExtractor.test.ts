import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';
import { extractContactsAndSocials } from '../src/analyzers/contactExtractor.js';
import { extractJsonLdObjects } from '../src/analyzers/metadataExtractor.js';
import type { HttpFetcher } from '../src/types.js';

test('extractContactsAndSocials extracts clean social links, filters share URLs, and fetches contact page for email', async () => {
    const homepageHtml = `
        <html>
            <head>
                <script type="application/ld+json">
                    {"@type":"Organization","name":"Demo Brand","sameAs":["https://www.instagram.com/demobrand/?utm_source=web","https://www.tiktok.com/@demobrand"]}
                </script>
            </head>
            <body>
                <footer>
                    <a href="https://www.facebook.com/sharer/sharer.php?u=https://demobrand.com">Share</a>
                    <a href="https://www.facebook.com/demobrand/">Facebook</a>
                    <a href="https://x.com/intent/tweet?text=hi">Tweet</a>
                    <a href="https://x.com/demobrand">X</a>
                    <a href="/pages/contact-us">Contact Us</a>
                    <img src="hero@2x.png" />
                </footer>
            </body>
        </html>
    `;

    const contactHtml = `
        <html>
            <body>
                <h1>Contact Demo Brand</h1>
                <p>Do not reply to noreply@demobrand.com. Reach our team at <a href="mailto:support@demobrand.com?subject=Help">support@demobrand.com</a>.</p>
            </body>
        </html>
    `;

    let fetchedContact = false;
    const fetcher: HttpFetcher = async (url) => {
        if (url === 'https://demobrand.com/pages/contact-us') {
            fetchedContact = true;
            return { ok: true, statusCode: 200, url, headers: {}, body: contactHtml };
        }
        return { ok: false, statusCode: 404, url, headers: {}, body: '' };
    };

    const $ = cheerio.load(homepageHtml);
    const jsonLd = extractJsonLdObjects($);

    const res = await extractContactsAndSocials({
        $,
        jsonLd,
        origin: 'https://demobrand.com',
        domain: 'demobrand.com',
        fetcher,
    });

    assert.equal(fetchedContact, true);
    assert.equal(res.contactPageUrl, 'https://demobrand.com/pages/contact-us');
    assert.equal(res.publicEmail, 'support@demobrand.com');
    assert.equal(res.socialLinks.instagram, 'https://www.instagram.com/demobrand');
    assert.equal(res.socialLinks.tiktok, 'https://www.tiktok.com/@demobrand');
    assert.equal(res.socialLinks.facebook, 'https://www.facebook.com/demobrand');
    assert.equal(res.socialLinks.twitter, 'https://x.com/demobrand');
});
