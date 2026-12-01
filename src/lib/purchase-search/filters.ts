export type PurchaseFilters = {
  q?: string;
  from?: string;
  to?: string;
  card?: string;
  minTotal?: string;
  maxTotal?: string;
  currency?: string;
  payment?: string;
};

export const SEARCH_INPUT_LIMIT = 160;
const SEARCH_PATH = "/app/purchases";
const MONEY = /(\d[\d,]*(?:\.\d+)?)\s*(억|만|천)?\s*(원|달러|엔|유로|KRW|USD|JPY|EUR|GBP|CNY)?\s*(이상|이하|초과|미만|넘는|최대|최소)/iu;
const KNOWN_CARDS = /(?:(현대|삼성|신한|롯데|우리|하나|국민|KB\s*국민|KB|NH\s*농협|농협|BC|비씨|카카오뱅크|토스뱅크)\s*카드|카드\s*(?:끝(?:\s*자리)?\s*)?(\d{4})(?!\d))/iu;
const KNOWN_PAYMENT = /(네이버\s*페이|카카오\s*페이|토스\s*페이|삼성\s*페이|애플\s*페이|페이팔|PayPal|계좌\s*이체|무통장\s*입금)/iu;
const CURRENCY_NAMES: Record<string, string> = { 원: "KRW", 달러: "USD", 엔: "JPY", 유로: "EUR" };
const SCALES: Record<string, number> = { 억: 8, 만: 4, 천: 3 };

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\p{C}\s]+/gu, " ").trim();
  return cleaned && cleaned.length <= maxLength ? cleaned : undefined;
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^(?:19|20)\d{2}-\d{2}-\d{2}$/u.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : undefined;
}

export function normalizeSearchAmount(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,12})(?:\.\d{1,4})?$/u.test(value) ? value : undefined;
}

