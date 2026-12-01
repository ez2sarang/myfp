const AMAZON_THANK_YOU = "/gp/buy/thankyou/handlers/display.html";
const COUPANG_THANK_YOU = "/desktop/thank-you";

// The worker checks the complete pathname after Chrome's origin permission check.
export const AUTO_STORES = [
  {
    id: "amazon-us",
    label: "Amazon.com",
    origins: ["https://www.amazon.com/*", "https://amazon.com/*"],
    matches: [`https://www.amazon.com${AMAZON_THANK_YOU}*`, `https://amazon.com${AMAZON_THANK_YOU}*`],
    pathname: AMAZON_THANK_YOU,
  },
  {
    id: "coupang",
    label: "쿠팡",
    origins: ["https://mc.coupang.com/*"],
    matches: [`https://mc.coupang.com${COUPANG_THANK_YOU}*`],
    pathname: COUPANG_THANK_YOU,
  },
];

export function createCustomStore(input) {
  if (typeof input?.completionUrl !== "string" || typeof input.paidText !== "string") return null;
  const completionUrl = input.completionUrl.trim();
  const paidText = input.paidText.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!/^https:\/\//i.test(completionUrl) || completionUrl.length > 400 || /[?#\\\s]|%(?:2e|2f|5c)/i.test(completionUrl)
    || /\/(?:\.|\.\.)(?:\/|$)/.test(completionUrl)) return null;
  if (paidText.length < 4 || paidText.length > 120 || !/\p{L}/u.test(paidText)
    || /[\p{Cc}\p{Cf}]|@|\d{3,}/u.test(paidText)) return null;
  let url;
  try { url = new URL(completionUrl); } catch { return null; }
  const { origin, hostname } = url;
  if (url.protocol !== "https:" || url.username || url.password || url.port || hostname.includes("*")
    || !hostname.includes(".") || /\.$|\.(?:local|localhost)$|^\d+(?:\.\d+){3}$/i.test(hostname)) return null;
  const pathPrefix = url.pathname.endsWith("/*");
  const pathname = pathPrefix ? url.pathname.slice(0, -1) : url.pathname;
  if (pathname === "/" || pathname.includes("*") || pathname.includes("//")
    || /(?:^|\/)(?:cart|login|sign-?in|authorize)(?:\/|$)/i.test(pathname)
    || /\/(?:billing|payment|pay)\/?$/i.test(pathname) || pathPrefix && /\/checkout\/$/i.test(pathname)) return null;
  return {
    id: `custom:${hostname}`, label: hostname, origin, pathname, pathPrefix, paidText, custom: true,
    completionUrl: origin + pathname + (pathPrefix ? "*" : ""), origins: [`${origin}/*`], matches: [`${origin}${pathname}*`],
  };
}

export function matchAutoStore(href, customStores = []) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const builtIn = AUTO_STORES.find(({ pathname, origins }) => url.pathname === pathname && origins.includes(`${url.origin}/*`));
  if (builtIn) return builtIn;
  for (const value of customStores) {
    const store = createCustomStore(value);
    if (store?.origin !== url.origin) continue;
    if (store.pathPrefix ? url.pathname.startsWith(store.pathname) && url.pathname.length > store.pathname.length : url.pathname === store.pathname) return store;
  }
  return null;
}
