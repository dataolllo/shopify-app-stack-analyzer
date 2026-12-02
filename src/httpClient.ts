import { gotScraping } from 'got-scraping';
import type {
    HttpFetcher,
    HttpFetchOptions,
    HttpResponse,
    NormalizedStoreTarget,
    ProxyProviderLike,
} from './types.js';

const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function normalizeStoreUrl(raw: string): NormalizedStoreTarget | null {
    const cleaned = String(raw ?? '')
        .trim()
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/[,;]+$/g, '');

    if (!cleaned) return null;

    const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;

    let parsed: URL;
    try {
        parsed = new URL(candidate);
    } catch {
        return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
    }

    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname || !hostname.includes('.') || hostname.includes('..') || /\s/.test(hostname)) {
        return null;
    }

    const domain = hostname.replace(/^www\./, '');
    const origin = `https://${hostname}`;

    return {
        input: raw,
        domain,
        origin,
    };
}

export function normalizeAndDeduplicateTargets(storeUrls: string[]): NormalizedStoreTarget[] {
    const seen = new Set<string>();
    const targets: NormalizedStoreTarget[] = [];

    for (const raw of storeUrls) {
        const normalized = normalizeStoreUrl(raw);
        if (!normalized) continue;
        if (seen.has(normalized.domain)) continue;
        seen.add(normalized.domain);
        targets.push(normalized);
    }

    return targets;
}

export function extractOrigin(urlString: string, fallbackOrigin: string): string {
    try {
        const parsed = new URL(urlString);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return `${parsed.protocol}//${parsed.host}`;
        }
    } catch {
        // ignore invalid URL
    }
    return fallbackOrigin;
}

export function getHeaderValue(
    headers: Record<string, string | string[] | undefined>,
    name: string
): string | undefined {
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower) {
            if (Array.isArray(v)) return v.join('; ');
            return v;
        }
    }
    return undefined;
}

export function getSetCookieHeaders(headers: Record<string, string | string[] | undefined>): string[] {
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === 'set-cookie') {
            if (Array.isArray(v)) return v;
            if (typeof v === 'string') return [v];
        }
    }
    return [];
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CreateFetcherOptions {
    defaultTimeoutMs: number;
    proxyConfiguration?: ProxyProviderLike;
    enableBrowserFallback?: boolean;
    maxRetries?: number;
}

export function createGotScrapingFetcher(config: CreateFetcherOptions): HttpFetcher {
    const {
        defaultTimeoutMs,
        proxyConfiguration,
        enableBrowserFallback = false,
        maxRetries = 2,
    } = config;

    return async function fetchUrl(url: string, options: HttpFetchOptions = {}): Promise<HttpResponse> {
        const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
        const accept = options.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
        let lastError: string | undefined;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            const useAlternateProfile = Boolean(
                options.useFallbackProfile || (enableBrowserFallback && attempt > 0)
            );
            const proxyUrl = proxyConfiguration ? await proxyConfiguration.newUrl() : undefined;

            try {
                const response = await gotScraping({
                    url,
                    method: 'GET',
                    proxyUrl,
                    throwHttpErrors: false,
                    followRedirect: true,
                    maxRedirects: 8,
                    timeout: { request: timeoutMs },
                    retry: { limit: 0 },
                    headers: {
                        accept,
                        'accept-language': 'en-US,en;q=0.9',
                    },
                    headerGeneratorOptions: useAlternateProfile
                        ? {
                              browsers: [{ name: 'firefox', minVersion: 120 }],
                              devices: ['desktop'],
                              operatingSystems: ['macos', 'windows'],
                          }
                        : {
                              browsers: [{ name: 'chrome', minVersion: 120 }],
                              devices: ['desktop'],
                              operatingSystems: ['macos', 'windows'],
                          },
                });

                const statusCode = response.statusCode ?? 0;
                const body = typeof response.body === 'string' ? response.body : String(response.body ?? '');

                // Retry transient server/rate-limit errors or 403 when browser fallback profile is enabled
                const shouldRetry =
                    attempt < maxRetries &&
                    (RETRYABLE_STATUS_CODES.has(statusCode) ||
                        (enableBrowserFallback && statusCode === 403 && attempt === 0));

                if (shouldRetry) {
                    await sleep(400 * (attempt + 1));
                    continue;
                }

                return {
                    ok: statusCode >= 200 && statusCode < 300,
                    statusCode,
                    url: response.url || url,
                    headers: response.headers as Record<string, string | string[] | undefined>,
                    body,
                };
            } catch (err) {
                lastError = err instanceof Error ? err.message : String(err);
                if (attempt < maxRetries) {
                    await sleep(400 * (attempt + 1));
                    continue;
                }
            }
        }

        return {
            ok: false,
            statusCode: 0,
            url,
            headers: {},
            body: '',
            error: lastError ?? 'HTTP request failed',
        };
    };
}
