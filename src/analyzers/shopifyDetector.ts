import { getHeaderValue } from '../httpClient.js';
import type { HttpResponse } from '../types.js';

export interface ShopifyDetectionResult {
    isShopify: boolean;
    score: number;
    signals: string[];
}

interface PatternRule {
    id: string;
    weight: number;
    regex: RegExp;
}

const HTML_RULES: PatternRule[] = [
    { id: 'js:Shopify.shop', weight: 3, regex: /\bShopify\.shop\s*=/i },
    { id: 'js:Shopify.theme', weight: 3, regex: /\bShopify\.theme\s*=/i },
    { id: 'js:window.Shopify', weight: 2, regex: /\b(?:window\.Shopify|var\s+Shopify\s*=|Shopify\.routes\s*=)/i },
    { id: 'cdn:cdn.shopify.com', weight: 3, regex: /cdn\.shopify\.com\/(?:s\/files|shopifycloud|extensions)\//i },
    { id: 'cdn:/cdn/shop/', weight: 3, regex: /["'(=]\/cdn\/shop\/(?:t|files|products|s)\//i },
    { id: 'script:monorail', weight: 3, regex: /monorail-edge\.shopifysvc\.com/i },
    { id: 'meta:shopify-digital-wallet', weight: 3, regex: /shopify-digital-wallet/i },
    { id: 'dom:shopify-section', weight: 2, regex: /class=["'][^"']*shopify-section/i },
    { id: 'js:ShopifyAnalytics', weight: 2, regex: /\bShopifyAnalytics\b/ },
    { id: 'dom:shopify-features', weight: 2, regex: /id=["']shopify-features["']/i },
    { id: 'script:myshopify.com', weight: 2, regex: /["'][^"']+\.myshopify\.com["']/i },
    { id: 'dom:shopify-payment-button', weight: 1, regex: /shopify-payment-button/i },
    { id: 'headless:storefront-cdn', weight: 2, regex: /cdn\.shopify\.com\/s\/files\/1\//i },
];

export function detectShopify(response: HttpResponse): ShopifyDetectionResult {
    let score = 0;
    const signals: string[] = [];

    const xShopId = getHeaderValue(response.headers, 'x-shopid');
    if (xShopId) {
        score += 4;
        signals.push('header:x-shopid');
    }

    const xShopifyStage = getHeaderValue(response.headers, 'x-shopify-stage');
    if (xShopifyStage) {
        score += 4;
        signals.push('header:x-shopify-stage');
    }

    const xSortingHatShopId = getHeaderValue(response.headers, 'x-sorting-hat-shopid');
    if (xSortingHatShopId) {
        score += 4;
        signals.push('header:x-sorting-hat-shopid');
    }

    const xStorefrontRenderer = getHeaderValue(response.headers, 'x-storefront-renderer-rendered');
    if (xStorefrontRenderer) {
        score += 3;
        signals.push('header:x-storefront-renderer-rendered');
    }

    const xShopifyRequestId =
        getHeaderValue(response.headers, 'x-shopify-request-id') ||
        getHeaderValue(response.headers, 'x-shopify-nginx-version') ||
        getHeaderValue(response.headers, 'x-oxygen-request-id');
    if (xShopifyRequestId) {
        score += 3;
        signals.push('header:shopify-edge');
    }

    const poweredBy = getHeaderValue(response.headers, 'powered-by') || getHeaderValue(response.headers, 'x-powered-by');
    if (poweredBy && /\bshopify\b/i.test(poweredBy)) {
        score += 4;
        signals.push('header:powered-by-shopify');
    }

    const xShardId = getHeaderValue(response.headers, 'x-shardid');
    const xDc = getHeaderValue(response.headers, 'x-dc');
    if (xShardId && xDc) {
        score += 2;
        signals.push('header:x-shardid+x-dc');
    }

    const body = response.body || '';
    if (body.length > 0) {
        for (const rule of HTML_RULES) {
            if (rule.regex.test(body)) {
                score += rule.weight;
                signals.push(rule.id);
            }
        }
    }

    return {
        isShopify: score >= 3,
        score,
        signals,
    };
}

const BOT_CHALLENGE_PATTERNS: RegExp[] = [
    /<title[^>]*>\s*(?:vercel security checkpoint|just a moment\.\.\.|attention required!\s*\|\s*cloudflare|access denied|robot or human\?|pardon our interruption|bot verification|ddos-guard)\s*<\/title>/i,
    /cf-challenge-running|challenge-platform\/h\/|__cf_chl_opt/i,
    /_vercel\/security\/challenge|vercel-challenge/i,
    /geo\.captcha-delivery\.com|datadome/i,
];

export function isBotChallengeResponse(response: HttpResponse): boolean {
    const vercelMitigated = getHeaderValue(response.headers, 'x-vercel-mitigated');
    if (vercelMitigated && /challenge|deny/i.test(vercelMitigated)) {
        return true;
    }

    const cfMitigated = getHeaderValue(response.headers, 'cf-mitigated');
    if (cfMitigated && /challenge/i.test(cfMitigated)) {
        return true;
    }

    const body = response.body || '';
    if (response.statusCode === 403 || response.statusCode === 429) {
        return true;
    }

    for (const pattern of BOT_CHALLENGE_PATTERNS) {
        if (pattern.test(body)) {
            return true;
        }
    }

    return false;
}
