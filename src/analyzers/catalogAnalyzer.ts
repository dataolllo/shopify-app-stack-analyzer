import type { CatalogAnalysisResult, HttpFetcher } from '../types.js';

interface ShopifyVariant {
    price?: string | number | null;
    compare_at_price?: string | number | null;
}

interface ShopifyProduct {
    id?: number | string;
    variants?: ShopifyVariant[];
}

interface ShopifyCollection {
    handle?: string;
    products_count?: number;
}

const MAX_PRODUCTS_PER_PAGE = 250;
const MAX_PRODUCT_PAGES = 10;
const MAX_SITEMAP_SHARDS = 8;

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

function parsePrice(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw).replace(/[^0-9.-]/g, ''));
    if (!Number.isFinite(num) || num <= 0) return null;
    return num;
}

export function computePriceStats(prices: number[]): {
    minPrice: number | null;
    medianPrice: number | null;
    maxPrice: number | null;
} {
    if (prices.length === 0) {
        return { minPrice: null, medianPrice: null, maxPrice: null };
    }
    const sorted = [...prices].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
        sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

    return {
        minPrice: round2(sorted[0]),
        medianPrice: round2(median),
        maxPrice: round2(sorted[sorted.length - 1]),
    };
}

function safeParseJson<T>(body: string): T | null {
    const trimmed = body.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
        return JSON.parse(trimmed) as T;
    } catch {
        return null;
    }
}

export function extractSitemapLocs(xml: string): string[] {
    const locs: string[] = [];
    const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml)) !== null) {
        locs.push(match[1].trim());
    }
    return locs;
}

function isProductSitemapUrl(loc: string): boolean {
    try {
        const parsed = new URL(loc);
        const path = parsed.pathname.toLowerCase();
        // Match /products/slug or /en-us/products/slug, excluding bare /products or /products/
        return /\/products\/[^/]+/.test(path);
    } catch {
        return /\/products\/[^/\s]+/i.test(loc);
    }
}

async function fetchCollectionMetadata(
    origin: string,
    fetcher: HttpFetcher
): Promise<{ collectionCount: number | null; maxCollectionProducts: number | null }> {
    const res = await fetcher(`${origin}/collections.json?limit=250`, {
        accept: 'application/json,text/plain;q=0.9,*/*;q=0.8',
    });
    if (!res.ok) return { collectionCount: null, maxCollectionProducts: null };

    const parsed = safeParseJson<{ collections?: ShopifyCollection[] }>(res.body);
    if (!parsed || !Array.isArray(parsed.collections)) {
        return { collectionCount: null, maxCollectionProducts: null };
    }

    let maxProducts: number | null = null;
    for (const col of parsed.collections) {
        if (typeof col.products_count === 'number' && Number.isFinite(col.products_count)) {
            if (col.handle === 'all' || col.handle === 'all-products') {
                maxProducts = Math.max(maxProducts ?? 0, col.products_count);
            } else {
                maxProducts = Math.max(maxProducts ?? 0, col.products_count);
            }
        }
    }

    return {
        collectionCount: parsed.collections.length,
        maxCollectionProducts: maxProducts,
    };
}

export async function countProductsFromSitemaps(
    origin: string,
    fetcher: HttpFetcher
): Promise<{ accessible: boolean; productCount: number; sampleProductUrls: string[] }> {
    const productUrls = new Set<string>();
    let accessible = false;

    const addXmlProducts = (xml: string): boolean => {
        if (!/<urlset\b/i.test(xml)) return false;
        const locs = extractSitemapLocs(xml);
        for (const loc of locs) {
            if (isProductSitemapUrl(loc)) {
                productUrls.add(loc);
            }
        }
        return true;
    };

    // 1. Direct fast path: /sitemap_products_1.xml
    const firstShardUrl = `${origin}/sitemap_products_1.xml`;
    const firstRes = await fetcher(firstShardUrl, {
        accept: 'application/xml,text/xml;q=0.9,*/*;q=0.8',
    });

    if (firstRes.ok && addXmlProducts(firstRes.body)) {
        accessible = true;
    }

    // 2. Check /sitemap.xml for additional product sitemap shards (or localized product sitemaps)
    const shouldCheckIndex = !accessible || productUrls.size >= 900;
    if (shouldCheckIndex) {
        const indexRes = await fetcher(`${origin}/sitemap.xml`, {
            accept: 'application/xml,text/xml;q=0.9,*/*;q=0.8',
        });

        if (indexRes.ok && /<sitemapindex\b/i.test(indexRes.body)) {
            const shardLocs = extractSitemapLocs(indexRes.body)
                .filter((u) => /sitemap_products_/i.test(u))
                .filter((u) => u.replace(/\/$/, '') !== firstShardUrl.replace(/\/$/, ''))
                .slice(0, MAX_SITEMAP_SHARDS - (accessible ? 1 : 0));

            for (const shardUrl of shardLocs) {
                const shardRes = await fetcher(shardUrl, {
                    accept: 'application/xml,text/xml;q=0.9,*/*;q=0.8',
                });
                if (shardRes.ok && addXmlProducts(shardRes.body)) {
                    accessible = true;
                }
            }
        }
    }

    const allUrls = Array.from(productUrls);
    const sampleProductUrls: string[] = [];
    if (allUrls.length > 0) {
        const sampleCount = Math.min(5, allUrls.length);
        const step = Math.max(1, Math.floor(allUrls.length / sampleCount));
        for (let i = 0; i < allUrls.length && sampleProductUrls.length < sampleCount; i += step) {
            sampleProductUrls.push(allUrls[i]);
        }
    }

    return {
        accessible,
        productCount: productUrls.size,
        sampleProductUrls,
    };
}

