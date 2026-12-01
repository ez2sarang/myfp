import { deepEqual, equal, match, ok } from "node:assert/strict";
import { test } from "node:test";
import { expandProductQuery, interpretPurchaseQuery } from "../src/lib/purchase-search/browser-ai.ts";
import { compareSearchAmounts, purchasesSearchUrl, readPurchaseFilters, validatePurchaseFilters } from "../src/lib/purchase-search/filters.ts";
import { discoverProducts } from "../src/lib/purchase-search/providers.ts";
import { marketplaceLinks, normalizeProductQuery, readProductQuery } from "../src/lib/purchase-search/products.ts";

test("Korean purchase queries parse Seoul dates, masked cards, and exact money", () => {
  deepEqual(readPurchaseFilters("지난달 현대카드로 산 5만 원 이상 물건과 합계 보여줘", "2026-12-01"), {
    from: "2026-11-01", to: "2026-11-30", card: "현대", minTotal: "50000", currency: "KRW",
  });
  deepEqual(readPurchaseFilters("2024-02-29에 카드 끝자리 4321로 산 후지 렌즈", "2026-12-01"), {
    from: "2024-02-29", to: "2024-02-29", card: "4321", q: "후지 렌즈",
  });
  deepEqual(readPurchaseFilters("이번 주 네이버페이에서 산 10.50달러 미만 주문", "2026-12-01"), {
    from: "2026-11-30", to: "2026-12-01", payment: "네이버페이", maxTotal: "10.49", currency: "USD",
  });
  equal(compareSearchAmounts("9999999999999.0001", "9999999999999.0002"), -1);
});

test("untrusted model output can only set validated purchase list filters", () => {
  const filters = validatePurchaseFilters({
    userId: "other", q: "a&card=other", from: "2026-02-30", to: "2026-03-01", card: ["현대"], currency: "krw",
    minTotal: "30000", maxTotal: "10", payment: "네이버페이",
  });
  deepEqual(filters, { q: "a&card=other", payment: "네이버페이", to: "2026-03-01" });
  const url = new URL(purchasesSearchUrl(filters), "https://example.test");
  equal(url.pathname, "/app/purchases");
  equal(url.searchParams.get("q"), "a&card=other");
  equal(url.searchParams.has("card"), false);
});

test("overseas search preserves the product and isolates shopping criteria", () => {
  const criteria = readProductQuery("한국으로 배송되는 20만 원 이하 중고 후지 렌즈 찾아줘", "JP", false);
  deepEqual(criteria, {
    query: "후지 렌즈", market: "JP", shippingToKorea: true, used: true, maxPrice: "200000", currency: "KRW",
  });
  ok(criteria);
  equal(new URL(marketplaceLinks(criteria).find(({ label }) => label === "Amazon")!.url).hostname, "www.amazon.co.jp");
  equal(normalizeProductQuery({ ...criteria, market: "NOT_A_MARKET" }), null);
});

test("Korean prompts can use on-device translation, then validate and preserve the user's explicit filters", async (t) => {
  const globals = globalThis as typeof globalThis & Record<"LanguageModel" | "Translator", unknown>;
  const originalModel = Object.getOwnPropertyDescriptor(globals, "LanguageModel");
  const originalTranslator = Object.getOwnPropertyDescriptor(globals, "Translator");
  t.after(() => {
    if (originalModel) Object.defineProperty(globals, "LanguageModel", originalModel);
    else Reflect.deleteProperty(globals, "LanguageModel");
    if (originalTranslator) Object.defineProperty(globals, "Translator", originalTranslator);
    else Reflect.deleteProperty(globals, "Translator");
  });
  let cleanupCount = 0;
  const destroy = () => { cleanupCount += 1; };
  globals.LanguageModel = {
    availability: ({ expectedInputs }: { expectedInputs: { languages: string[] }[] }) =>
      Promise.resolve(expectedInputs[0].languages.includes("ko") ? "unavailable" : "available"),
    create: () => Promise.resolve({
      prompt: (prompt: string) => {
        match(prompt, /translated locally/u);
        return prompt.includes("private purchase history") ? '{"q":"incorrect translation","card":"wrong card","currency":"KRW","userId":"foreign"}' : '{"query":"Fujifilm lens"}';
      },
      destroy,
    }),
  };
  globals.Translator = {
    availability: () => Promise.resolve("available"),
    create: () => Promise.resolve({ translate: () => "translated locally", destroy }),
  };
  const { signal } = new AbortController();
  deepEqual(await interpretPurchaseQuery("현대카드로 산 후지 렌즈 5만 원 이상", "2026-12-01", signal), {
    q: "후지 렌즈", card: "현대", minTotal: "50000", currency: "KRW",
  });
  equal(await expandProductQuery("후지 렌즈", signal), "Fujifilm lens");
  equal(cleanupCount, 4);
});

test("unconfigured product sources return no fabricated items and configured sources return validated results", async (t) => {
  const keys = ["BRAVE_SEARCH_API_KEY", "EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"] as const;
  const previous = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    const value = previous[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }));
  keys.forEach((key) => { delete process.env[key]; });
  const query = { market: "ALL", query: "후지 렌즈", shippingToKorea: true, used: true, maxPrice: "30", currency: "USD" } as const;
  const { signal } = new AbortController();
  deepEqual(await discoverProducts(query, signal), { results: [], providers: [] });

  process.env.BRAVE_SEARCH_API_KEY = "fake";
  process.env.EBAY_CLIENT_ID = "fake";
  process.env.EBAY_CLIENT_SECRET = "fake";
  const mockFetch = t.mock.method(globalThis, "fetch", async (input: string | URL, options: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "api.search.brave.com") {
      equal(options.method, "POST");
      match(String(options.body), /후지 렌즈/u);
      match(String(options.body), /shipping Korea/u);
      return Response.json({ web: { results: [
        { url: "https://example.test/product?id=123&utm_source=search", title: "<strong>후지</strong> 렌즈 상품" },
        { url: "https://example.test/product?id=123&utm_source=duplicate", title: "Duplicate tracking link" },
        { url: "https://example.test/product?id=456", title: "Distinct product query ID" },
        { url: "javascript:alert(1)", title: "못 쓰는 상품 링크" },
      ] } });
    }
    if (url.pathname === "/identity/v1/oauth2/token") return Response.json({ access_token: "fake", expires_in: 3600 });
    equal(url.hostname, "api.ebay.com");
    equal(url.searchParams.get("filter"), "buyingOptions:{FIXED_PRICE},conditions:{USED},deliveryCountry:KR,price:[..30],priceCurrency:USD");
    return Response.json({ itemSummaries: [
      { itemWebUrl: "https://www.ebay.com/itm/123", title: "A Fuji lens", price: { value: "25.00", currency: "USD" }, shippingOptions: [{ shippingCost: { value: "4.00", currency: "USD" } }] },
      { itemWebUrl: "https://www.ebay.com/itm/456", title: "Over budget", price: { value: "31.00", currency: "USD" } },
    ] });
  });
  const result = await discoverProducts(query, signal);
  equal(mockFetch.mock.callCount(), 3);
  deepEqual(result.providers, [{ name: "eBay", state: "ok" }, { name: "Brave Search", state: "ok" }]);
  equal(result.results.length, 3);
  equal(result.results[0].koreaShipping, "provider-filtered");
  equal(result.results[0].shipping?.amount, "4.00");
  equal(result.results[1].title, "후지 렌즈 상품");
  equal(result.results[1].price, undefined);
  equal(result.results[1].koreaShipping, "unknown");
});
