export type CatalogAccessStatus =
    | 'products_json'
    | 'sitemap_fallback'
    | 'blocked'
    | 'not_shopify'
    | 'fetch_error';

export type AppConfidence = 'high' | 'medium' | 'low';

export interface InstalledApp {
    name: string;
    category: string;
    confidence: AppConfidence;
}

export interface SocialLinks {
    instagram?: string;
    facebook?: string;
    tiktok?: string;
    twitter?: string;
    youtube?: string;
    pinterest?: string;
    linkedin?: string;
}

export interface StoreAnalysisRecord {
    domain: string;
    isShopify: boolean;
    storeName: string | null;
    currency: string | null;
    themeName: string | null;
    catalogAccessStatus: CatalogAccessStatus;
    estimatedSkuCount: number | null;
    minPrice: number | null;
    medianPrice: number | null;
    maxPrice: number | null;
    hasActiveDiscounts: boolean;
    installedApps: InstalledApp[];
    socialLinks: SocialLinks;
    contactPageUrl: string | null;
    publicEmail: string | null;
    scrapedAt: string;
}

export interface ProxyConfigInput {
    useApifyProxy?: boolean;
    apifyProxyGroups?: string[];
    apifyProxyCountry?: string;
    proxyUrls?: string[];
}

export interface ActorInput {
    storeUrls: string[];
    maxProductsToSample?: number;
    detectInstalledApps?: boolean;
    extractContactLinks?: boolean;
    maxConcurrency?: number;
    requestTimeoutSecs?: number;
    enableBrowserFallback?: boolean;
    proxyConfiguration?: ProxyConfigInput;
}

export interface NormalizedStoreTarget {
    input: string;
    domain: string;
    origin: string;
}

export interface HttpResponse {
    ok: boolean;
    statusCode: number;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
    error?: string;
}

export interface HttpFetchOptions {
    timeoutMs?: number;
    accept?: string;
    useFallbackProfile?: boolean;
}

export type HttpFetcher = (url: string, options?: HttpFetchOptions) => Promise<HttpResponse>;

export interface AppSignature {
    name: string;
    category: string;
    scripts?: string[];
    html?: string[];
    meta?: string[];
    cookies?: string[];
    headers?: string[];
    weakHtml?: string[];
}

export interface StoreMetadata {
    storeName: string | null;
    currency: string | null;
    themeName: string | null;
}

export interface CatalogAnalysisResult {
    catalogAccessStatus: Extract<CatalogAccessStatus, 'products_json' | 'sitemap_fallback' | 'blocked'>;
    estimatedSkuCount: number | null;
    minPrice: number | null;
    medianPrice: number | null;
    maxPrice: number | null;
    hasActiveDiscounts: boolean;
    sampledProductCount: number;
    collectionCount: number | null;
}

export interface ContactExtractionResult {
    socialLinks: SocialLinks;
    contactPageUrl: string | null;
    publicEmail: string | null;
}

export interface RunReport {
    generatedAt: string;
    durationMs: number;
    totalInputUrls: number;
    uniqueDomainsProcessed: number;
    shopifyStoresFound: number;
    nonShopifyDomains: number;
    fetchErrors: number;
    catalogAccessBreakdown: Record<CatalogAccessStatus, number>;
    topDetectedApps: Array<{ name: string; category: string; storeCount: number }>;
    chargedEvents: number;
    budgetStoppedEarly: boolean;
    freeTierLimited: boolean;
    averageMsPerStore: number;
}

export interface ProxyProviderLike {
    newUrl: () => Promise<string | undefined>;
}

export interface ChargeResultLike {
    chargedCount?: number;
    eventChargeLimitReached?: boolean;
    chargeableWithinLimit?: Record<string, number>;
}

export interface ActorLike {
    getInput: () => Promise<ActorInput | null>;
    pushData: (items: StoreAnalysisRecord | StoreAnalysisRecord[]) => Promise<void>;
    setValue?: (key: string, value: unknown) => Promise<void>;
    setStatusMessage?: (message: string) => Promise<void>;
    createProxyConfiguration?: (options?: Record<string, unknown>) => Promise<ProxyProviderLike | undefined>;
    getChargingManager?: () => {
        getPricingInfo?: () => { isPayPerEvent?: boolean };
        calculateMaxEventChargeCountWithinLimit?: (eventName: string) => number | undefined;
    };
    charge?: (options: {
        eventName: string;
        count?: number;
        idempotencyKey?: string;
    }) => Promise<ChargeResultLike | undefined>;
}
