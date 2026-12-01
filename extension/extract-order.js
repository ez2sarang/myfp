// Chrome serializes this function when injecting it into the isolated top frame.
export function extractOrder(expectedUrl, autoStore) {
  const blocked = { ok: false, error: "결제 입력 화면은 가져올 수 없습니다. 주문이 끝난 뒤 주문상세를 열어 주세요." };
  const unsupported = { ok: false, error: "이 화면에서 한 건의 주문 정보(날짜, 금액, 상품, 수량)를 확인하지 못했습니다. 직접 입력할 수 있습니다." };
  const url = new URL(location.href);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.href !== expectedUrl || (url.protocol !== "https:" && !local)) return unsupported;
  const auto = autoStore !== undefined;
  const custom = autoStore?.custom === true;
  const amazonCompletion = url.protocol === "https:" && !url.port && ["www.amazon.com", "amazon.com"].includes(url.hostname)
    && url.pathname === "/gp/buy/thankyou/handlers/display.html";
  const coupangCompletion = url.origin === "https://mc.coupang.com" && url.pathname === "/desktop/thank-you";
  const customPath = typeof autoStore?.pathname === "string" ? autoStore.pathname : "";
  const customCompletion = custom && url.protocol === "https:" && !url.port && url.origin === autoStore.origin
    && customPath.startsWith("/") && customPath !== "/" && !customPath.includes("*") && !customPath.includes("//")
    && (autoStore.pathPrefix === true ? customPath.endsWith("/") && url.pathname.startsWith(customPath) && url.pathname.length > customPath.length : url.pathname === customPath);
  const allowedCompletion = autoStore === "amazon-us" && amazonCompletion || autoStore === "coupang" && coupangCompletion || customCompletion;
  if (auto && (url.username || url.password || !allowedCompletion)) return unsupported;

  function visible(element) {
    return element?.getClientRects().length > 0 && !element.closest('[hidden], [aria-hidden="true"]')
      && (!element.checkVisibility || element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  }

  // Detect payment inputs by structure only. Never access their values or any frame contents.
  const paymentFields = [
    'input[autocomplete*="cc-" i]', 'input[autocomplete="one-time-code" i]',
    'input[name*="cardnumber" i]', 'input[name*="card_number" i]', 'input[name*="card-number" i]',
    'input[id*="cardnumber" i]', 'input[name*="cardno" i]', 'input[id*="cardno" i]', 'input[name="pan" i]',
    'input[name*="cvv" i]', 'input[name*="cvc" i]', 'input[id*="cvv" i]', 'input[id*="cvc" i]',
    'iframe[title*="card number" i]', 'iframe[title*="payment details" i]',
  ].join(",");
  const checkoutPath = /(?:^|\/)checkout(?:\/|$)/i;
  const checkoutResult = /\/checkout\/(?:[^/]+\/)*(?:confirmation|complete|thank[-_]you|receipt)\/?$/i;
  if (/(?:^|\/)(?:cart|sign-?in|login|authorize)(?:\/|$)/i.test(url.pathname)
    || (!custom && /(?:^|\/)(?:pay|payments?|billing)(?:\/|$)/i.test(url.pathname))
    || (!custom && checkoutPath.test(url.pathname) && !checkoutResult.test(url.pathname))
    || [...document.querySelectorAll(paymentFields)].some(visible)) return blocked;

  const accountLike = /\d(?:[ .-]?\d){11,}/g;
  const verificationCode = /(?:\b(?:cvv2?|cvc2?|cid|otp|one[- ]time (?:password|code)|(?:card )?security code|authentication code|verification code)\b|(?:본인\s*)?인증\s*(?:번호|코드)|보안\s*(?:번호|코드))\s*(?:(?:번호|코드|number)\s*)?(?:[:=]\s*)?\d(?:[ -]?\d){2,7}(?!\d)/iu;

  function normalizePaymentText(value) {
    return value.normalize("NFKC").replace(/[\p{Dash_Punctuation}\u2212]/gu, "-");
  }

  function clean(value, limit = 200, orderNumber = false) {
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > limit) return undefined;
    if (/[\p{Cc}\p{Cf}]|\S+@\S+\.\S+/u.test(text)) return undefined;
    const normalized = normalizePaymentText(text);
    if (verificationCode.test(normalized) || (!orderNumber && normalized.match(accountLike))) return undefined;
    return text;
  }

  function displayed(element, limit, orderNumber) {
    return visible(element) && !element.matches("meta, link, script, input, textarea, select, iframe")
      ? clean(element.innerText, limit, orderNumber) : undefined;
  }

  function unique(values) {
    const found = [...new Set(values.filter(Boolean))];
    return found.length === 1 ? found[0] : undefined;
  }

  function properties(scope, names) {
    return [...scope.querySelectorAll(names.map((name) => `[itemprop~="${name}"]`).join(","))]
      .filter((node) => node.parentElement?.closest("[itemscope]") === scope);
  }

  function property(scope, names, orderNumber) {
    return unique(propertyValues(scope, names, orderNumber));
  }

  function propertyValues(scope, names, orderNumber) {
    return scope ? properties(scope, names).map((node) => displayed(node, 200, orderNumber)).filter(Boolean) : [];
  }

  function labeledValues(scope, labels, orderNumber) {
    const values = [];
    for (const element of scope.querySelectorAll('span, dt, th, td, label, strong, p, h3, h4, h5, h6, [role="status"], [role="alert"]')) {
      if (element.childElementCount > 1) continue;
      const text = displayed(element, 200, orderNumber);
      if (!text) continue;
      const match = text.match(labels);
      if (!match) continue;
      const sibling = element.nextElementSibling ?? element.parentElement?.nextElementSibling;
      values.push(clean(match[1], 200, orderNumber) ?? displayed(sibling, 200, orderNumber));
    }
    return values;
  }

  function labeled(scope, labels, orderNumber) {
    return unique(labeledValues(scope, labels, orderNumber));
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

  function amountKey(entry) {
    if (!entry) return null;
    const [whole, decimals = ""] = entry.amount.split(".");
    return `${entry.currency}:${whole.replace(/^0+(?=\d)/, "")}.${decimals.replace(/0+$/, "")}`;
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

  function resemblesCardNumber(number, merchant) {
    // Amazon.com uses an explicitly labeled 3-7-7 scheme, unlike grouped card numbers.
    if (merchant === "Amazon.com" && /^\d{3}-\d{7}-\d{7}$/.test(number)) return false;
    return (normalizePaymentText(number).match(accountLike) ?? []).some((value) => {
      const digits = value.replace(/\D/g, "");
      return digits.length <= 19 && [...digits].reverse().reduce((sum, digit, index) => {
        const doubled = Number(digit) * (index % 2 ? 2 : 1);
        return sum + (doubled > 9 ? doubled - 9 : doubled);
      }, 0) % 10 === 0;
    });
  }

  function makeOrder(merchant, number, purchasedOn, total, items, scope, methodText) {
    if (!merchant || merchant.length > 120 || !number || !/^[\p{L}\p{N}_-]{1,96}$/u.test(number) || !purchasedOn || !total
      || resemblesCardNumber(number, merchant) || !items.length || items.length > 50 || items.some((item) => !item)) return unsupported;
    const { currency } = total;
    const shipping = monetary(labeled(scope, shippingLabel), { currency })?.amount;
    const discount = monetary(labeled(scope, discountLabel), { currency, discount: true })?.amount;
    return { ok: true, order: {
      merchant, orderNumber: number, purchasedOn, currency, total: total.amount, items,
      ...(shipping === undefined ? {} : { shipping }), ...(discount === undefined ? {} : { discount }),
      ...payment(methodText ?? labeled(scope, paidLabel)),
    } };
  }

  function schemaOrders(scope) {
    const nodes = [...scope.querySelectorAll("[itemscope][itemtype]")];
    if (scope.matches?.("[itemscope][itemtype]")) nodes.unshift(scope);
    return nodes.filter((node) =>
      node.getAttribute("itemtype").split(/\s+/).some((type) => /^https?:\/\/schema\.org\/Order\/?$/i.test(type)) && visible(node));
  }

  function schemaItemFields(order) {
    return properties(order, ["orderedItem"]).map((line) => {
      const product = properties(line, ["orderedItem", "itemOffered"]).find(visible);
      const name = property(line, ["name"]) ?? (product ? property(product, ["name"]) ?? displayed(product) : undefined);
      return { name, quantity: property(line, ["orderQuantity", "quantity"]), amount: property(line, ["lineTotal"]) };
    });
  }

  function schemaItems(order, currency) {
    return schemaItemFields(order).map(({ name, quantity, amount }) => makeItem(name, quantity, amount, currency));
  }

  function readSchemaOrder() {
    const orders = schemaOrders(document);
    if (orders.length !== 1) return unsupported;
    const [order] = orders;
    const isOrderHeading = [...document.querySelectorAll("h1, h2")].some((node) =>
      /^(?:order\s+(?:details|confirmation)|(?:주문|구매|결제)\s*(?:완료|상세(?:\s*내역)?))(?:\s*$|\s*[:：#])/i.test(displayed(node) ?? ""));
    const finalPath = /\/(?:order-details|order-confirmation|orders?\/(?:details|confirmation|complete)|order-complete|purchase-confirmation)(?:\/|$)/i;
    if (!isOrderHeading && !finalPath.test(url.pathname)) return unsupported;
    if (checkoutPath.test(url.pathname) && !isOrderHeading) return blocked;
    if (hasIncompleteOrder(order)) return notCompleted;
    const currencies = [...new Set(propertyValues(order, ["priceCurrency"]))];
    if (currencies.length > 1) return unsupported;
    const [currency] = currencies;
    const amounts = [...propertyValues(order, ["totalPrice", "orderTotal"]), ...labeledValues(order, totalLabel)].filter(Boolean)
      .map((value) => monetary(value, { currency }));
    const [total] = amounts;
    if (!total || amounts.some((entry) => amountKey(entry) !== amountKey(total))) return unsupported;
    const merchant = url.hostname.replace(/^www\./i, "");
    return makeOrder(merchant, property(order, ["orderNumber"], true), date(property(order, ["orderDate"])), total, schemaItems(order, total.currency),
      order, property(order, ["paymentMethod"]));
  }

  function readAmazonOrder() {
    const root = document.querySelector("#orderDetails, #order-details, main, #a-page");
    if (!root) return unsupported;
    if (hasIncompleteOrder(root)) return notCompleted;
    const visibleNumber = labeled(root, /^order\s*(?:#|number\s*:?)\s*([\d-]+)?$/i, true);
    // The order identifier must be displayed and must agree with the opened order.
    const requestedNumber = url.searchParams.get("orderID") ?? url.searchParams.get("orderId");
    if (!visibleNumber || !/^\d{3}-\d{7}-\d{7}$/.test(visibleNumber) || (requestedNumber && requestedNumber !== visibleNumber)) return unsupported;
    const purchasedOn = date(labeled(root, /^(?:order placed|order date)(?:(?:\s*[:：]\s*|\s+)(.*))?$/i));
    const total = monetary(labeled(root, totalLabel), { dollarCurrency: "USD" });
    if (!total) return unsupported;
    return makeOrder("Amazon.com", visibleNumber, purchasedOn, total, displayItems(root, total.currency, false), root);
  }

  function displayItems(root, currency, coupang) {
    const items = [];
    const productPath = /\/(?:dp|gp\/product)\/[A-Z0-9]{10}(?:[/?#]|$)/i;
    const dedicated = coupang ? '[data-order-item], [data-component="order-item"]' : '[data-component="item"], [data-component="lineItem"]';
    const rows = `${dedicated}, ${coupang ? "" : ".shipment .a-fixed-left-grid-inner, "}table tbody tr`;
    for (const row of root.querySelectorAll(rows)) {
      const marked = row.matches(dedicated);
      if (auto && (!visible(row) || (!marked && row.closest(dedicated)))) continue;
      if (row.querySelector(auto && marked ? dedicated : rows)) continue;
      const productLinks = [...row.querySelectorAll("a[href]")].filter((link) => {
        if (!coupang) return productPath.test(link.getAttribute("href"));
        let product;
        try { product = new URL(link.getAttribute("href"), url.origin); } catch { return false; }
        return product.protocol === "https:" && !product.port && ["www.coupang.com", "coupang.com", "mc.coupang.com"].includes(product.hostname)
          && /^\/vp\/products\/\d+\/?$/.test(product.pathname);
      });
      const labeledName = coupang ? labeled(row, /^(?:상품\s*명|상품)\s*(?:(?:[:：])\s*(.*))?$/i) : undefined;
      const name = unique([...productLinks.map((link) => displayed(link)), labeledName]);
      if (!productLinks.some(visible) && !labeledName && !(auto && marked)) continue;
      const count = labeled(row, /^(?:qty\.?|quantity|수량)\s*[:：]?[ ]*([0-9]+(?:\s*개)?)?$/i)
        ?? quantityFromColumn(row);
      items.push(makeItem(name, count, undefined, currency));
    }
    return items;
  }

  function quantityFromColumn(row) {
    return valueFromColumn(row, /^(?:qty\.?|quantity|수량)$/i);
  }

  function valueFromColumn(row, label) {
    const headingRows = row.closest("table")?.tHead?.rows;
    if (row.tagName !== "TR" || headingRows?.length !== 1) return undefined;
    const headings = [...headingRows[0].cells];
    const cells = [...row.cells];
    if (headings.length !== cells.length || [...headings, ...cells].some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1)) return undefined;
    const indexes = headings.flatMap((cell, index) => label.test(displayed(cell) ?? "") ? [index] : []);
    return indexes.length === 1 ? displayed(cells[indexes[0]]) : undefined;
  }

  function customItems(root, schema) {
    if (schema) return schemaItemFields(schema);
    const dedicated = '[data-order-item], [data-line-item], [data-component="order-item"], .order-item';
    const rows = `${dedicated}, table tbody tr`;
    const names = /^(?:product(?: name)?|item(?: name)?|상품\s*명|상품|품목)$/i;
    const quantities = /^(?:qty\.?|quantity|수량)$/i;
    const itemAmounts = /^(?:item total|line total|상품\s*금액|품목\s*금액)$/i;
    const valueInRow = (row, label) => labeledValues(row, new RegExp(`${label.source.slice(0, -1)}\\s*(?:(?:[:：])\\s*(.*))?$`, "i"));
    const result = [];
    for (const row of root.querySelectorAll(rows)) {
      if (!visible(row)) continue;
      const marked = row.matches(dedicated);
      if (!marked && row.closest(dedicated)) continue;
      if (row.querySelector(marked ? dedicated : rows)) continue;
      const nameValues = [...valueInRow(row, names), valueFromColumn(row, names)];
      const quantityValues = [...valueInRow(row, quantities), valueFromColumn(row, quantities)];
      if (!marked && !nameValues.some(Boolean)) continue;
      const name = unique(nameValues);
      const normalizedQuantities = quantityValues.filter(Boolean).map((value) => quantity(value)?.toString() ?? value);
      const amount = unique([...valueInRow(row, itemAmounts), valueFromColumn(row, itemAmounts)]);
      result.push({ name, quantity: unique(normalizedQuantities), amount });
    }
    return result;
  }

  function containsContactDetails(normalized) {
    const personal = /https?:|www\.|@|배송\s*지|주문\s*자|수령\s*인|받는\s*사람|주소|연락처|휴대폰\s*번호|(?:ship(?:ping)?|bill(?:ing)?)\s+address|recipient|(?:shipping|billing)\s+name|\b(?:phone(?: number)?|email(?: address)?|customer name)\s*[:：]|\bdeliver to\b|\b(?:mr|mrs|ms|dr)\./iu;
    const address = /(?:[가-힣]+(?:시|군|구)\s+[가-힣]+(?:동|로|길)|[가-힣]+(?:로|길|동)\s+\d|\b\d+\s+(?:[A-Za-z]+\s+){1,4}(?:street|st|road|rd|avenue|ave|boulevard|blvd)\b)/iu;
    const phone = /(?<!\d)(?:\+?82[ .-]?)?0?1[016789][ .-]?\d{3,4}[ .-]?\d{4}(?!\d)|(?<!\d)\+\d{1,3}[ .-]\d(?:[ .-]?\d){7,}|\b\d{3}[ .-]\d{3}[ .-]\d{4}\b/;
    return personal.test(normalized) || address.test(normalized) || phone.test(normalized);
  }

  function safeEvidence(value, label, merchant) {
    const text = clean(value, label === "name" ? 120 : 80, label === "orderNumber");
    if (!text) return undefined;
    const normalized = normalizePaymentText(text);
    if (containsContactDetails(normalized)) return undefined;
    if (label === "name" && (/^[가-힣]{2,4}$/.test(normalized) || /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}$/.test(normalized))) return undefined;
    if (label === "orderNumber" && (!/^[\p{L}\p{N}_-]{1,80}$/u.test(normalized) || resemblesCardNumber(normalized, merchant))) return undefined;
    if (label === "orderDate" && (!/\d/.test(normalized) || !/^[\d\s.,/-]+(?:[\sT]\d{1,2}:\d{2}(?::\d{2})?)?$|^\d{4}년\s*\d{1,2}월\s*\d{1,2}일$|^(?:[A-Za-z]{3,9}\s+\d{1,2},?|\d{1,2}\s+[A-Za-z]{3,9})\s+\d{4}$/.test(normalized))) return undefined;
    if (label === "quantity" && !/^(?:[x×]\s*)?\d{1,3}(?:\s*(?:개|점|pcs?|pieces?|units?))?$/i.test(normalized)) return undefined;
    if (["total", "amount"].includes(label) && !/^[\d\p{Sc}.,'\s-]+(?:[A-Z]{3}|원)?$|^[A-Z]{3}\s*[\d\p{Sc}.,'\s-]+$/u.test(normalized)) return undefined;
    if (label === "currency" && !/^[A-Z]{3}$/.test(normalized)) return undefined;
    return text;
  }

  function trustedPaymentExtras(root, schema, currency) {
    const method = unique([...propertyValues(schema, ["paymentMethod"]), ...labeledValues(root, paidLabel)]);
    const extras = payment(method);
    if (!currency || !Intl.supportedValuesOf("currency").includes(currency)) return extras;
    function resolvedAmount(label, isDiscount = false) {
      const candidates = labeledValues(root, label).filter(Boolean).map((value) => monetary(value, { currency, discount: isDiscount }));
      const [amount] = candidates;
      return amount && candidates.every((entry) => amountKey(entry) === amountKey(amount)) ? amount.amount : undefined;
    }
    const shipping = resolvedAmount(shippingLabel);
    const discount = resolvedAmount(discountLabel, true);
    return { ...extras, ...(shipping !== undefined ? { shipping, currency } : {}), ...(discount !== undefined ? { discount, currency } : {}) };
  }

  function customModelEvidence(merchant, recognized, rawItems, metadata) {
    const fields = Object.entries(recognized).flatMap(([label, value]) => {
      const text = safeEvidence(value, label, merchant);
      return text ? [{ label, text }] : [];
    });
    if (rawItems.length > 20 || !["orderNumber", "orderDate", "total"].every((name) => fields.some(({ label }) => label === name))) return unsupported;
    const items = [];
    for (const row of rawItems) {
      const name = safeEvidence(row.name, "name", merchant);
      const quantity = safeEvidence(row.quantity, "quantity", merchant);
      const amount = safeEvidence(row.amount, "amount", merchant);
      if (!name || !quantity) return unsupported;
      items.push({ name, quantity, ...(amount ? { amount } : {}) });
    }
    return { ...unsupported, modelEvidence: { merchant, fields, items, ...(Object.keys(metadata).length ? { metadata } : {}) } };
  }

  function readCustomPaidOrder(root, schema, paidValues) {
    const merchant = url.hostname;
    const numberLabel = /^(?:order\s*(?:#|number|no\.?|id)|주문\s*번호)\s*[:：]?\s*([\p{L}\p{N}_-]+)?$/iu;
    const number = unique([...labeledValues(root, numberLabel, true), ...propertyValues(schema, ["orderNumber"], true)]);
    if (!number || resemblesCardNumber(number, merchant) || containsContactDetails(normalizePaymentText(number))) return unsupported;

    const amountLabel = /^(?:order total|grand total|total paid|amount paid|결제\s*(?:금액|합계)|(?:최종|실|총)\s*결제\s*금액)\s*(?:(?:[:：])\s*(.*))?$/i;
    const totalValues = [...new Set([...paidValues, ...labeledValues(root, amountLabel), ...propertyValues(schema, ["totalPrice", "orderTotal"])].filter(Boolean))];
    const currencyLabel = /^(?:currency|통화)\s*(?:(?:[:：])\s*([A-Z]{3}))?$/i;
    const currencies = [...new Set([...labeledValues(root, currencyLabel), ...propertyValues(schema, ["priceCurrency"])].filter(Boolean))];
    if (currencies.length > 1) return unsupported;
    const [currency] = currencies;
    const parsedTotals = totalValues.map((value) => monetary(value, { currency }));
    const [total] = parsedTotals;
    if (totalValues.length > 1 && (!total || parsedTotals.some((entry) => amountKey(entry) !== amountKey(total)))) return unsupported;

    const dateLabel = /^(?:order placed|order date|주문\s*일시|주문\s*일자|주문\s*일|결제\s*일시)(?:(?:\s*[:：]\s*|\s+)(.*))?$/i;
    const dateValues = [...new Set([...labeledValues(root, dateLabel), ...propertyValues(schema, ["orderDate"])].filter(Boolean))];
    const parsedDates = dateValues.map((value) => date(value.replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/, "")));
    const [purchasedOn] = parsedDates;
    if (dateValues.length > 1 && (!purchasedOn || parsedDates.some((value) => value !== purchasedOn))) return unsupported;

    const rawItems = customItems(root, schema);
    if (!rawItems.length || rawItems.length > 50 || rawItems.some((row) => !row.name || !row.quantity || containsContactDetails(normalizePaymentText(row.name)))) return unsupported;
    const items = total ? rawItems.map((row) => makeItem(row.name, row.quantity, row.amount, total.currency)) : [];
    if (total && purchasedOn && items.every(Boolean)) {
      return makeOrder(merchant, number, purchasedOn, total, items, root, schema && property(schema, ["paymentMethod"]));
    }
    return customModelEvidence(merchant, { orderNumber: number, orderDate: dateValues[0], total: totalValues[0], currency }, rawItems,
      trustedPaymentExtras(root, schema, total?.currency ?? currency));
  }

  function isPaymentOutcome(element, text) {
    const interactive = 'a[href], button, [role="button"], [role="link"], [role="tab"]';
    const steps = 'nav, [role="navigation"], [role="tablist"], [role="progressbar"], progress, [aria-current="step"], '
      + '[aria-current="false"], [aria-selected="false"], [aria-disabled="true"], [data-state="inactive"], [data-step], [data-checkout-step], '
      + '[class~="step" i], [class~="steps" i], [class*="stepper" i], [class*="breadcrumb" i], [class*="progress" i], '
      + '[class*="checkout-step" i], [class*="order-step" i], [class*="step-indicator" i], '
      + '[id*="stepper" i], [id*="breadcrumb" i], [id*="progress" i], [id*="checkout-step" i], [aria-label*="checkout steps" i], [aria-label*="결제 단계"]';
    if (element.closest(`${steps}, ${interactive}`) || element.querySelector(interactive)) return false;
    if (element.matches('h1, h2, h3, h4, [role="status"], [role="alert"], [data-payment-status], [data-receipt-outcome]')) return true;
    if (element.tagName !== "P") return false;
    return /(?:되었습니다|되었어요|됐습니다|했습니다|しました)[.!。！]?$/.test(text)
      || /\b(?:has been|was|is) (?:completed|confirmed|received|successful|processed)\b/i.test(text)
      || (text.length >= 14 && /\s/.test(text) && /[.!。！]$/.test(text));
  }

  function readPaidCompletion() {
    const coupang = autoStore === "coupang";
    const scoped = custom ? "#orderDetails, #order-details, #order-confirmation, #order-confirmed, #orderResult, #order-result, #thank-you"
      : coupang ? "#thank-you, #thankYou" : "#orderDetails, #order-details, #thank-you-page";
    const root = document.querySelector(scoped) ?? document.querySelector('main, [role="main"]')
      ?? document.querySelector(custom || coupang ? "#content, #contents, #root" : "#a-page");
    if (!visible(root) || hasIncompleteOrder(root)) return notCompleted;
    const busy = '[aria-busy="true"]';
    if (root.matches(busy) || [...root.querySelectorAll(busy)].some(visible)) return notCompleted;

    const statusNodes = 'h1, h2, h3, p, strong, [role="status"], [role="alert"]'
      + (custom ? ', h4, span, [data-payment-status], [data-receipt-outcome]' : '');
    const notices = [...root.querySelectorAll(statusNodes)].flatMap((element) => {
      const text = displayed(element, 180);
      return text ? [{ element, text }] : [];
    });
    const status = notices.map(({ text }) => text);
    const outcomes = custom ? notices.filter(({ element, text }) => isPaymentOutcome(element, text)).map(({ text }) => text) : status;
    const comparable = (text) => text.normalize("NFKC").trim().replace(/\s+/g, " ").replace(/[.!。！]+$/, "").toLowerCase();
    const configured = custom && typeof autoStore.paidText === "string" && comparable(autoStore.paidText);
    if (custom && (!configured || !outcomes.some((value) => comparable(value) === configured))) return notCompleted;
    const strongPaidText = /^(?:paid(?: in full)?|(?:your )?payment (?:was |is )?(?:successfully )?(?:completed?|successful|succeeded|confirmed|received)|(?:원터치\s*)?결제(?:\s*주문이|가|는)?\s*(?:정상적으로\s*)?(?:완료|성공)(?:되었습니다|되었어요|됐습니다)?|支払い(?:が)?完了(?:しました)?|お支払い完了|(?:支付|付款)(?:成功|已完成)|paiement (?:réussi|effectué|confirmé)|pago (?:realizado|completado|confirmado|exitoso)|zahlung (?:abgeschlossen|erfolgreich|erhalten))$/iu;
    if (custom && /\/checkout\/?$/i.test(url.pathname) && !strongPaidText.test(configured)) return notCompleted;
    const negative = /결제\s*(?:대기|실패|취소|처리\s*중)|입금\s*(?:대기|확인\s*전)|미결제|(?:\bpayment\b.{0,24}(?:pending|due|failed|declined|not complete|processing|unsuccessful|cancell?ed)|\bawaiting payment\b|\b(?:unpaid|not paid)\b)/i;
    if (status.some((value) => negative.test(value))) return notCompleted;
    const paidLabel = /^(?:total paid|amount paid)\s*(?:(?:[:：])\s*(.*))?$/i;
    const paidValues = labeledValues(root, paidLabel).filter(Boolean);
    const order = schemaOrders(root);
    if (order.length > 1 || order.some(hasIncompleteOrder)) return notCompleted;
    const [schema] = order;
    const paymentStatuses = labeledValues(root, /^(?:payment\s*status|결제\s*상태)(?:(?:\s*[:：]\s*|\s+)(.*))?$/i);
    if (schema) paymentStatuses.push(...properties(schema, ["paymentStatus"]).filter(visible).map((node) => displayed(node)));
    const paidStatus = /^(?:paid(?: in full)?|(?:payment\s+)?(?:complete(?:d)?|succeeded|successful)|결제\s*(?:완료|성공))[.!]?$/i;
    if (paymentStatuses.some((value) => !paidStatus.test(value ?? ""))) return notCompleted;
    const paidNotice = /^(?:원터치\s*결제\s*주문이\s*완료되었습니다|결제가\s*(?:정상적으로\s*)?완료되었습니다|payment\s+(?:successful|(?:is\s+)?complete(?:d)?))(?:[.!]|$)/i;
    const showsPaidNotice = outcomes.some((value) => paidNotice.test(value) || /^결제\s*완료[!.]?$/.test(value))
      || (custom && strongPaidText.test(configured));
    if (!paidValues.length && !paymentStatuses.length && !showsPaidNotice) return notCompleted;
    if (custom) return readCustomPaidOrder(root, schema, paidValues);

    const currencies = [...new Set(propertyValues(schema, ["priceCurrency"]))];
    if (currencies.length > 1) return unsupported;
    const [currency] = currencies;
    const amountInputs = [...paidValues, ...labeledValues(root, totalLabel), ...propertyValues(schema, ["totalPrice", "orderTotal"])];
    const amounts = amountInputs.filter(Boolean).map((value) => monetary(value, coupang ? { currency: currency ?? "KRW" } : { currency, dollarCurrency: "USD" }));
    const total = amounts[0];
    if (!total || amounts.some((entry) => amountKey(entry) !== amountKey(total))) return unsupported;

    // Only the already displayed order number is accepted. The ID in the URL merely rejects a mismatch.
    const numberLabel = /^(?:order\s*(?:#|number\s*:?)|주문\s*번호\s*[:：]?)\s*([\d-]+)?$/i;
    const number = unique([...labeledValues(root, numberLabel, true), ...propertyValues(schema, ["orderNumber"], true)]);
    const numberPattern = coupang ? /^\d{9,15}$/ : /^\d{3}-\d{7}-\d{7}$/;
    const requested = url.searchParams.get("orderId") ?? url.searchParams.get("orderID");
    if (!number || !numberPattern.test(number) || requested && requested !== number) return unsupported;

    const dateLabel = /^(?:order placed|order date|주문\s*일시|주문\s*일자|주문\s*일|결제\s*일시)(?:(?:\s*[:：]\s*|\s+)(.*))?$/i;
    const dates = [...labeledValues(root, dateLabel), ...propertyValues(schema, ["orderDate"])].filter(Boolean)
      .map((value) => date(value.replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/, "")));
    const purchasedOn = dates[0];
    if (!purchasedOn || dates.some((value) => value !== purchasedOn)) return unsupported;
    const items = schema ? schemaItems(schema, total.currency) : displayItems(root, total.currency, coupang);
    return makeOrder(coupang ? "쿠팡" : "Amazon.com", number, purchasedOn, total, items, root, schema && property(schema, ["paymentMethod"]));
  }

  if (auto) return readPaidCompletion();

  const amazonPath = /^\/(?:gp\/(?:css|your-account)\/order-details|your-orders\/order-details)\/?$/i;
  if (["www.amazon.com", "amazon.com"].includes(url.hostname) && amazonPath.test(url.pathname)) {
    const result = readAmazonOrder();
    if (result !== unsupported) return result;
  }
  return readSchemaOrder();
}
