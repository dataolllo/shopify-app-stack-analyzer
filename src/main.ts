import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { fingerprintInstalledApps } from './analyzers/appFingerprinter.js';
import { analyzeShopifyCatalog } from './analyzers/catalogAnalyzer.js';
import { extractContactsAndSocials } from './analyzers/contactExtractor.js';
import { extractJsonLdObjects, extractStoreMetadata } from './analyzers/metadataExtractor.js';
import { detectShopify, isBotChallengeResponse } from './analyzers/shopifyDetector.js';
import {
    createGotScrapingFetcher,
    extractOrigin,
    normalizeAndDeduplicateTargets,
} from './httpClient.js';
import type {
    ActorInput,
    ActorLike,
    CatalogAccessStatus,
    HttpFetcher,
    NormalizedStoreTarget,
    RunReport,
    StoreAnalysisRecord,
} from './types.js';

export const EVENT_STORE_ANALYZED = 'store-analyzed';
export const FREE_TIER_MAX_STORES = 25;

export interface ExecuteRunOptions {
    now?: Date;
    fetcher?: HttpFetcher;
    isFreeTierUser?: boolean;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(num)));
}

function isApifyFreeTierEnvironment(): boolean {
    return process.env.APIFY_IS_AT_HOME === '1' && process.env.APIFY_USER_IS_PAYING === '0';
}

function getRemainingBudgetCount(actor: ActorLike, eventName: string): number | null {
    const manager = actor.getChargingManager?.();
    if (!manager?.getPricingInfo?.()?.isPayPerEvent) {
        return null;
    }
    const maxCount = manager.calculateMaxEventChargeCountWithinLimit?.(eventName);
    if (typeof maxCount === 'number' && Number.isFinite(maxCount)) {
        return Math.max(0, Math.floor(maxCount));
    }
    return null;
}

