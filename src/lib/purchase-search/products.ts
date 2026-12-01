import { normalizeSearchAmount, readPurchaseFilters, SEARCH_INPUT_LIMIT } from "./filters.ts";

export const productMarkets = [
  { code: "ALL", name: "전 세계", ebay: "EBAY_US", amazon: "www.amazon.com", currency: "USD" },
  { code: "US", name: "미국", ebay: "EBAY_US", amazon: "www.amazon.com", currency: "USD" },
  { code: "JP", name: "일본", ebay: null, amazon: "www.amazon.co.jp", currency: "JPY" },
  { code: "GB", name: "영국", ebay: "EBAY_GB", amazon: "www.amazon.co.uk", currency: "GBP" },
  { code: "DE", name: "독일", ebay: "EBAY_DE", amazon: "www.amazon.de", currency: "EUR" },
  { code: "FR", name: "프랑스", ebay: "EBAY_FR", amazon: "www.amazon.fr", currency: "EUR" },
  { code: "AU", name: "호주", ebay: "EBAY_AU", amazon: "www.amazon.com.au", currency: "AUD" },
  { code: "KR", name: "한국", ebay: null, amazon: null, currency: "KRW" },
] as const;

export type ProductMarket = (typeof productMarkets)[number]["code"];
const ebayDomains: Partial<Record<ProductMarket, string>> = { GB: "co.uk", DE: "de", FR: "fr", AU: "com.au" };
export type ProductQuery = {
  query: string;
  expanded?: string;
  market: ProductMarket;
  shippingToKorea: boolean;
  used: boolean;
  maxPrice?: string;
  currency?: string;
};

export type ProductPrice = { amount: string; currency: string };
export type ProductResult = {
  url: string;
  title: string;
  source: "eBay" | "Brave Search";
  seller?: string;
  price?: ProductPrice;
  shipping?: ProductPrice;
  koreaShipping: "provider-filtered" | "unknown";
  condition?: string;
};

export type ProviderStatus = { name: ProductResult["source"]; state: "ok" | "unavailable" };
export type ProductResponse = {
  results: ProductResult[];
  providers: ProviderStatus[];
};

function cleanQuery(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const cleaned = input.normalize("NFKC").replace(/[\p{C}\s]+/gu, " ").trim();
  return cleaned.length >= 2 && cleaned.length <= SEARCH_INPUT_LIMIT ? cleaned : undefined;
}

export function normalizeProductQuery(input: unknown): ProductQuery | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const query = cleanQuery(raw.query);
  const market = productMarkets.find(({ code }) => code === raw.market);
  if (!query || !market || typeof raw.shippingToKorea !== "boolean" || typeof raw.used !== "boolean") return null;
  const expanded = cleanQuery(raw.expanded);
  const maxPrice = normalizeSearchAmount(raw.maxPrice);
  const currency = typeof raw.currency === "string" && /^[A-Z]{3}$/u.test(raw.currency) ? raw.currency : undefined;
  return {
    query, market: market.code, shippingToKorea: raw.shippingToKorea, used: raw.used,
    ...(expanded && expanded !== query && { expanded }),
    ...(maxPrice && currency && { maxPrice, currency }),
  };
}

export function readProductQuery(query: string, market: ProductMarket, shippingToKorea: boolean): ProductQuery | null {
  const cleaned = cleanQuery(query);
  if (!cleaned) return null;
  const { maxTotal, currency } = readPurchaseFilters(cleaned, "");
  const used = /(?:^|\s)(?:중고|used|中古)(?=\s|$)/iu.test(cleaned);
  const shippingRequested = /한국(?:으)?로\s*(?:직)?배송|한국\s*(?:직)?배송|\bship(?:s|ping)? to (?:south )?korea\b/iu.test(cleaned);
  const terms = cleaned
    .replace(/한국(?:으)?로\s*(?:직)?배송(?:되는|가능한|가능)?|한국\s*(?:직)?배송(?:되는|가능한|가능)?|\bship(?:s|ping)? to (?:south )?korea\b/giu, " ")
    .replace(/\d[\d,]*(?:\.\d+)?\s*(?:억|만|천)?\s*(?:원|달러|엔|유로|KRW|USD|JPY|EUR|GBP|CNY)\s*(?:이상|이하|초과|미만)\s*/giu, " ")
    .replace(/(?:^|\s)(?:중고|used|中古)(?=\s|$)/giu, " ")
    .replace(/(?:찾아\s*줘|찾아\s*주세요|추천해\s*줘|보여\s*줘|검색해\s*줘|\bplease\b)/giu, " ")
    .replace(/([가-힣]{2,})(?:을|를)(?=\s|$)/gu, "$1")
    .replace(/\s+/gu, " ").trim();
  return normalizeProductQuery({ query: terms || cleaned, market, shippingToKorea: shippingToKorea || shippingRequested,
    used, maxPrice: maxTotal, currency });
}

function link(base: string, parameter: string, value: string): string {
  const url = new URL(base);
  url.searchParams.set(parameter, value);
  return url.href;
}

export function marketplaceLinks(query: ProductQuery): { label: string; url: string }[] {
  const market = productMarkets.find(({ code }) => code === query.market) ?? productMarkets[0];
  const words = query.expanded || query.query;
  const ebayDomain = ebayDomains[market.code] ?? "com";
  const shoppingTerms = [query.query, query.used ? "중고" : "", query.shippingToKorea ? "한국 배송" : ""].filter(Boolean).join(" ");
  const links = [
    { label: "Google 쇼핑", url: link("https://www.google.com/search?tbm=shop", "q", shoppingTerms) },
    { label: "eBay", url: link(`https://www.ebay.${ebayDomain}/sch/i.html`, "_nkw", `${words}${query.used ? " used" : ""}`) },
  ];
  if (market.amazon) links.push({ label: "Amazon", url: link(`https://${market.amazon}/s`, "k", words) });
  if (market.code === "ALL" || market.code === "JP") {
    links.push({ label: "Rakuten 일본", url: `https://search.rakuten.co.jp/search/mall/${encodeURIComponent(query.query)}/` });
  }
  if (market.code === "KR") {
    links.push({ label: "네이버 쇼핑", url: link("https://search.shopping.naver.com/ns/search", "query", query.query) });
  }
  return links;
}
