import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { ContactExtractionResult, HttpFetcher, SocialLinks } from '../types.js';

const EMAIL_REGEX = /\b[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,253}\.[a-zA-Z]{2,12}\b/g;

const BLOCKED_EMAIL_DOMAINS = new Set([
    'example.com',
    'domain.com',
    'email.com',
    'test.com',
    'yoursite.com',
    'yourdomain.com',
    'sentry.io',
    'sentry.wixpress.com',
    'wixpress.com',
    'shopify.com',
    'myshopify.com',
    'klaviyo.com',
    'gorgias.com',
    'zendesk.com',
    'w3.org',
    'schema.org',
    'googleapis.com',
    'cloudflare.com',
    'googletagmanager.com',
    'facebook.com',
    'instagram.com',
]);

const ASSET_EXTENSION_REGEX = /\.(?:png|jpe?g|webp|svg|gif|ico|css|js|mjs|woff2?|ttf|eot|mp4|webm|pdf)$/i;
const NOREPLY_PREFIX_REGEX = /^(?:no[-_.]?reply|donotreply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounce)@/i;

const TRACKING_PARAMS = [
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'fbclid',
    'gclid',
    'ref',
    'hl',
];

function cleanSocialUrl(rawUrl: string): string | null {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        parsed.protocol = 'https:';
        parsed.hash = '';
        for (const p of TRACKING_PARAMS) {
            parsed.searchParams.delete(p);
        }
        const cleaned = parsed.toString().replace(/\/+$/, '');
        return cleaned;
    } catch {
        return null;
    }
}

function classifySocialLink(rawUrl: string): { platform: keyof SocialLinks; url: string } | null {
    const cleaned = cleanSocialUrl(rawUrl);
    if (!cleaned) return null;

    let parsed: URL;
    try {
        parsed = new URL(cleaned);
    } catch {
        return null;
    }

    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    if (!path || path === '/') return null;

    // Exclude Shopify platform accounts
    if (/^\/@?shopify(?:plus)?$/i.test(path) || path === '/company/shopify') {
        return null;
    }

    if (host === 'instagram.com') {
        if (/^\/(?:p|reel|reels|explore|accounts|share|sharer|stories)\b/.test(path)) return null;
        return { platform: 'instagram', url: cleaned };
    }

    if (host === 'facebook.com' || host === 'fb.com') {
        if (/^\/(?:sharer|share|tr|plugins|dialog|events|groups\/create|privacy|policies)\b/.test(path)) {
            return null;
        }
        return { platform: 'facebook', url: cleaned };
    }

    if (host === 'tiktok.com') {
        if (/^\/(?:share|tag|music|discover)\b/.test(path)) return null;
        if (!/^\/@[^/]+/.test(path)) return null;
        return { platform: 'tiktok', url: cleaned };
    }

    if (host === 'twitter.com' || host === 'x.com') {
        if (/^\/(?:intent|share|home|search|hashtag|i|explore|privacy|tos)\b/.test(path)) return null;
        return { platform: 'twitter', url: cleaned };
    }

    if (host === 'youtube.com') {
        if (/^\/(?:watch|embed|shorts|results|feed|playlist|redirect)\b/.test(path)) return null;
        if (!/^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/.test(path)) return null;
        return { platform: 'youtube', url: cleaned };
    }

    if (host === 'pinterest.com' || host.startsWith('pinterest.')) {
        if (/^\/(?:pin\/create|share|search|ideas)\b/.test(path)) return null;
        return { platform: 'pinterest', url: cleaned };
    }

    if (host === 'linkedin.com') {
        if (/^\/(?:sharearticle|sharing|feed|jobs|learning)\b/.test(path)) return null;
        if (!/^\/(?:company|in)\/[^/]+/.test(path)) return null;
        return { platform: 'linkedin', url: cleaned };
    }

    return null;
}

export function extractSocialLinks(
    $: CheerioAPI,
    jsonLd: Record<string, unknown>[]
): SocialLinks {
    const links: SocialLinks = {};
    const candidates: string[] = [];

    for (const node of jsonLd) {
        const sameAs = node.sameAs;
        if (typeof sameAs === 'string') {
            candidates.push(sameAs);
        } else if (Array.isArray(sameAs)) {
            for (const item of sameAs) {
                if (typeof item === 'string') candidates.push(item);
            }
        }
    }

    $('a[href]').each((_, el) => {
        const href = $(el).attr('href');
        if (href && /^https?:\/\//i.test(href.trim())) {
            candidates.push(href.trim());
        }
    });

    for (const candidate of candidates) {
        const classified = classifySocialLink(candidate);
        if (classified && !links[classified.platform]) {
            links[classified.platform] = classified.url;
        }
    }

    return links;
}

function isSameOrSubdomain(candidateHost: string, baseDomain: string): boolean {
    const h = candidateHost.toLowerCase().replace(/^www\./, '');
    const d = baseDomain.toLowerCase().replace(/^www\./, '');
    return h === d || h.endsWith(`.${d}`);
}