interface SuggestProduct {
    id?: number | string;
    price?: string | number | null;
    price_min?: string | number | null;
    price_max?: string | number | null;
    compare_at_price_min?: string | number | null;
    compare_at_price_max?: string | number | null;
}

interface ProductJsPayload {
    price?: number;
    compare_at_price?: number | null;
    variants?: Array<{ price?: number; compare_at_price?: number | null }>;
}

async function fetchFallbackPricing(params: {
    origin: string;
    fetcher: HttpFetcher;
    sampleProductUrls: string[];
    homepageJsonLd: Record<string, unknown>[];
}): Promise<{ prices: number[]; hasActiveDiscounts: boolean }> {
    const { origin, fetcher, sampleProductUrls, homepageJsonLd } = params;
    const prices: number[] = [];
    let hasActiveDiscounts = false;
    const seenIds = new Set<string>();

    // 1. Shopify Predictive Search API (/search/suggest.json) — works even when /products.json returns 403/429
    const queries = ['a', 'e', 's'];
    const suggestResponses = await Promise.all(
        queries.map((q) =>
            fetcher(
                `${origin}/search/suggest.json?q=${q}&resources[type]=product&resources[limit]=10`,
                { accept: 'application/json,text/plain;q=0.9,*/*;q=0.8' }
            )
        )
    );

    for (const res of suggestResponses) {
        if (!res.ok) continue;
        const parsed = safeParseJson<{
            resources?: { results?: { products?: SuggestProduct[] } };
        }>(res.body);
        const prods = parsed?.resources?.results?.products;
        if (!Array.isArray(prods)) continue;

        for (const p of prods) {
            const key = p.id !== undefined ? String(p.id) : `${p.price}:${p.price_max}`;
            if (seenIds.has(key)) continue;
            seenIds.add(key);

            const price = parsePrice(p.price ?? p.price_min);
            const priceMax = parsePrice(p.price_max);
            const compareMax = parsePrice(p.compare_at_price_max ?? p.compare_at_price_min);

            if (price !== null) prices.push(price);
            if (priceMax !== null && priceMax !== price) prices.push(priceMax);
            if (price !== null && compareMax !== null && compareMax > price) {
                hasActiveDiscounts = true;
            }
        }
    }

    // 2. If suggest.json yielded too few prices, sample up to 5 /products/<handle>.js endpoints from sitemap
    if (prices.length < 3 && sampleProductUrls.length > 0) {
        const jsResponses = await Promise.all(
            sampleProductUrls.slice(0, 5).map((rawUrl) => {
                const cleanUrl = rawUrl.split('?')[0].replace(/\/+$/, '');
                return fetcher(`${cleanUrl}.js`, {
                    accept: 'application/json,text/javascript;q=0.9,*/*;q=0.8',
                });
            })
        );

        for (const res of jsResponses) {
            if (!res.ok) continue;
            const payload = safeParseJson<ProductJsPayload>(res.body);
            if (!payload) continue;

            const variants = Array.isArray(payload.variants) ? payload.variants : [];
            if (variants.length > 0) {
                for (const v of variants) {
                    // Shopify .js product endpoints report integer prices in minor units (cents)
                    const priceCents = typeof v.price === 'number' && v.price > 0 ? v.price : null;
                    const compareCents =
                        typeof v.compare_at_price === 'number' && v.compare_at_price > 0
                            ? v.compare_at_price
                            : null;
                    if (priceCents !== null) {
                        prices.push(round2(priceCents / 100));
                        if (compareCents !== null && compareCents > priceCents) {
                            hasActiveDiscounts = true;
                        }
                    }
                }
            } else if (typeof payload.price === 'number' && payload.price > 0) {
                prices.push(round2(payload.price / 100));
                if (
                    typeof payload.compare_at_price === 'number' &&
                    payload.compare_at_price > payload.price
                ) {
                    hasActiveDiscounts = true;
                }
            }
        }
    }

    // 3. Last resort: homepage JSON-LD Product/Offer pricing
    if (prices.length === 0 && homepageJsonLd.length > 0) {
        return extractPricingFromJsonLd(homepageJsonLd);
    }

    return { prices, hasActiveDiscounts };
}

