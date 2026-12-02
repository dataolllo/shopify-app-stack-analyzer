import type { CheerioAPI } from 'cheerio';
import type { StoreMetadata } from '../types.js';

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;

function decodeJsString(raw: string): string {
    return raw
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/\\\//g, '/')
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'")
        .trim();
}

function cleanText(raw: string | undefined | null): string | null {
    if (!raw) return null;
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    return cleaned.length > 0 ? cleaned : null;
}

export function extractJsonLdObjects($: CheerioAPI): Record<string, unknown>[] {
    const results: Record<string, unknown>[] = [];

    $('script[type="application/ld+json"]').each((_, el) => {
        const raw = $(el).text().trim();
        if (!raw) return;
        try {
            const parsed: unknown = JSON.parse(raw);
            const visit = (node: unknown) => {
                if (!node || typeof node !== 'object') return;
                if (Array.isArray(node)) {
                    for (const item of node) visit(item);
                    return;
                }
                const obj = node as Record<string, unknown>;
                results.push(obj);
                if (Array.isArray(obj['@graph'])) {
                    for (const item of obj['@graph']) visit(item);
                }
            };
            visit(parsed);
        } catch {
            // Ignore malformed JSON-LD blocks
        }
    });

    return results;
}

function extractStoreName(html: string, $: CheerioAPI, jsonLd: Record<string, unknown>[], domain: string): string | null {
    const ogSiteName = cleanText($('meta[property="og:site_name"]').attr('content'));
    if (ogSiteName && ogSiteName.length <= 120) return ogSiteName;

    for (const node of jsonLd) {
        const typeVal = String(node['@type'] ?? '').toLowerCase();
        if (
            (typeVal.includes('organization') ||
                typeVal.includes('website') ||
                typeVal.includes('store')) &&
            typeof node.name === 'string'
        ) {
            const name = cleanText(node.name);
            if (name && name.length <= 120) return name;
        }
    }

    const title = cleanText($('title').first().text());
    if (title) {
        const parts = title.split(/\s*[|–—]\s*|\s+-\s+/).map((p) => p.trim()).filter(Boolean);
        if (parts.length > 1) {
            // Prefer shorter brand-like segment (often first or last)
            const first = parts[0];
            const last = parts[parts.length - 1];
            const chosen = last.length <= 40 && last.length < first.length ? last : first;
            if (chosen.length <= 80) return chosen;
        }
        return title.slice(0, 120);
    }

    const shopMatch = html.match(/Shopify\.shop\s*=\s*["']([^"']+)\.myshopify\.com["']/i);
    if (shopMatch?.[1]) {
        return shopMatch[1]
            .split(/[-_]+/)
            .filter(Boolean)
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ');
    }

    const domainRoot = domain.split('.')[0];
    return domainRoot ? domainRoot.charAt(0).toUpperCase() + domainRoot.slice(1) : null;
}

function extractCurrency(html: string, $: CheerioAPI, jsonLd: Record<string, unknown>[]): string | null {
    const patterns: RegExp[] = [
        /Shopify\.currency\s*=\s*\{[^}]*["']active["']\s*:\s*["']([A-Za-z]{3})["']/i,
        /ShopifyAnalytics\.meta\.currency\s*=\s*["']([A-Za-z]{3})["']/i,
        /["']currency["']\s*:\s*["']([A-Za-z]{3})["'][^}]*["']rate["']/i,
        /["']activeCurrency["']\s*:\s*["']([A-Za-z]{3})["']/i,
        /window\.Shopify\s*=[\s\S]{0,600}["']currency["']\s*:\s*["']([A-Za-z]{3})["']/i,
    ];

    for (const regex of patterns) {
        const match = html.match(regex);
        if (match?.[1]) {
            const code = match[1].toUpperCase();
            if (ISO_CURRENCY_REGEX.test(code)) return code;
        }
    }

    const metaSelectors = [
        'meta[property="og:price:currency"]',
        'meta[property="product:price:currency"]',
        'meta[itemprop="priceCurrency"]',
    ];
    for (const selector of metaSelectors) {
        const content = cleanText($(selector).attr('content'));
        if (content && ISO_CURRENCY_REGEX.test(content.toUpperCase())) {
            return content.toUpperCase();
        }
    }

    for (const node of jsonLd) {
        const directCurrency = typeof node.priceCurrency === 'string' ? node.priceCurrency.toUpperCase() : null;
        if (directCurrency && ISO_CURRENCY_REGEX.test(directCurrency)) return directCurrency;

        const offers = node.offers;
        const offerList = Array.isArray(offers) ? offers : offers ? [offers] : [];
        for (const offer of offerList) {
            if (offer && typeof offer === 'object' && typeof (offer as Record<string, unknown>).priceCurrency === 'string') {
                const c = String((offer as Record<string, unknown>).priceCurrency).toUpperCase();
                if (ISO_CURRENCY_REGEX.test(c)) return c;
            }
        }
    }

    return null;
}

function extractThemeName(html: string): string | null {
    // 1. Shopify.theme = {"name":"Dawn","id":12345,...}
    const shopifyThemeBlock = html.match(/Shopify\.theme\s*=\s*\{([^}]{1,800})\}/i);
    if (shopifyThemeBlock?.[1]) {
        const nameMatch = shopifyThemeBlock[1].match(/["']?name["']?\s*:\s*["']([^"']+)["']/i);
        if (nameMatch?.[1]) {
            const decoded = decodeJsString(nameMatch[1]);
            if (decoded) return decoded;
        }
    }

    // 2. BOOMR.themeName = "Impulse"
    const boomrMatch = html.match(/BOOMR\.themeName\s*=\s*["']([^"']+)["']/i);
    if (boomrMatch?.[1]) {
        const decoded = decodeJsString(boomrMatch[1]);
        if (decoded) return decoded;
    }

    // 3. Generic themeName / theme_name JSON property
    const genericThemeMatch = html.match(/["']theme_?[nN]ame["']\s*:\s*["']([^"']{2,80})["']/);
    if (genericThemeMatch?.[1]) {
        const decoded = decodeJsString(genericThemeMatch[1]);
        if (decoded) return decoded;
    }

    return null;
}

export function extractStoreMetadata(
    html: string,
    $: CheerioAPI,
    domain: string,
    preParsedJsonLd?: Record<string, unknown>[]
): StoreMetadata {
    const jsonLd = preParsedJsonLd ?? extractJsonLdObjects($);

    return {
        storeName: extractStoreName(html, $, jsonLd, domain),
        currency: extractCurrency(html, $, jsonLd),
        themeName: extractThemeName(html),
    };
}