export function compareSearchAmounts(left: string, right: string): number {
  const difference = decimalUnits(left, 0, 4)! - decimalUnits(right, 0, 4)!;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function validatePurchaseFilters(value: unknown): PurchaseFilters {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const q = cleanText(raw.q, 120);
  const card = cleanText(raw.card, 40);
  const payment = cleanText(raw.payment, 40);
  const from = isoDate(raw.from);
  const to = isoDate(raw.to);
  const minTotal = normalizeSearchAmount(raw.minTotal);
  const maxTotal = normalizeSearchAmount(raw.maxTotal);
  const currency = typeof raw.currency === "string" && /^[A-Z]{3}$/u.test(raw.currency) ? raw.currency : undefined;
  return {
    ...(q && { q }), ...(card && { card }), ...(payment && { payment }),
    ...((!from || !to || from <= to) && { ...(from && { from }), ...(to && { to }) }),
    ...((!minTotal || !maxTotal || compareSearchAmounts(minTotal, maxTotal) <= 0) && {
      ...(minTotal && { minTotal }), ...(maxTotal && { maxTotal }),
    }),
    ...(currency && { currency }),
  };
}

export function purchasesSearchUrl(filters: PurchaseFilters): string {
  const params = new URLSearchParams(validatePurchaseFilters(filters) as Record<string, string>);
  return params.size ? `${SEARCH_PATH}?${params}` : SEARCH_PATH;
}

function fmtDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function readDates(text: string, today: string): { residue: string; from?: string; to?: string } {
  const absolute = text.match(/\b(\d{4}-\d{2}-\d{2})(?:\s*(?:~|–|부터)\s*(\d{4}-\d{2}-\d{2})(?:까지)?)?/u);
  if (absolute) {
    const from = isoDate(absolute[1]);
    const to = isoDate(absolute[2] ?? absolute[1]);
    return from && to && from <= to ? { residue: text.replace(absolute[0], " "), from, to } : { residue: text };
  }
  const relative = text.match(/(이번|저번|지난)\s*(달|주|해|년)|(?:오늘|어제|올해|작년)|(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월(?![가-힣])/u);
  if (!relative || !isoDate(today)) return { residue: text };
  const date = new Date(`${today}T00:00:00Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const residue = text.replace(relative[0], " ");
  const earlier = relative[1] !== "이번";
  if (relative[2] === "주") {
    const monday = addDays(date, -((date.getUTCDay() + 6) % 7) - (earlier ? 7 : 0));
    return { residue, from: fmtDate(monday), to: earlier ? fmtDate(addDays(monday, 6)) : today };
  }
  if (relative[0] === "오늘" || relative[0] === "어제") {
    const day = relative[0] === "오늘" ? today : fmtDate(addDays(date, -1));
    return { residue, from: day, to: day };
  }
  if (relative[2] === "달" || relative[4]) {
    const selectedYear = Number(relative[3] ?? year);
    const selectedMonth = relative[4] ? Number(relative[4]) - 1 : month - Number(earlier);
    if (relative[4] && (selectedMonth < 0 || selectedMonth > 11)) return { residue: text };
    return {
      residue,
      from: fmtDate(new Date(Date.UTC(selectedYear, selectedMonth, 1))),
      to: relative[1] === "이번" ? today : fmtDate(new Date(Date.UTC(selectedYear, selectedMonth + 1, 0))),
    };
  }
  const selectedYear = year - Number(relative[0] === "작년" || (Boolean(relative[1]) && earlier));
  return { residue, from: `${selectedYear}-01-01`, to: selectedYear === year ? today : `${selectedYear}-12-31` };
}

function decimalUnits(amount: string, scale: number, fraction: number): bigint | undefined {
  const cleaned = amount.replace(/,/gu, "");
  if (!/^\d{1,13}(?:\.\d{1,4})?$/u.test(cleaned)) return undefined;
  const [whole, fractional = ""] = cleaned.split(".");
  const places = scale + fraction - fractional.length;
  return places < 0 ? undefined : BigInt(whole + fractional) * 10n ** BigInt(places);
}

function decimalString(units: bigint, fraction: number): string | undefined {
  if (units < 0n) return undefined;
  const digits = units.toString().padStart(fraction + 1, "0");
  return normalizeSearchAmount(fraction ? `${digits.slice(0, -fraction)}.${digits.slice(-fraction)}` : digits);
}

function readMoney(text: string): Pick<PurchaseFilters, "currency" | "minTotal" | "maxTotal"> & { residue: string } {
  const result: ReturnType<typeof readMoney> = { residue: text };
  for (const match of text.matchAll(new RegExp(MONEY, "giu"))) {
    const [expression, amount, scale, unit, operator] = match;
    const currency = unit ? (CURRENCY_NAMES[unit] ?? unit.toUpperCase()) : scale ? "KRW" : undefined;
    if (result.currency && currency && result.currency !== currency) return { residue: text };
    const fraction = currency === "KRW" || currency === "JPY" ? 0 : currency ? 2 : 4;
    const units = decimalUnits(amount, SCALES[scale] ?? 0, fraction);
    if (units === undefined) continue;
    const isMin = ["이상", "초과", "넘는", "최소"].includes(operator);
    const offset = operator === "초과" || operator === "넘는" ? 1n : operator === "미만" ? -1n : 0n;
    const value = decimalString(units + offset, fraction);
    if (!value) continue;
    const key = isMin ? "minTotal" : "maxTotal";
    const prior = result[key];
    if (!prior || compareSearchAmounts(value, prior) === (isMin ? 1 : -1)) result[key] = value;
    if (currency) result.currency = currency;
    result.residue = result.residue.replace(expression, " ");
  }
  return result;
}

export function readPurchaseFilters(query: string, today: string): PurchaseFilters {
  const text = query.normalize("NFKC").trim().slice(0, SEARCH_INPUT_LIMIT);
  const date = readDates(text, today);
  const money = readMoney(date.residue);
  const card = money.residue.match(KNOWN_CARDS);
  const withoutCard = card ? money.residue.replace(card[0], " ") : money.residue;
  const payment = withoutCard.match(KNOWN_PAYMENT);
  const residue = payment ? withoutCard.replace(payment[0], " ") : withoutCard;
  const q = residue
    .replace(/(?:검색해\s*줘|보여\s*줘|알려\s*줘|찾아\s*줘|해주세요|보여주세요|찾아주세요|알려주세요|얼마(?:나)?|주문\s*내역|구매\s*내역|구매한|결제한|\bplease\b)/giu, " ")
    .split(/\s+/u)
    .map((word) => word.replace(/([가-힣]{2,})(?:으로|에서|에는|을|를)$/u, "$1"))
    .filter((word) => !/^(?:로|으로|에서|에는|에|을|를|으로만|쓴|산|건|(?:주문|물건|상품|것)(?:과|와|들)?|합계|총액|총금액|합산|모두|내가|지난|한)$/u.test(word))
    .join(" ");
  return validatePurchaseFilters({
    q: q.trim().slice(0, 120),
    from: date.from,
    to: date.to,
    minTotal: money.minTotal,
    maxTotal: money.maxTotal,
    currency: money.currency,
    card: card?.[1]?.replace(/\s+/gu, "") ?? card?.[2],
    payment: payment?.[0]?.replace(/\s+/gu, ""),
  });
}