export function extractContactPageUrl($: CheerioAPI, origin: string, domain: string): string | null {
    let bestUrl: string | null = null;
    let bestScore = -1;

    $('a[href]').each((_, el) => {
        const rawHref = ($(el).attr('href') ?? '').trim();
        if (
            !rawHref ||
            rawHref.startsWith('#') ||
            rawHref.startsWith('mailto:') ||
            rawHref.startsWith('tel:') ||
            rawHref.startsWith('javascript:')
        ) {
            return;
        }

        let resolved: URL;
        try {
            resolved = new URL(rawHref, origin);
        } catch {
            return;
        }

        if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
        const path = resolved.pathname.toLowerCase();
        const text = $(el).text().replace(/\s+/g, ' ').trim().toLowerCase();
        const sameSite = isSameOrSubdomain(resolved.hostname, domain);

        if (
            path.includes('/products/') ||
            path.includes('/collections/') ||
            path.includes('/cart') ||
            path.includes('/account') ||
            path.includes('/blogs/')
        ) {
            return;
        }

        let score = 0;
        if (/\/(?:pages\/)?contact(?:-us)?\/?$/.test(path)) score += 10;
        else if (path.includes('contact')) score += 7;
        else if (/^contact(?:\s+us)?$|^get\s+in\s+touch$/.test(text)) score += 8;
        else if (/\/(?:pages\/)?(?:support|help|customer-service|customer-care)\/?$/.test(path)) score += 5;
        else if (/^(?:support|help\s*center|customer\s+(?:service|support|care))$/.test(text)) score += 4;
        else return;

        if (sameSite) score += 5;
        else if (resolved.hostname.includes('zendesk.com') || resolved.hostname.includes('gorgias.help')) {
            score += 1;
        } else {
            return;
        }

        if (score > bestScore) {
            bestScore = score;
            resolved.hash = '';
            bestUrl = resolved.toString();
        }
    });

    return bestUrl;
}

function normalizeAndValidateEmail(raw: string): string | null {
    const cleaned = raw
        .replace(/^mailto:/i, '')
        .split('?')[0]
        .trim()
        .toLowerCase()
        .replace(/^[<("'`]+|[>)"'`.,;:]+$/g, '');

    if (!cleaned || cleaned.length > 254) return null;
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(cleaned)) return null;
    if (ASSET_EXTENSION_REGEX.test(cleaned)) return null;
    if (NOREPLY_PREFIX_REGEX.test(cleaned)) return null;

    const emailDomain = cleaned.split('@')[1];
    if (!emailDomain || BLOCKED_EMAIL_DOMAINS.has(emailDomain)) return null;

    return cleaned;
}

function rankEmail(email: string, storeDomain: string, sourceBonus: number): number {
    let score = sourceBonus;
    const [local, emailDomain] = email.split('@');
    if (emailDomain === storeDomain || emailDomain.endsWith(`.${storeDomain}`)) {
        score += 10;
    }
    if (/^(?:support|help|hello|info|contact|care|service|sales|hi|team|customercare|customerservice)$/.test(local)) {
        score += 4;
    }
    if (/^(?:privacy|legal|dmca|gdpr|security|abuse|press)$/.test(local)) {
        score -= 2;
    }
    return score;
}

export function extractBestEmailFromDocument(
    $: CheerioAPI,
    jsonLd: Record<string, unknown>[],
    storeDomain: string
): string | null {
    const candidates = new Map<string, number>();

    const record = (raw: string, sourceBonus: number) => {
        const email = normalizeAndValidateEmail(raw);
        if (!email) return;
        const score = rankEmail(email, storeDomain, sourceBonus);
        const prev = candidates.get(email);
        if (prev === undefined || score > prev) {
            candidates.set(email, score);
        }
    };

    // 1. mailto: links (highest confidence)
    $('a[href^="mailto:"], a[href^="MAILTO:"]').each((_, el) => {
        const href = $(el).attr('href');
        if (href) record(href, 10);
    });

    // 2. JSON-LD email & contactPoint.email
    for (const node of jsonLd) {
        if (typeof node.email === 'string') record(node.email, 8);
        const cp = node.contactPoint;
        const cpList = Array.isArray(cp) ? cp : cp ? [cp] : [];
        for (const item of cpList) {
            if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).email === 'string') {
                record(String((item as Record<string, unknown>).email), 8);
            }
        }
    }

    // 3. Visible text (strip scripts/styles first to avoid code noise)
    const clonedBody = $('body').clone();
    clonedBody.find('script, style, noscript, svg').remove();
    const visibleText = clonedBody.text();
    const textMatches = visibleText.match(EMAIL_REGEX) ?? [];
    for (const match of textMatches) {
        record(match, 4);
    }

    let bestEmail: string | null = null;
    let bestScore = -Infinity;
    for (const [email, score] of candidates.entries()) {
        if (score > bestScore) {
            bestScore = score;
            bestEmail = email;
        }
    }

    return bestEmail;
}

export async function extractContactsAndSocials(params: {
    $: CheerioAPI;
    jsonLd: Record<string, unknown>[];
    origin: string;
    domain: string;
    fetcher: HttpFetcher;
}): Promise<ContactExtractionResult> {
    const { $, jsonLd, origin, domain, fetcher } = params;

    const socialLinks = extractSocialLinks($, jsonLd);
    const contactPageUrl = extractContactPageUrl($, origin, domain);
    let publicEmail = extractBestEmailFromDocument($, jsonLd, domain);

    // Lightweight 1-page fallback to same-domain contact page when homepage omits email
    if (!publicEmail && contactPageUrl) {
        try {
            const parsedContact = new URL(contactPageUrl);
            if (isSameOrSubdomain(parsedContact.hostname, domain)) {
                const contactRes = await fetcher(contactPageUrl);
                if (contactRes.ok && contactRes.body) {
                    const $contact = cheerio.load(contactRes.body);
                    publicEmail = extractBestEmailFromDocument($contact, [], domain);
                }
            }
        } catch {
            // Keep publicEmail as null if contact page fetch fails
        }
    }

    return {
        socialLinks,
        contactPageUrl,
        publicEmail,
    };
}