async function chargeAfterPushSafely(
    actor: ActorLike,
    eventName: string,
    idempotencyKey: string
): Promise<{ chargedCount: number; limitReached: boolean }> {
    if (typeof actor.charge !== 'function') {
        return { chargedCount: 0, limitReached: false };
    }

    try {
        const manager = actor.getChargingManager?.();
        if (manager && manager.getPricingInfo && !manager.getPricingInfo()?.isPayPerEvent) {
            return { chargedCount: 0, limitReached: false };
        }

        const result = await actor.charge({
            eventName,
            count: 1,
            idempotencyKey,
        });

        const chargedCount = typeof result?.chargedCount === 'number' ? result.chargedCount : 0;
        const limitReached = Boolean(result?.eventChargeLimitReached);
        return { chargedCount, limitReached };
    } catch (err) {
        // Never crash local/unpriced development runs on billing errors
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[PPE] Skipping charge for "${eventName}" (${idempotencyKey}): ${message}`);
        return { chargedCount: 0, limitReached: false };
    }
}

export function validateAndNormalizeRecord(record: StoreAnalysisRecord): StoreAnalysisRecord {
    const normalizeNumber = (n: number | null): number | null =>
        typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;

    const normalizeInt = (n: number | null): number | null =>
        typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;

    return {
        domain: record.domain.trim().toLowerCase(),
        isShopify: Boolean(record.isShopify),
        storeName: record.storeName?.trim() || null,
        currency: record.currency && /^[A-Z]{3}$/.test(record.currency) ? record.currency : null,
        themeName: record.themeName?.trim() || null,
        catalogAccessStatus: record.catalogAccessStatus,
        estimatedSkuCount: normalizeInt(record.estimatedSkuCount),
        minPrice: normalizeNumber(record.minPrice),
        medianPrice: normalizeNumber(record.medianPrice),
        maxPrice: normalizeNumber(record.maxPrice),
        hasActiveDiscounts: Boolean(record.hasActiveDiscounts),
        installedApps: Array.isArray(record.installedApps) ? record.installedApps : [],
        socialLinks: record.socialLinks ?? {},
        contactPageUrl: record.contactPageUrl?.trim() || null,
        publicEmail: record.publicEmail?.trim().toLowerCase() || null,
        scrapedAt: record.scrapedAt,
    };
}

export async function analyzeSingleStore(params: {
    target: NormalizedStoreTarget;
    fetcher: HttpFetcher;
    maxProductsToSample: number;
    detectInstalledApps: boolean;
    extractContactLinks: boolean;
    scrapedAt: string;
}): Promise<{ record: StoreAnalysisRecord; shouldCharge: boolean }> {
    const {
        target,
        fetcher,
        maxProductsToSample,
        detectInstalledApps,
        extractContactLinks,
        scrapedAt,
    } = params;

    const homeRes = await fetcher(target.origin);
    const detection = homeRes.body ? detectShopify(homeRes) : { isShopify: false, score: 0, signals: [] };

    // Fatal network/DNS/transport failure, 5xx, or WAF/bot-protection checkpoint (when no Shopify signals) -> do not charge
    if (
        homeRes.statusCode === 0 ||
        homeRes.statusCode >= 500 ||
        !homeRes.body ||
        (!detection.isShopify && isBotChallengeResponse(homeRes))
    ) {
        return {
            shouldCharge: false,
            record: validateAndNormalizeRecord({
                domain: target.domain,
                isShopify: false,
                storeName: null,
                currency: null,
                themeName: null,
                catalogAccessStatus: 'fetch_error',
                estimatedSkuCount: null,
                minPrice: null,
                medianPrice: null,
                maxPrice: null,
                hasActiveDiscounts: false,
                installedApps: [],
                socialLinks: {},
                contactPageUrl: null,
                publicEmail: null,
                scrapedAt,
            }),
        };
    }

    const effectiveOrigin = extractOrigin(homeRes.url, target.origin);
    const $ = cheerio.load(homeRes.body);
    const jsonLd = extractJsonLdObjects($);
    const metadata = extractStoreMetadata(homeRes.body, $, target.domain, jsonLd);

    if (!detection.isShopify) {
        const contacts = extractContactLinks
            ? await extractContactsAndSocials({
                  $,
                  jsonLd,
                  origin: effectiveOrigin,
                  domain: target.domain,
                  fetcher,
              })
            : { socialLinks: {}, contactPageUrl: null, publicEmail: null };

        return {
            shouldCharge: true,
            record: validateAndNormalizeRecord({
                domain: target.domain,
                isShopify: false,
                storeName: metadata.storeName,
                currency: metadata.currency,
                themeName: null,
                catalogAccessStatus: 'not_shopify',
                estimatedSkuCount: null,
                minPrice: null,
                medianPrice: null,
                maxPrice: null,
                hasActiveDiscounts: false,
                installedApps: [],
                socialLinks: contacts.socialLinks,
                contactPageUrl: contacts.contactPageUrl,
                publicEmail: contacts.publicEmail,
                scrapedAt,
            }),
        };
    }

    // Verified Shopify store: run catalog analysis and contact extraction concurrently
    const installedApps = detectInstalledApps
        ? fingerprintInstalledApps({ html: homeRes.body, $, headers: homeRes.headers })
        : [];

    const [catalog, contacts] = await Promise.all([
        analyzeShopifyCatalog({
            origin: effectiveOrigin,
            maxProductsToSample,
            fetcher,
            homepageJsonLd: jsonLd,
        }),
        extractContactLinks
            ? extractContactsAndSocials({
                  $,
                  jsonLd,
                  origin: effectiveOrigin,
                  domain: target.domain,
                  fetcher,
              })
            : Promise.resolve({ socialLinks: {}, contactPageUrl: null, publicEmail: null }),
    ]);

    return {
        shouldCharge: true,
        record: validateAndNormalizeRecord({
            domain: target.domain,
            isShopify: true,
            storeName: metadata.storeName,
            currency: metadata.currency,
            themeName: metadata.themeName,
            catalogAccessStatus: catalog.catalogAccessStatus,
            estimatedSkuCount: catalog.estimatedSkuCount,
            minPrice: catalog.minPrice,
            medianPrice: catalog.medianPrice,
            maxPrice: catalog.maxPrice,
            hasActiveDiscounts: catalog.hasActiveDiscounts,
            installedApps,
            socialLinks: contacts.socialLinks,
            contactPageUrl: contacts.contactPageUrl,
            publicEmail: contacts.publicEmail,
            scrapedAt,
        }),
    };
}

export function buildRunReport(params: {
    records: StoreAnalysisRecord[];
    totalInputUrls: number;
    durationMs: number;
    chargedEvents: number;
    budgetStoppedEarly: boolean;
    freeTierLimited: boolean;
    generatedAt: string;
}): RunReport {
    const {
        records,
        totalInputUrls,
        durationMs,
        chargedEvents,
        budgetStoppedEarly,
        freeTierLimited,
        generatedAt,
    } = params;

    const catalogAccessBreakdown: Record<CatalogAccessStatus, number> = {
        products_json: 0,
        sitemap_fallback: 0,
        blocked: 0,
        not_shopify: 0,
        fetch_error: 0,
    };

    const appCounts = new Map<string, { name: string; category: string; storeCount: number }>();
    let shopifyStoresFound = 0;
    let nonShopifyDomains = 0;
    let fetchErrors = 0;

    for (const rec of records) {
        catalogAccessBreakdown[rec.catalogAccessStatus] += 1;
        if (rec.catalogAccessStatus === 'fetch_error') {
            fetchErrors += 1;
        } else if (rec.isShopify) {
            shopifyStoresFound += 1;
        } else {
            nonShopifyDomains += 1;
        }

        for (const app of rec.installedApps) {
            const existing = appCounts.get(app.name);
            if (existing) {
                existing.storeCount += 1;
            } else {
                appCounts.set(app.name, { name: app.name, category: app.category, storeCount: 1 });
            }
        }
    }

    const topDetectedApps = Array.from(appCounts.values())
        .sort((a, b) => b.storeCount - a.storeCount || a.name.localeCompare(b.name))
        .slice(0, 20);

    return {
        generatedAt,
        durationMs,
        totalInputUrls,
        uniqueDomainsProcessed: records.length,
        shopifyStoresFound,
        nonShopifyDomains,
        fetchErrors,
        catalogAccessBreakdown,
        topDetectedApps,
        chargedEvents,
        budgetStoppedEarly,
        freeTierLimited,
        averageMsPerStore: records.length > 0 ? Math.round(durationMs / records.length) : 0,
    };
}

export async function executeRun(
    actor: ActorLike,
    options: ExecuteRunOptions = {}
): Promise<{ records: StoreAnalysisRecord[]; report: RunReport }> {
    const startMs = Date.now();
    const now = options.now ?? new Date();
    const scrapedAt = now.toISOString();

    const rawInput = (await actor.getInput()) ?? ({} as ActorInput);
    const rawUrls = Array.isArray(rawInput.storeUrls) ? rawInput.storeUrls : [];

    if (rawUrls.length === 0) {
        throw new Error('Input "storeUrls" is required and must contain at least one domain or URL.');
    }

    const maxProductsToSample = clampInt(rawInput.maxProductsToSample, 250, 1, 2500);
    const detectInstalledApps = rawInput.detectInstalledApps !== false;
    const extractContactLinks = rawInput.extractContactLinks !== false;
    const maxConcurrency = clampInt(rawInput.maxConcurrency, 10, 1, 30);
    const requestTimeoutSecs = clampInt(rawInput.requestTimeoutSecs, 20, 5, 120);
    const enableBrowserFallback = Boolean(rawInput.enableBrowserFallback);

    let targets = normalizeAndDeduplicateTargets(rawUrls);
    if (targets.length === 0) {
        throw new Error('No valid domains or URLs were found in "storeUrls".');
    }

    // Rule 5: Graceful Free-tier cap (max 25 stores per run)
    const isFreeTier = options.isFreeTierUser ?? isApifyFreeTierEnvironment();
    let freeTierLimited = false;
    if (isFreeTier && targets.length > FREE_TIER_MAX_STORES) {
        targets = targets.slice(0, FREE_TIER_MAX_STORES);
        freeTierLimited = true;
    }

    // Pre-check remaining PPE spend budget before launching requests
    let budgetStoppedEarly = false;
    const initialBudget = getRemainingBudgetCount(actor, EVENT_STORE_ANALYZED);
    if (initialBudget !== null && initialBudget < targets.length) {
        targets = targets.slice(0, initialBudget);
        budgetStoppedEarly = true;
    }

    let fetcher = options.fetcher;
    if (!fetcher) {
        const proxyConfig =
            rawInput.proxyConfiguration &&
            (rawInput.proxyConfiguration.useApifyProxy ||
                (Array.isArray(rawInput.proxyConfiguration.proxyUrls) &&
                    rawInput.proxyConfiguration.proxyUrls.length > 0))
                ? await actor.createProxyConfiguration?.(
                      rawInput.proxyConfiguration as Record<string, unknown>
                  )
                : undefined;

        fetcher = createGotScrapingFetcher({
            defaultTimeoutMs: requestTimeoutSecs * 1000,
            proxyConfiguration: proxyConfig,
            enableBrowserFallback,
        });
    }

    await actor.setStatusMessage?.(
        `Analyzing ${targets.length} unique store${targets.length === 1 ? '' : 's'} via pure HTTP...`
    );

    const records: StoreAnalysisRecord[] = [];
    let chargedEvents = 0;
    let nextIndex = 0;
    let stopRequested = targets.length === 0;

    // Worker pool with graceful immediate stop when eventChargeLimitReached is returned
    const workerCount = Math.min(maxConcurrency, Math.max(1, targets.length));

    const runWorker = async () => {
        while (!stopRequested) {
            const idx = nextIndex++;
            if (idx >= targets.length) break;

            const target = targets[idx];
            const { record, shouldCharge } = await analyzeSingleStore({
                target,
                fetcher,
                maxProductsToSample,
                detectInstalledApps,
                extractContactLinks,
                scrapedAt,
            });

            // Re-check stop flag before writing/charging in case a parallel worker just hit budget cap
            if (stopRequested) break;

            // Rule 1: Push data first, then charge PPE safely and inspect eventChargeLimitReached
            await actor.pushData(record);
            records.push(record);

            if (shouldCharge) {
                const chargeResult = await chargeAfterPushSafely(
                    actor,
                    EVENT_STORE_ANALYZED,
                    `store-analyzed:${target.domain}`
                );
                chargedEvents += chargeResult.chargedCount;

                if (chargeResult.limitReached) {
                    stopRequested = true;
                    budgetStoppedEarly = true;
                    await actor.setStatusMessage?.(
                        `Max spend limit reached after analyzing ${records.length} store(s). Exiting gracefully.`
                    );
                    break;
                }
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    const durationMs = Math.max(1, Date.now() - startMs);
    const report = buildRunReport({
        records,
        totalInputUrls: rawUrls.length,
        durationMs,
        chargedEvents,
        budgetStoppedEarly,
        freeTierLimited,
        generatedAt: new Date().toISOString(),
    });

    await actor.setValue?.('REPORT', report);

    if (budgetStoppedEarly) {
        await actor.setStatusMessage?.(
            `Max spend limit reached: returned ${records.length} analyzed store(s) (${report.shopifyStoresFound} Shopify).`
        );
    } else if (freeTierLimited) {
        await actor.setStatusMessage?.(
            `Free tier limit reached: returning first ${FREE_TIER_MAX_STORES} items (${report.shopifyStoresFound} Shopify).`
        );
    } else {
        await actor.setStatusMessage?.(
            `Completed ${records.length} store(s): ${report.shopifyStoresFound} Shopify, ${report.nonShopifyDomains} non-Shopify, ${report.fetchErrors} fetch error(s).`
        );
    }

    return { records, report };
}

async function main() {
    const { Actor } = await import('apify');
    await Actor.init();
    try {
        await executeRun(Actor as unknown as ActorLike);
    } finally {
        await Actor.exit();
    }
}

const isDirectExecution =
    typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
    main().catch((err) => {
        console.error(err);
        process.exitCode = 1;
    });
}
