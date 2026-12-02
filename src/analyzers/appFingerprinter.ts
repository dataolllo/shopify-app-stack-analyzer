import type { CheerioAPI } from 'cheerio';
import rawSignatures from '../data/appSignatures.json' with { type: 'json' };
import { getSetCookieHeaders } from '../httpClient.js';
import type { AppConfidence, AppSignature, InstalledApp } from '../types.js';

interface CompiledSignature {
    name: string;
    category: string;
    scripts: string[];
    html: string[];
    meta: string[];
    cookies: string[];
    headers: string[];
    weakHtml: string[];
}

const CONFIDENCE_RANK: Record<AppConfidence, number> = {
    high: 0,
    medium: 1,
    low: 2,
};

const APP_SIGNATURES: AppSignature[] = rawSignatures as AppSignature[];

const COMPILED_SIGNATURES: CompiledSignature[] = APP_SIGNATURES.map((sig) => ({
    name: sig.name,
    category: sig.category,
    scripts: (sig.scripts ?? []).map((s) => s.toLowerCase()),
    html: (sig.html ?? []).map((s) => s.toLowerCase()),
    meta: (sig.meta ?? []).map((s) => s.toLowerCase()),
    cookies: (sig.cookies ?? []).map((s) => s.toLowerCase()),
    headers: (sig.headers ?? []).map((s) => s.toLowerCase()),
    weakHtml: (sig.weakHtml ?? []).map((s) => s.toLowerCase()),
}));

export function getAppSignatureRegistry(): AppSignature[] {
    return APP_SIGNATURES;
}

function matchesAny(haystack: string, needles: string[]): boolean {
    if (!haystack || needles.length === 0) return false;
    for (const needle of needles) {
        if (haystack.includes(needle)) return true;
    }
    return false;
}

export function fingerprintInstalledApps(params: {
    html: string;
    $: CheerioAPI;
    headers: Record<string, string | string[] | undefined>;
}): InstalledApp[] {
    const { html, $, headers } = params;
    const htmlLower = html.toLowerCase();

    // Collect external script, stylesheet, preload, and iframe URLs (plus inline script URL references)
    const resourceUrls: string[] = [];
    $('script[src], link[href], iframe[src]').each((_, el) => {
        const src = $(el).attr('src') || $(el).attr('href');
        if (src) resourceUrls.push(src.toLowerCase());
    });

    // Also inspect inline <script> bodies for dynamically injected CDN script URLs (very common in Shopify asyncLoad)
    const inlineScripts: string[] = [];
    $('script:not([src])').each((_, el) => {
        const text = $(el).text();
        if (text) inlineScripts.push(text.toLowerCase());
    });

    const scriptHaystack = `${resourceUrls.join('\n')}\n${inlineScripts.join('\n')}`;

    const metaPairs: string[] = [];
    $('meta').each((_, el) => {
        const name = $(el).attr('name') || $(el).attr('property') || '';
        const content = $(el).attr('content') || '';
        if (name || content) {
            metaPairs.push(`${name}=${content}`.toLowerCase());
        }
    });
    const metaHaystack = metaPairs.join('\n');

    const cookiesHaystack = getSetCookieHeaders(headers).join('\n').toLowerCase();

    const headersHaystack = Object.entries(headers)
        .map(([k, v]) => `${k}:${Array.isArray(v) ? v.join(';') : (v ?? '')}`)
        .join('\n')
        .toLowerCase();

    const detected: InstalledApp[] = [];

    for (const sig of COMPILED_SIGNATURES) {
        const scriptHit = matchesAny(scriptHaystack, sig.scripts);
        const htmlHit = matchesAny(htmlLower, sig.html);
        const metaHit = matchesAny(metaHaystack, sig.meta);
        const cookieHit = matchesAny(cookiesHaystack, sig.cookies);
        const headerHit = matchesAny(headersHaystack, sig.headers);
        const weakHit = matchesAny(htmlLower, sig.weakHtml);

        const strongSignals = [scriptHit, htmlHit, metaHit, cookieHit, headerHit].filter(Boolean).length;

        if (strongSignals === 0 && !weakHit) {
            continue;
        }

        let confidence: AppConfidence;
        if (scriptHit || strongSignals >= 2) {
            confidence = 'high';
        } else if (strongSignals === 1) {
            confidence = 'medium';
        } else {
            confidence = 'low';
        }

        detected.push({
            name: sig.name,
            category: sig.category,
            confidence,
        });
    }

    detected.sort((a, b) => {
        const rankDiff = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
        if (rankDiff !== 0) return rankDiff;
        return a.name.localeCompare(b.name);
    });

    return detected;
}
