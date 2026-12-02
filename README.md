# Shopify Store & App-Stack Analyzer

Verify whether any list of e-commerce domains (`storeUrls`) runs on Shopify and enrich each store via fast pure HTTP with catalog size (`estimatedSkuCount`), numeric pricing distribution (`minPrice`, `medianPrice`, `maxPrice`, `currency`, `hasActiveDiscounts`), theme metadata (`themeName`), installed third-party Shopify apps (`installedApps` across 190+ signatures), and verified public contact/social links (`socialLinks`, `contactPageUrl`, `publicEmail`). Built for B2B SaaS outbound prospecting, CRO agencies, e-commerce investors, and AI/MCP enrichment agents who want pay-as-you-go lead qualification without a $75–$250+/month SaaS subscription.

---

## Why Use This Actor?

- **Pure HTTP speed & low cost (`got-scraping`)**: Zero headless browser overhead by default — analyzes stores concurrently in seconds at 512 MB RAM.
- **190+ Shopify App Fingerprints**: Detects 194 top Shopify apps across 11 categories (Klaviyo, Attentive, Recharge, Gorgias, Yotpo, Judge.me, Loox, Okendo, Triple Whale, Northbeam, Elevar, Rebuy, Smile.io, Loop Returns, Global-e, etc.) with `high` / `medium` / `low` confidence levels.
- **Data Hygiene First (`catalogAccessStatus`)**: Never returns silent nulls. When a store blocks `/products.json` (HTTP 401/403/429), the Actor automatically falls back to `/sitemap_products_1.xml` for SKU count and `/search/suggest.json` + `.js` product sampling for pricing, explicitly setting `catalogAccessStatus: "sitemap_fallback"`.
- **Standardized Units**: ISO-8601 timestamps (`scrapedAt`), numeric prices (`minPrice`, `medianPrice`, `maxPrice`) separated from ISO-4217 currency codes (`currency`), and verified contact emails stripped of `noreply@` and asset noise.
- **Transparent All-Inclusive PPE Pricing**: `$0.02` per `store-analyzed` (`$20 per 1,000 stores`) with platform compute folded in. Domains blocked by WAF/bot checkpoints (`fetch_error`) are **not charged**.

> **Free-tier notice**: Runs on Apify Free plans are gracefully capped at the **first 25 unique stores per run** (exiting cleanly with `"Free tier limit reached: returning first 25 items"`). Upgrade to any paid Apify plan to process unlimited batches.

---

## Input

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `storeUrls` | `string[]` (required) | — | List of e-commerce domains or URLs (`"allbirds.com"`, `"https://www.brooklinen.com"`). Normalized and deduplicated automatically. |
| `maxProductsToSample` | `integer` | `250` | Maximum products to sample via `/products.json` (`1–2500`, paginated in batches of 250). |
| `detectInstalledApps` | `boolean` | `true` | Match homepage scripts, inline loaders, DOM markers, meta tags, and cookies against 194 Shopify app signatures. |
| `extractContactLinks` | `boolean` | `true` | Extract social profile URLs, contact page URL, and public contact email (with a single same-domain fallback fetch to the contact page if needed). |
| `maxConcurrency` | `integer` | `10` | Maximum stores analyzed in parallel (`1–30`). |
| `requestTimeoutSecs` | `integer` | `20` | HTTP request timeout in seconds (`5–120`). |
| `enableBrowserFallback` | `boolean` | `false` | Retry blocked storefronts with alternate browser-profiled TLS/header signatures (remains pure HTTP without launching Chromium). |
| `proxyConfiguration` | `object` | `{ "useApifyProxy": false }` | Optional Apify Proxy configuration for geo-blocked or heavily rate-limited domains. |

### Example Input

```json
{
  "storeUrls": [
    "brooklinen.com",
    "allbirds.com",
    "ridge.com",
    "stripe.com"
  ],
  "maxProductsToSample": 250,
  "detectInstalledApps": true,
  "extractContactLinks": true
}
```

---

## Output (Real Live Sample)

