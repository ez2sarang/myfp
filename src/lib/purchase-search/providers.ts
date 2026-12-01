import { compareSearchAmounts, normalizeSearchAmount } from "./filters.ts";
import { productMarkets, type ProductPrice, type ProductQuery, type ProductResponse, type ProductResult } from "./products.ts";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function displayText(value: unknown, length = 200): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/<\/?(?:strong|b|em)>/gi, "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, length) || undefined;
}

function listingUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url : undefined;
  } catch {
    return undefined;
  }
}

function price(value: unknown): ProductPrice | undefined {
  const { value: amount, currency } = record(value);
  const normalized = normalizeSearchAmount(amount);
  return normalized && typeof currency === "string" && /^[A-Z]{3}$/u.test(currency) ? { amount: normalized, currency } : undefined;
}

async function upstream(url: string | URL, options: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...options, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("product search unavailable");
  return record(await response.json());
}

async function braveSearch(query: ProductQuery, key: string, signal: AbortSignal): Promise<ProductResult[]> {
  const { market, shippingToKorea, used } = query;
  const keyword = market === "KR" || market === "JP" ? query.query : query.expanded ?? query.query;
  const qualifiers = market === "KR" ? [used ? "중고" : "", "쇼핑 가격"] : [used ? "used" : "", "shopping price"];
  const terms = [keyword, ...qualifiers, shippingToKorea ? "shipping Korea" : ""].filter(Boolean).join(" ");
  const body = await upstream("https://api.search.brave.com/res/v1/web/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Subscription-Token": key },
    body: JSON.stringify({ q: terms, country: market, count: 12, safesearch: "moderate", text_decorations: false }),
    signal,
  });
  return records(record(body.web).results).slice(0, 12).flatMap((item) => {
    const url = listingUrl(item.url);
    const title = displayText(item.title);
    return url && title ? [{ url: url.href, title, source: "Brave Search", seller: url.hostname, koreaShipping: "unknown" }] : [];
  });
}

type ApplicationToken = { token: string; expiresAt: number };
let cachedToken: ApplicationToken | undefined;
let requestingToken: Promise<ApplicationToken> | undefined;

async function issueToken(id: string, secret: string): Promise<ApplicationToken> {
  const credentials = Buffer.from(`${id}:${secret}`, "utf8").toString("base64");
  const response = await upstream("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
    signal: AbortSignal.timeout(6000),
  });
  if (typeof response.access_token !== "string" || typeof response.expires_in !== "number" || !Number.isFinite(response.expires_in)) {
    throw new Error("product search unavailable");
  }
  return { token: response.access_token, expiresAt: Date.now() + (response.expires_in - 60) * 1000 };
}

async function ebayApplicationToken(id: string, secret: string): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.token;
  requestingToken ??= issueToken(id, secret).then((token) => { cachedToken = token; return token; }).finally(() => { requestingToken = undefined; });
  return (await requestingToken).token;
}

async function ebaySearch(query: ProductQuery, marketplace: NonNullable<ReturnType<typeof ebayMarketplace>>, id: string, secret: string, signal: AbortSignal): Promise<ProductResult[]> {
  const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
  url.searchParams.set("q", query.expanded ?? query.query);
  url.searchParams.set("limit", "12");
  const filters = ["buyingOptions:{FIXED_PRICE}"];
  if (query.used) filters.push("conditions:{USED}");
  if (query.shippingToKorea) filters.push("deliveryCountry:KR");
  if (query.maxPrice && query.currency === marketplace.currency) filters.push(`price:[..${query.maxPrice}]`, `priceCurrency:${query.currency}`);
  url.searchParams.set("filter", filters.join(","));

  const token = await ebayApplicationToken(id, secret);
  const body = await upstream(url, { headers: { Authorization: `Bearer ${token}`, "X-EBAY-C-MARKETPLACE-ID": marketplace.ebay }, signal });
  const warnings = records(body.warnings);
  const koreanFilterAccepted = query.shippingToKorea && warnings.length === 0;
  return records(body.itemSummaries).slice(0, 12).flatMap((item) => {
    const url = listingUrl(item.itemWebUrl);
    const title = displayText(item.title);
    if (!url || !title || !/^www\.ebay\.(?:com|co\.uk|de|fr|com\.au)$/u.test(url.hostname)) return [];
    const itemPrice = price(item.price);
    if (query.maxPrice && itemPrice && query.currency === itemPrice.currency && compareSearchAmounts(itemPrice.amount, query.maxPrice) > 0) return [];
    const options = records(item.shippingOptions);
    const shipping = price(options[0]?.shippingCost);
    return [{
      url: url.href,
      title,
      source: "eBay",
      seller: displayText(record(item.seller).username, 80),
      price: itemPrice,
      shipping,
      koreaShipping: koreanFilterAccepted ? "provider-filtered" : "unknown",
      condition: displayText(item.condition, 80),
    }];
  });
}

function ebayMarketplace(code: ProductQuery["market"]) {
  return productMarkets.find((market) => market.code === code && market.ebay !== null) as
    Extract<(typeof productMarkets)[number], { ebay: string }> | undefined;
}

export async function discoverProducts(query: ProductQuery, signal: AbortSignal): Promise<ProductResponse> {
  const brave = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const ebayId = process.env.EBAY_CLIENT_ID?.trim();
  const ebaySecret = process.env.EBAY_CLIENT_SECRET?.trim();
  const market = ebayMarketplace(query.market);
  const candidates: { name: ProductResult["source"]; response: Promise<ProductResult[]> }[] = [];
  const upstreamSignal = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  if (ebayId && ebaySecret && market) candidates.push({ name: "eBay", response: ebaySearch(query, market, ebayId, ebaySecret, upstreamSignal) });
  if (brave) candidates.push({ name: "Brave Search", response: braveSearch(query, brave, upstreamSignal) });
  const responses = await Promise.allSettled(candidates.map(({ response }) => response));
  const products = responses.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  const seen = new Set<string>();
  return {
    results: products.filter(({ url }) => {
      const identity = new URL(url);
      identity.hash = "";
      for (const key of [...identity.searchParams.keys()]) {
        if (/^utm_/iu.test(key) || ["gclid", "fbclid", "srsltid"].includes(key)) identity.searchParams.delete(key);
      }
      identity.searchParams.sort();
      const key = identity.href;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    providers: candidates.map(({ name }, index) => ({ name, state: responses[index].status === "fulfilled" ? "ok" : "unavailable" })),
  };
}
