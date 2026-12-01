export const MAX_PURCHASE_ITEMS = 50;
export const PURCHASE_PAGE_SIZE = 30;
const currencies = new Set(Intl.supportedValuesOf("currency"));

export type PurchaseItem = { name: string; quantity: number; amount?: string };
export type PurchaseInput = {
  merchant: string;
  orderNumber?: string;
  purchasedOn: string;
  currency: string;
  total: string;
  shipping?: string;
  discount?: string;
  paymentMethod?: string;
  cardIssuer?: string;
  cardLast4?: string;
  items: PurchaseItem[];
};

export function purchaseCurrency(value: unknown): string {
  const currency = typeof value === "string" ? value.trim().toUpperCase() : "";
  return currencies.has(currency) ? currency : "";
}

export function purchaseDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function amountDigits(currency: string): number {
  return new Intl.NumberFormat("ko-KR", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 4;
}

export function purchaseAmount(value: unknown, currency: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!/^(?:\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,4})?$/.test(text)) return undefined;
  const [whole, fraction = ""] = text.replaceAll(",", "").split(".");
  const significant = fraction.replace(/0+$/, "");
  if (significant.length > amountDigits(currency)) return undefined;
  const integer = whole.replace(/^0+(?=\d)/, "");
  return significant ? `${integer}.${significant}` : integer;
}

export function formatPurchaseAmount(value: string, currency: string): string {
  const [whole, fraction] = value.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const digits = amountDigits(currency);
  const decimals = digits ? `.${(fraction ?? "").padEnd(digits, "0").slice(0, digits)}` : "";
  return `${grouped}${decimals} ${currency}`;
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/g, " ") : "";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function containsPaymentSecret(value: string, isOrderNumber = false): boolean {
  const text = value.normalize("NFKC");
  if (/(?:\b(?:cvc|cvv|cid|otp)\b|보안\s*코드|인증\s*번호)\s*[:：=]?\s*\d{3,8}\b/iu.test(text)) return true;
  const numbers = text.match(/\b(?:\d{12,19}|\d{4}(?:[ .-]\d{4}){2,3}|\d{4}[ .-]\d{6}[ .-]\d{5})\b/g) ?? [];
  if (!isOrderNumber) return numbers.length > 0;
  // 주문번호도 긴 숫자일 수 있으므로 이 전용 항목에서는 카드 체크섬을 만족하는 숫자만 거부한다.
  return numbers.some((number) => {
    const digits = number.replace(/\D/g, "");
    return [...digits].reverse().reduce((sum, digit, i) => {
      const value = Number(digit) * (i % 2 ? 2 : 1);
      return sum + (value > 9 ? value - 9 : value);
    }, 0) % 10 === 0;
  });
}

type ParseResult = { ok: true; value: PurchaseInput } | { ok: false; error: string };
const PAYMENT_SECRET = { ok: false, error: "카드 전체 번호나 결제 인증 정보는 저장할 수 없습니다. 카드 끝 4자리만 입력해 주세요." } as const;

export function parsePurchase(input: unknown): ParseResult {
  const data = record(input);
  const merchant = cleanText(data.merchant);
  const orderNumber = cleanText(data.orderNumber);
  const paymentMethod = cleanText(data.paymentMethod);
  const cardIssuer = cleanText(data.cardIssuer);
  const cardLast4 = cleanText(data.cardLast4);
  if (!merchant || merchant.length > 120) return { ok: false, error: "쇼핑몰 이름을 120자 이내로 입력해 주세요." };
  if (orderNumber.length > 120 || paymentMethod.length > 80 || cardIssuer.length > 80) return { ok: false, error: "주문번호는 120자, 결제수단과 카드사는 80자 이내로 입력해 주세요." };
  if ([merchant, orderNumber, paymentMethod, cardIssuer].some((value) => /[\p{Cc}\p{Cf}]/u.test(value))) return { ok: false, error: "표시할 수 없는 문자가 들어 있습니다." };
  if ([merchant, paymentMethod, cardIssuer].some((value) => containsPaymentSecret(value)) || containsPaymentSecret(orderNumber, true)) return PAYMENT_SECRET;
  if (cardLast4 && !/^\d{4}$/.test(cardLast4)) return { ok: false, error: "카드는 끝 4자리만 입력해 주세요." };
  if (!purchaseDate(data.purchasedOn)) return { ok: false, error: "주문일을 확인해 주세요." };
  const currency = purchaseCurrency(data.currency);
  if (!currency) return { ok: false, error: "통화는 KRW, USD, JPY와 같은 통화 코드로 입력해 주세요." };
  const total = purchaseAmount(data.total, currency);
  const shipping = purchaseAmount(data.shipping, currency);
  const discount = purchaseAmount(data.discount, currency);
  if (!total || (cleanText(data.shipping) && !shipping) || (cleanText(data.discount) && !discount)) {
    return { ok: false, error: "결제금액, 배송비, 할인이 해당 통화에 맞는 금액인지 확인해 주세요." };
  }

  if (!Array.isArray(data.items) || data.items.length > MAX_PURCHASE_ITEMS) return { ok: false, error: `상품은 최대 ${MAX_PURCHASE_ITEMS}개까지 입력할 수 있습니다.` };
  const items: PurchaseItem[] = [];
  for (const rawItem of data.items) {
    const item = record(rawItem);
    const name = cleanText(item.name);
    const quantity = typeof item.quantity === "string" && /^\d{1,3}$/.test(item.quantity) ? Number(item.quantity) : item.quantity;
    const amount = purchaseAmount(item.amount, currency);
    if (!name && !cleanText(item.amount) && (quantity === "" || quantity === 1)) continue;
    if (!name || name.length > 200 || /[\p{Cc}\p{Cf}]/u.test(name) || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 999 || (cleanText(item.amount) && !amount)) {
      return { ok: false, error: "상품명, 수량, 상품 금액을 확인해 주세요." };
    }
    if (containsPaymentSecret(name)) return PAYMENT_SECRET;
    items.push({ name, quantity, ...(amount && { amount }) });
  }
  return { ok: true, value: { merchant, orderNumber, purchasedOn: data.purchasedOn, currency, total, shipping, discount, paymentMethod, cardIssuer, cardLast4, items } };
}

export type PurchaseFilters = {
  q: string;
  from: string;
  to: string;
  card: string;
  minTotal: string;
  maxTotal: string;
  currency: string;
  payment: string;
  page: number;
};

export function purchaseFilters(values: Record<string, string | string[] | undefined>): PurchaseFilters {
  const currency = purchaseCurrency(values.currency);
  const page = typeof values.page === "string" && /^\d{1,7}$/.test(values.page) ? Math.max(1, Number(values.page)) : 1;
  return {
    q: cleanText(values.q).slice(0, 160),
    from: purchaseDate(values.from) ? values.from : "",
    to: purchaseDate(values.to) ? values.to : "",
    card: cleanText(values.card).slice(0, 80),
    minTotal: purchaseAmount(values.minTotal, currency || "KRW") ?? "",
    maxTotal: purchaseAmount(values.maxTotal, currency || "KRW") ?? "",
    currency,
    payment: cleanText(values.payment).slice(0, 80),
    page,
  };
}