Each analyzed domain is written as one JSON record to the default dataset, and an aggregate run report (`REPORT`) is saved in the default Key-Value Store.

```json
{
  "domain": "brooklinen.com",
  "isShopify": true,
  "storeName": "Brooklinen",
  "currency": "USD",
  "themeName": "Site Ops Release: BFCM ends soon",
  "catalogAccessStatus": "sitemap_fallback",
  "estimatedSkuCount": 276,
  "minPrice": 22.25,
  "medianPrice": 129,
  "maxPrice": 927,
  "hasActiveDiscounts": true,
  "installedApps": [
    { "name": "Attentive", "category": "Email & SMS Marketing", "confidence": "high" },
    { "name": "Elevar", "category": "Analytics, Attribution & CRO", "confidence": "high" },
    { "name": "Gladly", "category": "Helpdesk & Live Chat", "confidence": "high" },
    { "name": "Google Analytics 4", "category": "Analytics, Attribution & CRO", "confidence": "high" },
    { "name": "OneTrust", "category": "Popups, Quizzes, Privacy & Accessibility", "confidence": "high" },
    { "name": "Shop Pay", "category": "Payments & BNPL", "confidence": "high" },
    { "name": "Siena AI", "category": "Helpdesk & Live Chat", "confidence": "high" },
    { "name": "Yotpo Reviews", "category": "Reviews, UGC & Video", "confidence": "high" },
    { "name": "Heap", "category": "Analytics, Attribution & CRO", "confidence": "medium" },
    { "name": "Northbeam", "category": "Analytics, Attribution & CRO", "confidence": "medium" }
  ],
  "socialLinks": {
    "twitter": "https://x.com/brooklinen",
    "facebook": "https://www.facebook.com/Brooklinen",
    "pinterest": "https://www.pinterest.com/brooklinen",
    "instagram": "https://www.instagram.com/brooklinen",
    "tiktok": "https://www.tiktok.com/@brooklinen",
    "youtube": "https://www.youtube.com/c/Brooklinen"
  },
  "contactPageUrl": "https://www.brooklinen.com/pages/contact",
  "publicEmail": "hello@brooklinen.com",
  "scrapedAt": "2026-12-02T04:05:41.515Z"
}
```

---

## `catalogAccessStatus` & Edge-Case Quirks

| Status | Meaning | Pricing & SKU Behavior | Billed? |
| --- | --- | --- | --- |
| `products_json` | `/products.json` returned valid product catalog JSON. | Full variant SKU count (boosted via `/collections.json` + sitemap if sample cap is hit) and exact variant price distribution. | Yes |
| `sitemap_fallback` | `/products.json` was rate-limited or blocked (401/403/429), so catalog count fell back to `/sitemap_products_1.xml`. | `estimatedSkuCount` reflects unique product URLs across up to 8 sitemap shards (capped at ~8,000 for very large catalogs); pricing is sampled via Shopify Predictive Search (`/search/suggest.json`) or `.js` product endpoints. | Yes |
| `blocked` | Store is verified Shopify, but `/products.json` and product sitemaps are all blocked/inaccessible (common on custom headless storefronts or password-protected stores). | Pricing fields are explicitly `null`; app stack, theme, and contact links are still extracted from homepage HTML. | Yes |
| `not_shopify` | Domain responded normally and does not run on Shopify. | Catalog/app fields remain empty/`null`; verified social/contact links are still returned when `extractContactLinks` is enabled. | Yes |
| `fetch_error` | Domain timed out, failed DNS/TLS, returned 5xx, or presented a WAF/bot security checkpoint (e.g., Vercel Security Checkpoint or Cloudflare challenge). | Returned for audit visibility with `null` metadata. | **No** |

