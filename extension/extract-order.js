// Chrome serializes this function when injecting it into the isolated top frame.
export function extractOrder(expectedUrl) {
  const blocked = { ok: false, error: "결제 입력 화면은 가져올 수 없습니다. 주문이 끝난 뒤 주문상세를 열어 주세요." };
  const unsupported = { ok: false, error: "이 화면에서 한 건의 주문 정보(날짜, 금액, 상품, 수량)를 확인하지 못했습니다. 직접 입력할 수 있습니다." };
  const url = new URL(location.href);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.href !== expectedUrl || (url.protocol !== "https:" && !local)) return unsupported;

  function visible(element) {
    return element?.getClientRects().length > 0 && !element.closest('[hidden], [aria-hidden="true"]')
      && (!element.checkVisibility || element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  }

  // Detect payment inputs by structure only. Never access their values or any frame contents.
  const paymentFields = [
    'input[autocomplete*="cc-" i]', 'input[autocomplete="one-time-code" i]',
    'input[name*="cardnumber" i]', 'input[name*="card_number" i]', 'input[name*="card-number" i]',
    'input[name*="cvv" i]', 'input[name*="cvc" i]',
    'iframe[title*="card number" i]', 'iframe[title*="payment details" i]',
  ].join(",");
  const checkoutPath = /(?:^|\/)checkout(?:\/|$)/i;
  const checkoutResult = /\/checkout\/(?:[^/]+\/)*(?:confirmation|complete|thank[-_]you|receipt)\/?$/i;
  if (/(?:^|\/)(?:pay|payments?|billing|cart|sign-?in|login|authorize)(?:\/|$)/i.test(url.pathname)
    || (checkoutPath.test(url.pathname) && !checkoutResult.test(url.pathname))
    || [...document.querySelectorAll(paymentFields)].some(visible)) return blocked;

  function clean(value, limit = 200) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > limit) return undefined;
    if (/[\p{Cc}\p{Cf}]|\S+@\S+\.\S+/u.test(text) || /\b(?:\d{12,19}|\d{4}(?:[ .-]\d{4}){2,3}|\d{4}[ .-]\d{6}[ .-]\d{5})\b/.test(text)) return undefined;
    return text;
  }

  function displayed(element, limit) {
    return visible(element) && !element.matches("meta, link, script, input, textarea, select, iframe")
      ? clean(element.innerText, limit) : undefined;
  }

  function unique(values) {
    const found = [...new Set(values.filter(Boolean))];
    return found.length === 1 ? found[0] : undefined;
  }

  function properties(scope, names) {
    return [...scope.querySelectorAll(names.map((name) => `[itemprop~="${name}"]`).join(","))]
      .filter((node) => node.parentElement?.closest("[itemscope]") === scope);
  }

  function property(scope, names) {
    return unique(properties(scope, names).map((node) => displayed(node)));
  }

  function labeledValues(scope, labels) {
    const values = [];
    for (const element of scope.querySelectorAll("span, dt, th, td, label, strong, h3, h4, h5, h6")) {
      if (element.childElementCount > 1) continue;
      const text = displayed(element);
      if (!text) continue;
      const match = text.match(labels);
      if (!match) continue;
      const sibling = element.nextElementSibling ?? element.parentElement?.nextElementSibling;
      values.push(clean(match[1]) ?? displayed(sibling));
    }
    return values;
  }

  function labeled(scope, labels) {
    return unique(labeledValues(scope, labels));
  }

  const monthNames = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

  function date(value) {
    if (!value) return undefined;
    let fields = value.match(/^(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})(?:일|\.(?!\d))?$/);
    if (!fields) {
      const english = value.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})$/);
      if (!english) return undefined;
      fields = [english[0], english[3], String(monthNames.indexOf(english[1].slice(0, 3).toLowerCase()) + 1), english[2]];
    }
    const [year, month, day] = fields.slice(1).map(Number);
    const timestamp = new Date(Date.UTC(year, month - 1, day));
    return year >= 1900 && year <= 2099 && timestamp.getUTCFullYear() === year && timestamp.getUTCMonth() + 1 === month
      && timestamp.getUTCDate() === day ? timestamp.toISOString().slice(0, 10) : undefined;
  }

  function monetary(value, { currency, dollarCurrency, discount = false } = {}) {
    if (!value) return undefined;
    const input = value.replace(/^−/, "-");
    const match = input.match(/^(-)?\s*(?:([A-Z]{3})\s*)?(?:([$₩€£¥])\s*)?([\d., ]+?)\s*(원|[A-Z]{3})?$/);
    if (!match || (match[1] && !discount)) return undefined;
    const [, , prefix, symbol, amount, suffix] = match;
    const symbols = { "₩": "KRW", "원": "KRW", "€": "EUR", "£": "GBP" };
    const explicit = [...new Set([prefix, symbols[symbol], symbols[suffix] ?? suffix].filter(Boolean))];
    const code = explicit[0] ?? currency ?? (symbol === "$" ? dollarCurrency : undefined);
    if (!code || !Intl.supportedValuesOf("currency").includes(code) || explicit.length > 1 || (currency && currency !== code)
      || (symbol === "$" && !["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "TWD"].includes(code))
      || (symbol === "¥" && !["JPY", "CNY"].includes(code))) return undefined;
    let decimal;
    if (/^(?:\d{1,3}(?:[, ]\d{3})+|\d+)(?:\.\d{1,4})?$/.test(amount)) {
      decimal = amount.replace(/[, ]/g, "");
    } else if (code === "EUR" && /^(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}$/.test(amount)) {
      decimal = amount.replace(/\./g, "").replace(",", ".");
    }
    if (!decimal) return undefined;
    const [whole, fraction = ""] = decimal.split(".");
    const denomination = new Intl.NumberFormat("ko-KR", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits;
    return whole.length <= 12 && fraction.replace(/0+$/, "").length <= denomination
      ? { currency: code, amount: decimal } : undefined;
  }

  function quantity(value) {
    const match = value?.match(/^([1-9]\d{0,2})(?:\s*개)?$/);
    return match ? Number(match[1]) : undefined;
  }

  function makeItem(name, count, lineAmount, currency) {
    const units = quantity(count);
    if (!name || units === undefined) return undefined;
    const amount = monetary(lineAmount, { currency })?.amount;
    return { name, quantity: units, ...(amount === undefined ? {} : { amount }) };
  }

  function payment(value) {
    if (!value) return {};
    const provider = value.match(/(?:네이버페이|카카오페이|쿠페이|토스페이|PayPal|Amazon Pay|Apple Pay|Google Pay|Gift Card|상품권|계좌이체)/i)?.[0];
    const label = value.match(/(?:신한|현대|삼성|롯데|국민|우리|하나|농협|비씨|IBK|KB국민|NH농협)\s*카드|\b(?:Visa|Mastercard|American Express|Discover|JCB|UnionPay)\b/i)?.[0];
    const last4 = value.match(/(?:ending (?:in|with)|ends (?:in|with)|끝자리|(?:[*•●·xX][ -]*){2,})\s*([0-9]{4})(?![0-9])/i)?.[1];
    return {
      ...(provider || label || last4 ? { paymentMethod: provider ?? "카드" } : {}),
      ...(label ? { cardIssuer: label } : {}),
      ...(last4 ? { cardLast4: last4 } : {}),
    };
  }

  const totalLabel = /^(?:grand total|order total|total paid|결제\s*금액|주문\s*합계|최종\s*결제금액|실\s*결제금액)\s*(?:(?:[:：])\s*(.*))?$/i;
  const paidLabel = /^(?:payment method(?:s)?|결제\s*수단|결제\s*방법)\s*(?:(?:[:：])\s*(.*))?$/i;
  const shippingLabel = /^(?:shipping(?:\s*&\s*handling)?|delivery fee|배송비)\s*(?:(?:[:：])\s*(.*))?$/i;
  const discountLabel = /^(?:promotion applied|discount|할인\s*금액)\s*(?:(?:[:：])\s*(.*))?$/i;
  const statusLabel = /^(?:order\s+status|payment\s+status|주문\s*상태|결제\s*상태)\s*(?:(?:[:：])\s*(.*))?$/i;
  const notCompleted = { ok: false, error: "취소, 결제 실패 또는 미결제 상태의 주문은 자동으로 가져올 수 없습니다." };

  function isIncompleteStatus(value) {
    return /^(?:https?:\/\/schema\.org\/)?(?:OrderCancelled|OrderPaymentDue|OrderProblem|OrderReturned|(?:order\s+)?cancell?ed|payment\s+(?:pending|due|failed|declined)|(?:awaiting|pending)\s+payment|unpaid|(?:주문\s*)?취소(?:\s*완료)?|(?:결제|입금)\s*(?:대기|실패|취소)|미결제|환불\s*완료)(?:\s*$|\s*[:：.!])/i.test(value ?? "");
  }

  function hasIncompleteOrder(scope) {
    const statusNodes = properties(scope, ["orderStatus", "paymentStatus"]);
    if (statusNodes.some((node) => isIncompleteStatus(displayed(node)) || isIncompleteStatus(node.getAttribute("content")) || isIncompleteStatus(node.getAttribute("href")))) return true;
    if (labeledValues(scope, statusLabel).some((value) => isIncompleteStatus(value) || /^(?:pending|due|failed|declined|대기|실패|취소)$/i.test(value ?? ""))) return true;
    return [...scope.querySelectorAll('h1, h2, h3, [role="status"], [role="alert"]')].some((node) => isIncompleteStatus(displayed(node)));
  }

  function makeOrder(merchant, number, purchasedOn, total, items, scope, paymentText) {
    if (!merchant || merchant.length > 120 || !number || !/^[\p{L}\p{N}_-]{1,96}$/u.test(number) || !purchasedOn || !total
      || !items.length || items.length > 50 || items.some((item) => !item)) return unsupported;
    const { currency } = total;
    const shipping = monetary(labeled(scope, shippingLabel), { currency })?.amount;
    const discount = monetary(labeled(scope, discountLabel), { currency, discount: true })?.amount;
    return { ok: true, order: {
      merchant, orderNumber: number, purchasedOn, currency, total: total.amount, items,
      ...(shipping === undefined ? {} : { shipping }), ...(discount === undefined ? {} : { discount }),
      ...payment(paymentText ?? labeled(scope, paidLabel)),
    } };
  }

  function readSchemaOrder() {
    const orders = [...document.querySelectorAll("[itemscope][itemtype]")].filter((node) =>
      node.getAttribute("itemtype").split(/\s+/).some((type) => /^https?:\/\/schema\.org\/Order\/?$/i.test(type)) && visible(node));
    if (orders.length !== 1) return unsupported;
    const [order] = orders;
    const isOrderHeading = [...document.querySelectorAll("h1, h2")].some((node) =>
      /^(?:order\s+(?:details|confirmation)|(?:주문|구매|결제)\s*(?:완료|상세(?:\s*내역)?))(?:\s*$|\s*[:：#])/i.test(displayed(node) ?? ""));
    const finalPath = /\/(?:order-details|order-confirmation|orders?\/(?:details|confirmation|complete)|order-complete|purchase-confirmation)(?:\/|$)/i;
    if (!isOrderHeading && !finalPath.test(url.pathname)) return unsupported;
    if (checkoutPath.test(url.pathname) && !isOrderHeading) return blocked;
    if (hasIncompleteOrder(order)) return notCompleted;
    const currency = property(order, ["priceCurrency"]);
    const total = monetary(property(order, ["totalPrice", "orderTotal"]) ?? labeled(order, totalLabel), { currency });
    if (!total) return unsupported;
    const merchant = url.hostname.replace(/^www\./i, "");
    const items = properties(order, ["orderedItem"]).map((line) => {
      const product = properties(line, ["orderedItem", "itemOffered"]).find(visible);
      const name = property(line, ["name"]) ?? (product ? property(product, ["name"]) ?? displayed(product) : undefined);
      return makeItem(name, property(line, ["orderQuantity", "quantity"]), property(line, ["lineTotal"]), total.currency);
    });
    return makeOrder(merchant, property(order, ["orderNumber"]), date(property(order, ["orderDate"])), total, items,
      order, property(order, ["paymentMethod"]));
  }

  function readAmazonOrder() {
    const root = document.querySelector("#orderDetails, #order-details, main, #a-page");
    if (!root) return unsupported;
    if (hasIncompleteOrder(root)) return notCompleted;
    const visibleNumber = labeled(root, /^order\s*(?:#|number\s*:?)\s*([\d-]+)?$/i);
    // The order identifier must be displayed and must agree with the opened order.
    const requestedNumber = url.searchParams.get("orderID") ?? url.searchParams.get("orderId");
    if (!visibleNumber || !/^\d{3}-\d{7}-\d{7}$/.test(visibleNumber) || (requestedNumber && requestedNumber !== visibleNumber)) return unsupported;
    const purchasedOn = date(labeled(root, /^(?:order placed|order date)(?:(?:\s*[:：]\s*|\s+)(.*))?$/i));
    const total = monetary(labeled(root, totalLabel), { dollarCurrency: "USD" });
    if (!total) return unsupported;
    const items = [];
    const productPath = /\/(?:dp|gp\/product)\/[A-Z0-9]{10}(?:[/?#]|$)/i;
    const rows = '[data-component="item"], [data-component="lineItem"], .shipment .a-fixed-left-grid-inner, table tbody tr';
    for (const row of root.querySelectorAll(rows)) {
      if (row.querySelector(rows)) continue;
      const productLinks = [...row.querySelectorAll("a[href]")].filter((link) => productPath.test(link.getAttribute("href")));
      const name = unique(productLinks.map((link) => displayed(link)));
      if (!productLinks.some(visible)) continue;
      const count = labeled(row, /^(?:qty\.?|quantity)\s*:?[ ]*([0-9]+)?$/i);
      items.push(makeItem(name, count, undefined, total.currency));
    }
    return makeOrder("Amazon.com", visibleNumber, purchasedOn, total, items, root);
  }

  const amazonPath = /^\/(?:gp\/(?:css|your-account)\/order-details|your-orders\/order-details)\/?$/i;
  if (["www.amazon.com", "amazon.com"].includes(url.hostname) && amazonPath.test(url.pathname)) {
    const result = readAmazonOrder();
    if (result !== unsupported) return result;
  }
  return readSchemaOrder();
}