function extractPricingFromJsonLd(jsonLd: Record<string, unknown>[]): {
    prices: number[];
    hasActiveDiscounts: boolean;
} {
    const prices: number[] = [];
    let hasActiveDiscounts = false;

    for (const node of jsonLd) {
        const typeVal = String(node['@type'] ?? '').toLowerCase();
        if (!typeVal.includes('product') && !typeVal.includes('offer')) continue;

        const offers = node.offers;
        const offerList = Array.isArray(offers) ? offers : offers ? [offers] : [node];
        for (const item of offerList) {
            if (!item || typeof item !== 'object') continue;
            const offer = item as Record<string, unknown>;
            const price = parsePrice(offer.price ?? offer.lowPrice);
            const highPrice = parsePrice(offer.highPrice);
            if (price !== null) prices.push(price);
            if (highPrice !== null && highPrice !== price) prices.push(highPrice);

            const priceSpec = offer.priceSpecification;
            if (priceSpec && typeof priceSpec === 'object') {
                const spec = priceSpec as Record<string, unknown>;
                const listPrice = parsePrice(spec.price);
                if (price !== null && listPrice !== null && listPrice > price) {
                    hasActiveDiscounts = true;
                }
            }
        }
    }

    return { prices, hasActiveDiscounts };
}

export async function analyzeShopifyCatalog(params: {
    origin: string;
    maxProductsToSample: number;
    fetcher: HttpFetcher;
    homepageJsonLd?: Record<string, unknown>[];
}): Promise<CatalogAnalysisResult> {
    const { origin, maxProductsToSample, fetcher, homepageJsonLd = [] } = params;
    const sampleCap = Math.max(1, Math.min(2500, Math.floor(maxProductsToSample)));
    const firstLimit = Math.min(MAX_PRODUCTS_PER_PAGE, sampleCap);

    // Fetch page 1 of /products.json and /collections.json concurrently
    const [firstProductsRes, collectionMeta] = await Promise.all([
        fetcher(`${origin}/products.json?limit=${firstLimit}&page=1`, {
            accept: 'application/json,text/plain;q=0.9,*/*;q=0.8',
        }),
        fetchCollectionMetadata(origin, fetcher),
    ]);

    const firstParsed = firstProductsRes.ok
        ? safeParseJson<{ products?: ShopifyProduct[] }>(firstProductsRes.body)
        : null;

    if (firstParsed && Array.isArray(firstParsed.products)) {
        const products: ShopifyProduct[] = [...firstParsed.products];
        let lastPageLength = firstParsed.products.length;
        const maxPages = Math.min(MAX_PRODUCT_PAGES, Math.ceil(sampleCap / MAX_PRODUCTS_PER_PAGE));

        for (let page = 2; page <= maxPages; page++) {
            if (products.length >= sampleCap || lastPageLength < MAX_PRODUCTS_PER_PAGE) {
                break;
            }
            const remaining = sampleCap - products.length;
            const limit = Math.min(MAX_PRODUCTS_PER_PAGE, remaining);
            const pageRes = await fetcher(`${origin}/products.json?limit=${limit}&page=${page}`, {
                accept: 'application/json,text/plain;q=0.9,*/*;q=0.8',
            });
            if (!pageRes.ok) break;
            const pageParsed = safeParseJson<{ products?: ShopifyProduct[] }>(pageRes.body);
            if (!pageParsed || !Array.isArray(pageParsed.products) || pageParsed.products.length === 0) {
                break;
            }
            products.push(...pageParsed.products);
            lastPageLength = pageParsed.products.length;
        }

        const sampledProducts = products.slice(0, sampleCap);

        // Some stores return HTTP 200 {"products": []} when hiding catalog while sitemaps still expose products
        if (sampledProducts.length === 0) {
            const sitemapFallback = await countProductsFromSitemaps(origin, fetcher);
            if (sitemapFallback.accessible && sitemapFallback.productCount > 0) {
                const jsonLdPricing = extractPricingFromJsonLd(homepageJsonLd);
                const priceStats = computePriceStats(jsonLdPricing.prices);
                return {
                    catalogAccessStatus: 'sitemap_fallback',
                    estimatedSkuCount: sitemapFallback.productCount,
                    minPrice: priceStats.minPrice,
                    medianPrice: priceStats.medianPrice,
                    maxPrice: priceStats.maxPrice,
                    hasActiveDiscounts: jsonLdPricing.hasActiveDiscounts,
                    sampledProductCount: 0,
                    collectionCount: collectionMeta.collectionCount,
                };
            }

            return {
                catalogAccessStatus: 'products_json',
                estimatedSkuCount: 0,
                minPrice: null,
                medianPrice: null,
                maxPrice: null,
                hasActiveDiscounts: false,
                sampledProductCount: 0,
                collectionCount: collectionMeta.collectionCount,
            };
        }

        const prices: number[] = [];
        let hasActiveDiscounts = false;
        let sampledVariantCount = 0;

        for (const product of sampledProducts) {
            const variants = Array.isArray(product.variants) ? product.variants : [];
            sampledVariantCount += variants.length > 0 ? variants.length : 1;

            for (const variant of variants) {
                const price = parsePrice(variant.price);
                if (price !== null) {
                    prices.push(price);
                    const compareAt = parsePrice(variant.compare_at_price);
                    if (compareAt !== null && compareAt > price) {
                        hasActiveDiscounts = true;
                    }
                }
            }
        }

        const hitSampleCap =
            sampledProducts.length >= sampleCap && lastPageLength >= Math.min(MAX_PRODUCTS_PER_PAGE, firstLimit);
        let estimatedSkuCount = sampledVariantCount;

        if (hitSampleCap) {
            // Boost total SKU estimate using collection metadata and product sitemaps
            const sitemapStats = await countProductsFromSitemaps(origin, fetcher);
            const bestProductTotal = Math.max(
                sampledProducts.length,
                collectionMeta.maxCollectionProducts ?? 0,
                sitemapStats.accessible ? sitemapStats.productCount : 0
            );
            const avgVariantsPerProduct = sampledVariantCount / sampledProducts.length;
            estimatedSkuCount = Math.round(bestProductTotal * avgVariantsPerProduct);
        }

        const priceStats = computePriceStats(prices);

        return {
            catalogAccessStatus: 'products_json',
            estimatedSkuCount,
            minPrice: priceStats.minPrice,
            medianPrice: priceStats.medianPrice,
            maxPrice: priceStats.maxPrice,
            hasActiveDiscounts,
            sampledProductCount: sampledProducts.length,
            collectionCount: collectionMeta.collectionCount,
        };
    }

    // Fallback: /products.json blocked or non-JSON -> try /sitemap_products_1.xml + /search/suggest.json pricing
    const sitemapStats = await countProductsFromSitemaps(origin, fetcher);
    if (sitemapStats.accessible) {
        const fallbackPricing = await fetchFallbackPricing({
            origin,
            fetcher,
            sampleProductUrls: sitemapStats.sampleProductUrls,
            homepageJsonLd,
        });
        const priceStats = computePriceStats(fallbackPricing.prices);
        const estimatedCount = Math.max(
            sitemapStats.productCount,
            collectionMeta.maxCollectionProducts ?? 0
        );

        return {
            catalogAccessStatus: 'sitemap_fallback',
            estimatedSkuCount: estimatedCount,
            minPrice: priceStats.minPrice,
            medianPrice: priceStats.medianPrice,
            maxPrice: priceStats.maxPrice,
            hasActiveDiscounts: fallbackPricing.hasActiveDiscounts,
            sampledProductCount: 0,
            collectionCount: collectionMeta.collectionCount,
        };
    }

    // Both /products.json and sitemaps inaccessible
    return {
        catalogAccessStatus: 'blocked',
        estimatedSkuCount: collectionMeta.maxCollectionProducts ?? null,
        minPrice: null,
        medianPrice: null,
        maxPrice: null,
        hasActiveDiscounts: false,
        sampledProductCount: 0,
        collectionCount: collectionMeta.collectionCount,
    };
}