### Known Storefront Quirks
- **Headless / Hydrogen storefronts**: Custom headless React/Hydrogen builds may omit `Shopify.theme` or disable `/search/suggest.json`; in those cases `themeName` may be `null` and pricing is sampled from product `.js` endpoints when accessible.
- **Enterprise contact forms**: Large DTC brands increasingly hide direct email addresses behind web forms or Gorgias/Zendesk portals; when no public email exists on the homepage or contact page, `publicEmail` is `null` while `contactPageUrl` points directly to the support/contact form.
- **Spend-cap safety**: When a run reaches your configured max spend limit (`eventChargeLimitReached`), crawling stops immediately and all already-analyzed rows are preserved cleanly in the dataset.

---

## App Categories Covered (194 Signatures)

1. **Email & SMS Marketing** — Klaviyo, Attentive, Postscript, Omnisend, Privy, Yotpo SMSBump, Sendlane, Drip, Mailchimp, Seguno, Retention.com, Recart, Brevo, HubSpot, ActiveCampaign, PushOwl, Bloomreach, etc.
2. **Subscriptions & Membership** — Recharge, Skio, Loop Subscriptions, Appstle, Bold Subscriptions, Seal, Stay AI, Ordergroove, Smartrr, Inveterate, PayWhirl, Awtomic, Subi.
3. **Reviews, UGC & Video** — Yotpo Reviews, Judge.me, Loox, Okendo, Stamped.io, Junip, Reviews.io, Trustpilot, Bazaarvoice, Fera, Ali Reviews, Tolstoy, Videowise, Foursixty, Emplifi Pixlee.
4. **Helpdesk & Live Chat** — Gorgias, Zendesk, Intercom, Tidio, Re:amaze, Gladly, Richpanel, LiveChat, Freshdesk, Crisp, Kustomer, Ada, Siena AI, Tawk.to, Drift, Shopify Inbox.
5. **Analytics, Attribution & CRO** — Triple Whale, Northbeam, Elevar, Littledata, Hotjar, Microsoft Clarity, FullStory, Lucky Orange, Intelligems, Shoplift, Optimizely, VWO, Convert, Segment, PostHog, Heap, Mixpanel, Amplitude, GA4, GTM, Meta/TikTok/Pinterest/Snap Pixels.
6. **Loyalty, Referrals & Affiliates** — Smile.io, Yotpo Loyalty, LoyaltyLion, Rivo, Stamped Loyalty, ReferralCandy, Friendbuy, Talkable, Impact, Refersion, UpPromote, Social Snowball, GRIN, Aspire, Rakuten.
7. **Upsell, Cart & Checkout** — Rebuy, Zipify OneClickUpsell, AfterSell, CartHook, UpCart, Slide Cart, Bold Upsell, Honeycomb, Route, Navidium, Corso, GovX ID, ID.me, ReConvert, Vitals.
8. **Payments & BNPL** — Shop Pay, Klarna, Afterpay, Affirm, Sezzle, PayPal Express, Zip Pay, Splitit, Stripe, Apple Pay.
9. **Search, Merchandising & Page Builders** — Searchspring, Algolia, Boost AI Search, Fast Simon, Searchanise, Klevu, Nosto, LimeSpot, Findify, Shogun, PageFly, GemPages, Replo, Zipify Pages, Builder.io, Instant, EComposer.
10. **Shipping, Returns & Operations** — Loop Returns, Happy Returns, AfterShip, Malomo, Narvar, Wonderment, ReturnGO, Redo, Global-e, Zonos, Weglot, Langify, LangShop, Transcy, Swym Wishlist Plus, Back in Stock, Purple Dot, PreOrder Now.
11. **Popups, Quizzes, Privacy & Accessibility** — Justuno, OptiMonk, Wisepops, Amped, Alia, Digioh, Octane AI, Typeform, Jebbit, Lantern, OneTrust, Cookiebot, Pandectes GDPR, CookieYes, TrustArc, accessiBe, UserWay, AudioEye.

---

## Pricing (Pay-Per-Event)

| Event | Price | Description |
| --- | --- | --- |
| `store-analyzed` | **$0.02** (`$20 / 1,000 stores`) | Charged once per successfully fetched and analyzed domain (all compute included; zero charge on `fetch_error`). |

---

## Local Development

```bash
npm install
npm run typecheck
npm test
npm start
```
